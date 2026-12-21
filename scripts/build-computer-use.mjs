#!/usr/bin/env node
/**
 * 编译 macOS Computer Use helper。
 *
 * 只在 macOS 上编译；其它平台直接跳过，让 web 端和 CI 的非 mac 任务不受影响。
 *
 * 产物是 native/computer-use/Pi Desktop Computer Use.app：
 * macOS 的辅助功能与屏幕录制授权按「责任进程」归属，直接由 Electron 或终端 fork
 * 出来的裸二进制没有自己的 bundle 身份，用户授权的对象会变成启动它的 App（或
 * 什么都没有）。包成独立 App 后授权对象稳定且名字明确，不受宿主是谁影响。
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'native', 'computer-use', 'helper.swift')
const app = join(root, 'native', 'computer-use', 'Pi Desktop Computer Use.app')
const contents = join(app, 'Contents')
const output = join(contents, 'MacOS', 'pi-computer-use-helper')
const bundleId = 'dev.pidesktop.computer-use'
const displayName = 'Pi Desktop Computer Use'

if (process.platform !== 'darwin') {
  console.log('computer-use helper: skipped (macOS only)')
  process.exit(0)
}

mkdirSync(dirname(output), { recursive: true })
// 源码没变就不重复编译，避免每次 dist 都等一次 swiftc
if (existsSync(output) && existsSync(join(contents, 'Info.plist')) && statSync(output).mtimeMs >= statSync(source).mtimeMs) {
  console.log(`computer-use helper: up to date (${output})`)
  process.exit(0)
}
const args = [
  '-O',
  '-target',
  process.arch === 'x64' ? 'x86_64-apple-macosx14.0' : 'arm64-apple-macosx14.0',
  '-module-cache-path',
  join(root, 'node_modules', '.cache', 'swift'),
  '-o',
  output,
  source
]
try {
  // 先清掉旧包，避免残留文件混进新 bundle 的签名范围
  rmSync(app, { recursive: true, force: true })
  mkdirSync(dirname(output), { recursive: true })
  execFileSync('swiftc', args, { stdio: 'inherit' })
  chmodSync(output, 0o755)
  writeFileSync(
    join(contents, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${bundleId}</string>
<key>CFBundleName</key><string>${displayName}</string>
<key>CFBundleDisplayName</key><string>${displayName}</string>
<key>CFBundleExecutable</key><string>pi-computer-use-helper</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${process.env.PI_DESKTOP_VERSION || '1.0.0'}</string>
<key>CFBundleVersion</key><string>${process.env.PI_DESKTOP_VERSION || '1.0.0'}</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
<key>NSScreenCaptureUsageDescription</key><string>Pi Desktop 需要截取目标窗口，以便在你确认后执行电脑操作。</string>
</dict></plist>
`
  )
  // 固定签名身份能让 macOS 在重建后继续沿用已有授权；没配证书时退回 adhoc，
  // 每次重建都算新版本，需要重新授权一次。
  const identity = process.env.PI_DESKTOP_CODESIGN_IDENTITY || '-'
  execFileSync('codesign', ['--force', '--sign', identity, '--identifier', bundleId, app], { stdio: 'inherit' })
  if (identity === '-') {
    console.log('computer-use helper: adhoc signed; set PI_DESKTOP_CODESIGN_IDENTITY to keep macOS grants across rebuilds')
  }
  console.log(`computer-use helper: built ${output}`)
} catch (error) {
  // 没装 Xcode 命令行工具时不要静默生成一个空 helper
  console.error('computer-use helper: build failed')
  console.error(String(error?.message ?? error))
  process.exit(1)
}
