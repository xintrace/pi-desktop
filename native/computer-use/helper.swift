// Pi Desktop Computer Use helper.
//
// 单进程 JSONL RPC：stdin 每行一个请求，stdout 每行一个响应。
// 只有这个进程需要 macOS 的辅助功能与屏幕录制权限，Electron 主进程不碰原生 ABI。

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ScreenCaptureKit

let maxRequestBytes = 1_000_000
let maxObservationAgeMs: Double = 120_000
let maxScopes = 32

struct HelperError: Error {
    let code: String
    let message: String
}

func fail(_ code: String, _ message: String) -> HelperError {
    HelperError(code: code, message: message)
}

func emit(_ object: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(object),
          let data = try? JSONSerialization.data(withJSONObject: object),
          var line = String(data: data, encoding: .utf8)
    else { return }
    line += "\n"
    FileHandle.standardOutput.write(Data(line.utf8))
}

func respond(id: String, result: Any) {
    emit(["id": id, "ok": true, "result": result])
}

func respond(id: String, error: HelperError) {
    emit(["error": ["code": error.code, "message": error.message], "id": id, "ok": false])
}

// MARK: - 应用解析

struct TargetApp {
    let bundleId: String
    let name: String
    let pid: pid_t
}

let protectedBundleIds: Set<String> = [
    "com.apple.Terminal",
    "com.googlecode.iterm2",
    "com.mitchellh.ghostty",
    "dev.warp.Warp-Stable",
    "net.kovidgoyal.kitty",
    "org.alacritty",
    "co.zeit.hyper",
    "dev.pidesktop.app",
    "com.github.Electron",
]

let protectedNames: Set<String> = [
    "Alacritty", "Electron", "Ghostty", "Hyper", "iTerm", "iTerm2", "kitty", "Pi Desktop", "Terminal", "Warp",
]

func isProtected(bundleId: String) -> Bool {
    protectedBundleIds.contains { $0.caseInsensitiveCompare(bundleId) == .orderedSame }
}

func rejectProtected(_ target: String) throws {
    let leaf = target.split(separator: "/").last.map(String.init) ?? target
    let name = leaf.hasSuffix(".app") ? String(leaf.dropLast(4)) : leaf
    if isProtected(bundleId: target) || protectedNames.contains(where: { $0.caseInsensitiveCompare(name) == .orderedSame }) {
        throw fail("APP_PROTECTED", "不允许控制终端或 Pi Desktop 自身")
    }
}

func rejectProtectedApp(_ app: TargetApp) throws {
    if isProtected(bundleId: app.bundleId)
        || protectedNames.contains(where: { $0.caseInsensitiveCompare(app.name) == .orderedSame }) {
        throw fail("APP_PROTECTED", "不允许控制终端或 Pi Desktop 自身")
    }
}

func runningApps() -> [TargetApp] {
    NSWorkspace.shared.runningApplications.compactMap { app in
        guard let bundleId = app.bundleIdentifier, let name = app.localizedName,
              !bundleId.isEmpty, !name.isEmpty, app.processIdentifier > 0
        else { return nil }
        return TargetApp(bundleId: bundleId, name: name, pid: app.processIdentifier)
    }
}

func matches(_ app: TargetApp, _ target: String) -> Bool {
    if app.bundleId.caseInsensitiveCompare(target) == .orderedSame { return true }
    if app.name.caseInsensitiveCompare(target) == .orderedSame { return true }
    if target.hasSuffix(".app") {
        let stem = (target as NSString).lastPathComponent.replacingOccurrences(of: ".app", with: "")
        if app.name.caseInsensitiveCompare(stem) == .orderedSame { return true }
    }
    return false
}

func resolveApp(_ raw: String?) throws -> TargetApp {
    guard let target = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !target.isEmpty else {
        guard let front = NSWorkspace.shared.frontmostApplication,
              let bundleId = front.bundleIdentifier,
              let name = front.localizedName
        else { throw fail("WINDOW_NOT_FOUND", "没有前台应用") }
        return TargetApp(bundleId: bundleId, name: name, pid: front.processIdentifier)
    }
    if target.count > 500 { throw fail("INVALID_REQUEST", "应用标识过长") }
    try rejectProtected(target)

    if let app = runningApps().first(where: { matches($0, target) }) {
        if let running = NSRunningApplication(processIdentifier: app.pid), running.isHidden {
            _ = running.unhide()
        }
        return app
    }

    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    if target.hasSuffix(".app") {
        process.arguments = ["-g", "--", target]
    } else if target.contains(".") && !target.contains(" ") {
        process.arguments = ["-g", "-b", target]
    } else {
        process.arguments = ["-g", "-a", target]
    }
    try? process.run()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else {
        throw fail("APP_NOT_FOUND", "无法打开应用：\(target)")
    }
    for _ in 0..<50 {
        if let app = runningApps().first(where: { matches($0, target) }) { return app }
        Thread.sleep(forTimeInterval: 0.1)
    }
    throw fail("APP_NOT_FOUND", "应用未启动：\(target)")
}

// MARK: - 权限

func permissionState() -> [String: Any] {
    [
        "accessibility": AXIsProcessTrusted(),
        "screenRecording": CGPreflightScreenCaptureAccess(),
        "supported": true,
    ]
}

// MARK: - 截图

struct WindowFrame {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let scale: Double
}

struct Capture {
    let png: String
    let frame: WindowFrame
    let windowId: CGWindowID
    let windowTitle: String
    let appName: String
    let bundleId: String
    let pid: pid_t
}

func captureWindow(pid: pid_t) throws -> Capture {
    guard CGPreflightScreenCaptureAccess() else {
        throw fail("SCREEN_RECORDING_PERMISSION_REQUIRED", "需要在系统设置中授予屏幕录制权限")
    }
    var captured: Result<Capture, HelperError>?
    // ScreenCaptureKit 的完成回调可能投递到主队列；必须让出主线程并驱动
    // RunLoop，直接用信号量阻塞主线程会死锁成“截图超时”。
    let deadline = Date().addingTimeInterval(15)
    func waitForResult() {
        while captured == nil && Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.01))
        }
    }
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, error in
        if let error {
            captured = .failure(fail("SCREEN_CAPTURE_FAILED", error.localizedDescription))
            return
        }
        guard let content else {
            captured = .failure(fail("SCREEN_CAPTURE_FAILED", "无法读取窗口列表"))
            return
        }
        let windows = content.windows.filter {
            $0.owningApplication?.processID == pid && $0.isOnScreen && $0.windowLayer == 0
                && $0.frame.width >= 2 && $0.frame.height >= 2
        }
        guard let window = windows.max(by: { $0.windowID < $1.windowID }) else {
            captured = .failure(fail("WINDOW_NOT_FOUND", "目标应用没有可见窗口"))
            return
        }
        let frame = window.frame
        let scale = min(1920.0 / max(frame.width, 1), 1200.0 / max(frame.height, 1), 1.0)
        let config = SCStreamConfiguration()
        config.width = Int((frame.width * max(scale, 0.25)).rounded())
        config.height = Int((frame.height * max(scale, 0.25)).rounded())
        config.showsCursor = false
        let filter = SCContentFilter(desktopIndependentWindow: window)
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, error in
            if let error {
                captured = .failure(fail("SCREEN_CAPTURE_FAILED", error.localizedDescription))
                return
            }
            guard let image,
                  let bitmap = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
            else {
                captured = .failure(fail("ENCODE_FAILED", "无法编码截图"))
                return
            }
            captured = .success(
                Capture(
                    png: bitmap.base64EncodedString(),
                    frame: WindowFrame(
                        x: frame.origin.x,
                        y: frame.origin.y,
                        width: frame.width,
                        height: frame.height,
                        scale: Double(config.width) / max(frame.width, 1)
                    ),
                    windowId: window.windowID,
                    windowTitle: window.title ?? "",
                    appName: window.owningApplication?.applicationName ?? "",
                    bundleId: window.owningApplication?.bundleIdentifier ?? "",
                    pid: pid
                )
            )
        }
    }
    waitForResult()
    guard let captured else { throw fail("SCREEN_CAPTURE_FAILED", "截图超时") }
    return try captured.get()
}

// MARK: - 可访问性

struct Snapshot {
    let elements: [AXUIElement]
    let tree: String
    let truncated: Bool
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

func stringAttribute(_ element: AXUIElement, _ name: String) -> String? {
    attribute(element, name) as? String
}

func pointAttribute(_ element: AXUIElement, _ name: String) -> CGPoint? {
    guard let value = attribute(element, name), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    guard AXValueGetValue(value as! AXValue, .cgPoint, &point) else { return nil }
    return point
}

func sizeAttribute(_ element: AXUIElement, _ name: String) -> CGSize? {
    guard let value = attribute(element, name), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var size = CGSize.zero
    guard AXValueGetValue(value as! AXValue, .cgSize, &size) else { return nil }
    return size
}

func children(_ element: AXUIElement) -> [AXUIElement] {
    (attribute(element, kAXChildrenAttribute as String) as? [AXUIElement]) ?? []
}

func readableRole(_ role: String) -> String {
    let map: [String: String] = [
        "AXApplication": "application", "AXButton": "button", "AXCheckBox": "checkbox",
        "AXComboBox": "combobox", "AXGroup": "group", "AXImage": "image", "AXLink": "link",
        "AXList": "list", "AXMenu": "menu", "AXMenuItem": "menu-item",
        "AXRadioButton": "radio-button", "AXScrollArea": "scroll-area",
        "AXSecureTextField": "secure-text-field", "AXSlider": "slider",
        "AXStaticText": "text", "AXTabGroup": "tab-group", "AXTextArea": "text-area",
        "AXTextField": "text-field", "AXToolbar": "toolbar", "AXWindow": "window",
    ]
    if let known = map[role] { return known }
    return role.hasPrefix("AX") ? String(role.dropFirst(2)).lowercased() : role.lowercased()
}

func describe(_ element: AXUIElement, id: Int, depth: Int) -> String {
    let rawRole = stringAttribute(element, kAXRoleAttribute as String) ?? "AXUnknown"
    let role = readableRole(rawRole)
    let title = stringAttribute(element, kAXTitleAttribute as String)
    let description = stringAttribute(element, kAXDescriptionAttribute as String)
    let value = rawRole == "AXSecureTextField"
        ? nil
        : (stringAttribute(element, kAXValueDescriptionAttribute as String) ?? stringAttribute(element, kAXValueAttribute as String))
    let name = [title, description, value].compactMap { $0 }.first { !$0.isEmpty }
    var actionsRef: CFArray?
    var actions: [String] = []
    if AXUIElementCopyActionNames(element, &actionsRef) == .success, let list = actionsRef as? [String] {
        actions = list
    }
    var line = String(repeating: "  ", count: depth) + "\(id) \(role)"
    if let name { line += " \"\(name.prefix(500))\"" }
    if let subrole = stringAttribute(element, kAXSubroleAttribute as String), !subrole.isEmpty {
        line += " subrole=\(readableRole(subrole))"
    }
    if !actions.isEmpty { line += " actions=\(actions.joined(separator: ","))" }
    if let position = pointAttribute(element, kAXPositionAttribute as String),
       let size = sizeAttribute(element, kAXSizeAttribute as String) {
        line += " [x=\(Int(position.x)) y=\(Int(position.y)) width=\(Int(size.width)) height=\(Int(size.height))]"
    }
    return line + "\n"
}

func collect(_ element: AXUIElement, depth: Int, maxDepth: Int, maxNodes: Int, elements: inout [AXUIElement], tree: inout String, truncated: inout Bool) {
    if elements.count >= maxNodes || tree.utf8.count >= 200_000 {
        truncated = true
        return
    }
    let kids = depth < maxDepth ? children(element) : []
    if depth >= maxDepth && !children(element).isEmpty { truncated = true }
    let line = describe(element, id: elements.count, depth: depth)
    if tree.utf8.count + line.utf8.count > 200_000 {
        truncated = true
        return
    }
    tree += line
    elements.append(element)
    for kid in kids {
        collect(kid, depth: depth + 1, maxDepth: maxDepth, maxNodes: maxNodes, elements: &elements, tree: &tree, truncated: &truncated)
        if elements.count >= maxNodes || tree.utf8.count >= 200_000 {
            truncated = true
            break
        }
    }
}

func observeAccessibility(pid: pid_t, frame: WindowFrame, maxDepth: Int, maxNodes: Int) throws -> Snapshot {
    guard AXIsProcessTrusted() else {
        throw fail("ACCESSIBILITY_PERMISSION_REQUIRED", "需要在系统设置中授予辅助功能权限")
    }
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 2.0)
    let windows = (attribute(app, kAXWindowsAttribute as String) as? [AXUIElement]) ?? []
    guard let window = windows.first(where: { candidate in
        guard let position = pointAttribute(candidate, kAXPositionAttribute as String),
              let size = sizeAttribute(candidate, kAXSizeAttribute as String)
        else { return false }
        return abs(position.x - frame.x) < 6 && abs(position.y - frame.y) < 6
            && abs(size.width - frame.width) < 6 && abs(size.height - frame.height) < 6
    }) else {
        throw fail("TARGET_CHANGED", "可访问性窗口与截图窗口不一致")
    }
    var elements: [AXUIElement] = []
    var tree = ""
    var truncated = false
    collect(window, depth: 0, maxDepth: maxDepth, maxNodes: maxNodes, elements: &elements, tree: &tree, truncated: &truncated)
    return Snapshot(elements: elements, tree: tree, truncated: truncated)
}

// MARK: - 输入

func rejectSecure(_ element: AXUIElement) throws {
    if stringAttribute(element, kAXRoleAttribute as String) == "AXSecureTextField" {
        throw fail("SECURE_INPUT_PROTECTED", "不允许向密码输入框写入内容")
    }
}

func focusedElement(pid: pid_t) -> AXUIElement? {
    let app = AXUIElementCreateApplication(pid)
    guard let value = attribute(app, kAXFocusedUIElementAttribute as String) else { return nil }
    guard CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

func post(_ event: CGEvent?, to pid: pid_t) {
    event?.postToPid(pid)
}

func mouseEvent(_ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton, windowId: CGWindowID?, pid: pid_t) {
    guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button) else { return }
    if let windowId {
        event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(windowId))
        event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(windowId))
    }
    event.postToPid(pid)
}

func keyCode(for key: String) -> CGKeyCode? {
    let map: [String: CGKeyCode] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
        "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19,
        "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28,
        "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36,
        "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45,
        "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50, "delete": 51, "escape": 53,
        "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119,
        "pageup": 116, "pagedown": 121, "forwarddelete": 117,
    ]
    return map[key.lowercased()]
}

// MARK: - 运行时状态

struct ScopeState {
    let bundleId: String
    let elements: [AXUIElement]
    let frame: WindowFrame
    let windowId: CGWindowID
    let pid: pid_t
    let observationId: String
    let observedAt: Double
}

final class Runtime {
    private var scopes: [String: ScopeState] = [:]
    private var counter = 0

    func listApps() -> [String: Any] {
        let apps = runningApps()
            .filter { app in
                !isProtected(bundleId: app.bundleId)
                    && !protectedNames.contains(where: { $0.caseInsensitiveCompare(app.name) == .orderedSame })
            }
            .sorted { $0.name < $1.name }
            .map { ["bundleId": $0.bundleId, "name": $0.name, "pid": Int($0.pid), "isRunning": true] as [String: Any] }
        return ["applications": apps]
    }

    func observe(_ params: [String: Any]) throws -> [String: Any] {
        let app = try resolveApp(params["app"] as? String)
        try rejectProtectedApp(app)
        let capture = try captureWindow(pid: app.pid)
        try rejectProtected(capture.bundleId)
        if protectedNames.contains(where: { $0.caseInsensitiveCompare(capture.appName) == .orderedSame }) {
            throw fail("APP_PROTECTED", "不允许控制终端或 Pi Desktop 自身")
        }
        let maxDepth = min(max(params["maxDepth"] as? Int ?? 20, 1), 50)
        let maxNodes = min(max(params["maxNodes"] as? Int ?? 1000, 1), 5000)
        let snapshot = try observeAccessibility(pid: app.pid, frame: capture.frame, maxDepth: maxDepth, maxNodes: maxNodes)
        counter += 1
        let observationId = "obs-\(getpid())-\(counter)"
        let scopeId = params["scopeId"] as? String ?? "default"
        scopes[scopeId] = ScopeState(
            bundleId: capture.bundleId,
            elements: snapshot.elements,
            frame: capture.frame,
            windowId: capture.windowId,
            pid: app.pid,
            observationId: observationId,
            observedAt: Date().timeIntervalSince1970 * 1000
        )
        var result: [String: Any] = [
            "accessibilityTree": snapshot.tree,
            "application": ["bundleId": capture.bundleId, "name": capture.appName.isEmpty ? app.name : capture.appName, "pid": Int(app.pid)],
            "observationId": observationId,
            "observedAt": Int(Date().timeIntervalSince1970 * 1000),
            "truncated": snapshot.truncated,
            "windowId": Int(capture.windowId),
            "windowTitle": capture.windowTitle,
        ]
        if params["includeScreenshot"] as? Bool ?? true {
            result["screenshot"] = ["type": "image", "mimeType": "image/png", "data": capture.png]
            result["screenshotFrame"] = [
                "x": capture.frame.x, "y": capture.frame.y,
                "width": capture.frame.width, "height": capture.frame.height,
                "scale": capture.frame.scale,
            ]
        }
        return result
    }

    func act(_ params: [String: Any]) throws -> [String: Any] {
        guard let scopeId = params["scopeId"] as? String,
              let observationId = params["observationId"] as? String,
              let action = params["action"] as? [String: Any]
        else { throw fail("INVALID_REQUEST", "缺少 scopeId、observationId 或 action") }
        guard let state = scopes[scopeId], state.observationId == observationId else {
            throw fail("OBSERVATION_EXPIRED", "请先重新观察目标应用")
        }
        if Date().timeIntervalSince1970 * 1000 - state.observedAt > maxObservationAgeMs {
            scopes.removeValue(forKey: scopeId)
            throw fail("OBSERVATION_EXPIRED", "观察结果已超过 120 秒")
        }
        try rejectProtected(state.bundleId)
        if let app = params["app"] as? String, app.caseInsensitiveCompare(state.bundleId) != .orderedSame {
            throw fail("TARGET_CHANGED", "应用标识与观察结果不一致")
        }
        // 动作分发前移除观察，失败也不能重放
        scopes.removeValue(forKey: scopeId)
        try perform(action, state: state)
        Thread.sleep(forTimeInterval: 0.075)
        return ["observationId": observationId, "performedAt": Int(Date().timeIntervalSince1970 * 1000)]
    }

    private func perform(_ action: [String: Any], state: ScopeState) throws {
        guard let kind = action["kind"] as? String else {
            throw fail("INVALID_REQUEST", "action.kind 缺失")
        }
        switch kind {
        case "press", "perform_action", "set_value":
            guard let elementId = action["elementId"] as? Int, state.elements.indices.contains(elementId) else {
                throw fail("ELEMENT_NOT_FOUND", "elementId 超出可访问性树")
            }
            let element = state.elements[elementId]
            switch kind {
            case "press":
                guard AXUIElementPerformAction(element, kAXPressAction as CFString) == .success else {
                    throw fail("ACTION_FAILED", "元素不支持 AXPress")
                }
            case "perform_action":
                guard let name = action["action"] as? String, !name.isEmpty, name.count <= 200 else {
                    throw fail("INVALID_REQUEST", "action 名称无效")
                }
                var names: CFArray?
                guard AXUIElementCopyActionNames(element, &names) == .success,
                      let list = names as? [String], list.contains(name)
                else { throw fail("ACTION_UNSUPPORTED", "元素未声明该动作") }
                guard AXUIElementPerformAction(element, name as CFString) == .success else {
                    throw fail("ACTION_FAILED", "动作执行失败")
                }
            default:
                try rejectSecure(element)
                guard let value = action["value"] as? String else {
                    throw fail("INVALID_REQUEST", "value 缺失")
                }
                guard value.utf8.count <= 20_000 else { throw fail("INVALID_REQUEST", "value 超过 20KB") }
                guard AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFTypeRef) == .success else {
                    throw fail("ACTION_UNSUPPORTED", "该元素不支持直接赋值")
                }
            }
        case "click":
            let point = try readPoint(action["point"])
            try verifyPoint(point, state.frame)
            try verifyFocusedWindow(state)
            let button = (action["button"] as? String) == "right" ? CGMouseButton.right : .left
            let down: CGEventType = button == .right ? .rightMouseDown : .leftMouseDown
            let up: CGEventType = button == .right ? .rightMouseUp : .leftMouseUp
            mouseEvent(down, point, button, windowId: state.windowId, pid: state.pid)
            mouseEvent(up, point, button, windowId: state.windowId, pid: state.pid)
        case "drag":
            let from = try readPoint(action["from"])
            let to = try readPoint(action["to"])
            try verifyPoint(from, state.frame)
            try verifyPoint(to, state.frame)
            try verifyFocusedWindow(state)
            let duration = min(max(action["durationMs"] as? Int ?? 0, 0), 5000)
            mouseEvent(.leftMouseDown, from, .left, windowId: state.windowId, pid: state.pid)
            let steps = max(1, min(duration / 16, 120))
            for step in 1...steps {
                let progress = Double(step) / Double(steps)
                let point = CGPoint(x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress)
                mouseEvent(.leftMouseDragged, point, .left, windowId: state.windowId, pid: state.pid)
                if duration > 0 { Thread.sleep(forTimeInterval: Double(duration) / 1000 / Double(steps)) }
            }
            mouseEvent(.leftMouseUp, to, .left, windowId: state.windowId, pid: state.pid)
        case "scroll":
            let point = try readPoint(action["point"])
            try verifyPoint(point, state.frame)
            try verifyFocusedWindow(state)
            let deltaX = min(max(action["deltaX"] as? Int ?? 0, -10_000), 10_000)
            let deltaY = min(max(action["deltaY"] as? Int ?? 0, -10_000), 10_000)
            mouseEvent(.mouseMoved, point, .left, windowId: state.windowId, pid: state.pid)
            if let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: Int32(deltaY), wheel2: Int32(deltaX), wheel3: 0) {
                event.location = point
                event.postToPid(state.pid)
            }
        case "press_key":
            try verifyFocusedWindow(state)
            try rejectFocusedSecure(state.pid)
            guard let key = action["key"] as? String, key.count <= 32, let code = keyCode(for: key) else {
                throw fail("KEY_UNSUPPORTED", "不支持的按键")
            }
            let modifiers = action["modifiers"] as? [String] ?? []
            var flags: CGEventFlags = []
            for modifier in modifiers.prefix(4) {
                switch modifier {
                case "command": flags.insert(.maskCommand)
                case "control": flags.insert(.maskControl)
                case "option": flags.insert(.maskAlternate)
                case "shift": flags.insert(.maskShift)
                default: break
                }
            }
            for down in [true, false] {
                guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { continue }
                event.flags = flags
                event.postToPid(state.pid)
            }
        case "type_text":
            try verifyFocusedWindow(state)
            try rejectFocusedSecure(state.pid)
            guard let text = action["text"] as? String, text.utf8.count <= 20_000 else {
                throw fail("INVALID_REQUEST", "text 超过 20KB")
            }
            guard let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
                  let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)
            else { throw fail("ACTION_FAILED", "无法创建键盘事件") }
            down.keyboardSetUnicodeString(stringLength: text.utf16.count, unicodeString: Array(text.utf16))
            down.postToPid(state.pid)
            up.postToPid(state.pid)
        default:
            throw fail("INVALID_REQUEST", "未知动作：\(kind)")
        }
    }

    private func readPoint(_ raw: Any?) throws -> CGPoint {
        guard let object = raw as? [String: Any],
              let x = (object["x"] as? NSNumber)?.doubleValue,
              let y = (object["y"] as? NSNumber)?.doubleValue,
              x.isFinite, y.isFinite
        else { throw fail("INVALID_REQUEST", "坐标无效") }
        return CGPoint(x: x, y: y)
    }

    private func verifyPoint(_ point: CGPoint, _ frame: WindowFrame) throws {
        if point.x < frame.x || point.y < frame.y
            || point.x > frame.x + frame.width || point.y > frame.y + frame.height {
            throw fail("POINT_OUTSIDE_TARGET", "坐标不在观察窗口内")
        }
    }

    private func verifyFocusedWindow(_ state: ScopeState) throws {
        let app = AXUIElementCreateApplication(state.pid)
        guard let raw = attribute(app, kAXFocusedWindowAttribute as String),
              CFGetTypeID(raw) == AXUIElementGetTypeID()
        else { throw fail("TARGET_CHANGED", "目标应用没有焦点窗口") }
        let window = raw as! AXUIElement
        guard let position = pointAttribute(window, kAXPositionAttribute as String),
              let size = sizeAttribute(window, kAXSizeAttribute as String)
        else { throw fail("TARGET_CHANGED", "目标应用没有焦点窗口") }
        if abs(position.x - state.frame.x) > 6 || abs(position.y - state.frame.y) > 6
            || abs(size.width - state.frame.width) > 6 || abs(size.height - state.frame.height) > 6 {
            throw fail("TARGET_CHANGED", "目标窗口已移动或改变尺寸")
        }
    }

    private func rejectFocusedSecure(_ pid: pid_t) throws {
        guard let focused = focusedElement(pid: pid) else { return }
        try rejectSecure(focused)
    }
}

// MARK: - 主循环

// MARK: - 连接模式

/**
 * 通过 LaunchServices 启动时拿不到调用方的 stdio，宿主会先开一个 unix socket，
 * 再把 socket 接到 0/1 上；后面的 JSONL 循环不用区分两种启动方式。
 */
func connectHelperSocket(_ path: String) -> Int32 {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let capacity = MemoryLayout.size(ofValue: address.sun_path)
    guard path.utf8.count + 1 <= capacity else { return -1 }
    _ = withUnsafeMutablePointer(to: &address.sun_path) { pointer in
        pointer.withMemoryRebound(to: CChar.self, capacity: capacity) { destination in
            strcpy(destination, path)
        }
    }
    let size = socklen_t(MemoryLayout<sockaddr_un>.size)
    // App 刚被拉起时 socket 可能还没开始监听，短暂重试而不是直接失败
    for _ in 0..<100 {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        if fd < 0 { return -1 }
        let result = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, size) }
        }
        if result == 0 { return fd }
        close(fd)
        Thread.sleep(forTimeInterval: 0.05)
    }
    return -1
}

if let flag = CommandLine.arguments.firstIndex(of: "--connect"),
   flag + 1 < CommandLine.arguments.count {
    let socket = connectHelperSocket(CommandLine.arguments[flag + 1])
    guard socket >= 0 else {
        FileHandle.standardError.write(Data("computer-use helper: 无法连接宿主 socket\n".utf8))
        exit(1)
    }
    dup2(socket, STDIN_FILENO)
    dup2(socket, STDOUT_FILENO)
    if socket > STDERR_FILENO { close(socket) }
}

// 无窗口的 CLI 进程必须先连上 WindowServer，否则 ScreenCaptureKit 与
// CGEvent 会在 CGS_REQUIRE_INIT 处直接断言退出。
_ = NSApplication.shared
NSApplication.shared.setActivationPolicy(.prohibited)
_ = CGMainDisplayID()

let runtime = Runtime()

while let line = readLine(strippingNewline: true) {
    if line.utf8.count > maxRequestBytes {
        respond(id: "unknown", error: fail("REQUEST_TOO_LARGE", "请求超过 1MB"))
        continue
    }
    guard let data = line.data(using: .utf8),
          let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let id = request["id"] as? String,
          let method = request["method"] as? String
    else {
        respond(id: "unknown", error: fail("INVALID_REQUEST", "无法解析请求"))
        continue
    }
    let params = request["params"] as? [String: Any] ?? [:]
    do {
        switch method {
        case "ping":
            respond(id: id, result: ["protocolVersion": 1])
        case "get_permissions":
            respond(id: id, result: permissionState())
        case "request_permission":
            let kind = params["permission"] as? String
            if kind == "accessibility" {
                let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
                _ = AXIsProcessTrustedWithOptions(options)
            } else if kind == "screenRecording" {
                _ = CGRequestScreenCaptureAccess()
            }
            respond(id: id, result: permissionState())
        case "list_apps":
            respond(id: id, result: runtime.listApps())
        case "observe":
            respond(id: id, result: try runtime.observe(params))
        case "act":
            respond(id: id, result: try runtime.act(params))
        default:
            respond(id: id, error: fail("METHOD_NOT_FOUND", "未知方法：\(method)"))
        }
    } catch let error as HelperError {
        respond(id: id, error: error)
    } catch {
        respond(id: id, error: fail("HELPER_FAILED", error.localizedDescription))
    }
}
