import type {
  BrowserState,
  DesktopSettings,
  HostCommand,
  HostEnvelope,
  MobileAccessInfo,
  NotifyTarget,
  PiBridge,
  RefFileData,
  RunningChannel
} from '../../shared/protocol'
import { pickPath } from './lib/workspace-picker'
import { setConnectionState } from './lib/connection-status'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_TEXT_BYTES = 256 * 1024

function uiText(zh: string, en: string): string {
  return document.documentElement.lang === 'en' ? en : zh
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {})
    }
  })
  if (!response.ok) {
    const detail = await response.text()
    throw new Error(detail || `HTTP ${response.status}`)
  }
  return (await response.json()) as T
}

function fileToRef(file: File): Promise<RefFileData> {
  const base = { path: file.name, name: file.name, size: file.size }
  const image = file.type.startsWith('image/')
  if (image && file.size > MAX_IMAGE_BYTES) {
    return Promise.resolve({ ...base, kind: 'image', mimeType: file.type, error: '图片超过 8 MB' })
  }
  if (!image && file.size > MAX_TEXT_BYTES) {
    return Promise.resolve({ ...base, kind: 'binary', mimeType: file.type, error: '文件超过 256 KB' })
  }
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onerror = () => resolve({ ...base, kind: 'binary', error: '读取失败' })
    reader.onload = () => {
      const result = reader.result
      if (typeof result !== 'string') {
        resolve({ ...base, kind: 'binary', error: '读取失败' })
        return
      }
      resolve(
        image
          ? { ...base, kind: 'image', mimeType: file.type, dataUrl: result }
          : { ...base, kind: 'text', mimeType: file.type, content: result }
      )
    }
    if (image) reader.readAsDataURL(file)
    else reader.readAsText(file)
  })
}

function pickFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.onchange = () => resolve(Array.from(input.files ?? []))
    input.click()
  })
}

function webMobileAccessInfo(): MobileAccessInfo {
  return {
    enabled: false,
    running: false,
    port: 0,
    urls: [],
    code: null,
    remoteEnabled: false,
    remoteRunning: false,
    remoteUrl: null,
    remoteProvider: null,
    remoteExpiresAt: null
  }
}

export function installWebBridge(): void {
  if (window.pi) return
  document.documentElement.dataset.runtime = 'web'
  document.title = 'Pi Desktop'

  const hostListeners = new Set<(envelope: HostEnvelope) => void>()
  const notifyClickListeners = new Set<(target: NotifyTarget) => void>()

  let reconnectTimer: number | null = null
  let reconnectDelay = 1000
  const connectEvents = (): void => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(`${protocol}//${window.location.host}/api/events`)
    socket.onopen = () => {
      reconnectDelay = 1000
      setConnectionState('open')
    }
    socket.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as {
          kind: 'host'
          workspace: string
          channel?: string
          event: HostEnvelope['event']
        }
        if (payload.kind !== 'host') return
        for (const listener of hostListeners) {
          listener({
            workspace: payload.workspace,
            event: payload.event,
            ...(payload.channel ? { channel: payload.channel } : {})
          })
        }
      } catch {
        // 忽略无法解析的事件
      }
    }
    socket.onerror = () => {
      socket.close()
    }
    socket.onclose = () => {
      if (reconnectTimer !== null) return
      // 断开后面板先给出可见提示，重连成功再撤掉
      setConnectionState('reconnecting')
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null
        connectEvents()
      }, reconnectDelay)
      reconnectDelay = Math.min(reconnectDelay * 2, 10_000)
    }
  }
  connectEvents()

  const bridge: PiBridge = {
    runtime: 'web',
    send(workspace: string, command: HostCommand, channel?: string): void {
      void api('/api/command', {
        method: 'POST',
        body: JSON.stringify({ workspace, command, ...(channel ? { channel } : {}) })
      }).catch((error) => console.error('[pi-mobile] command failed', error))
    },
    async closeChannel(channel: string): Promise<void> {
      await api('/api/channel/close', {
        method: 'POST',
        body: JSON.stringify({ channel })
      })
    },
    async listChannels(): Promise<RunningChannel[]> {
      const result = await api<{ channels?: RunningChannel[] }>('/api/channels')
      return Array.isArray(result.channels) ? result.channels : []
    },
    onEvent(listener) {
      hostListeners.add(listener)
      return () => hostListeners.delete(listener)
    },
    terminalStart(): Promise<string> {
      return Promise.reject(new Error('Web 版不支持内置终端'))
    },
    terminalWrite(): void {},
    terminalResize(): void {},
    terminalStop(): void {},
    onTerminalData() {
      return () => undefined
    },
    onTerminalExit() {
      return () => undefined
    },
    async pickWorkspace(): Promise<string | null> {
      const path = await pickPath('workspace')
      if (!path?.trim()) return null
      const result = await api<{ ok: boolean; path?: string }>('/api/workspace/validate', {
        method: 'POST',
        body: JSON.stringify({ path: path.trim() })
      })
      if (!result.ok || !result.path) {
        window.alert(
          uiText(
            '目录不存在，或当前账号没有访问权限',
            'The folder does not exist, or this account has no access'
          )
        )
        return null
      }
      return result.path
    },
    async closeWorkspace(workspace: string): Promise<void> {
      await api('/api/workspace/close', {
        method: 'POST',
        body: JSON.stringify({ workspace })
      })
    },
    async openPath(path: string): Promise<string | null> {
      const result = await api<{ ok: boolean; error?: string }>('/api/open-path', {
        method: 'POST',
        body: JSON.stringify({ path })
      })
      return result.ok ? (result.error ?? null) : (result.error ?? '打开失败')
    },
    async showInFolder(path: string): Promise<string | null> {
      const result = await api<{ ok: boolean; error?: string }>('/api/show-in-folder', {
        method: 'POST',
        body: JSON.stringify({ path })
      })
      return result.ok ? null : (result.error ?? '定位失败')
    },
    async pickDirectory(): Promise<string | null> {
      const path = await pickPath('directory')
      if (!path?.trim()) return null
      const result = await api<{ ok: boolean; path: string }>('/api/path/validate', {
        method: 'POST',
        body: JSON.stringify({ path: path.trim() })
      })
      if (!result.ok) {
        window.alert(
          uiText(
            '目录不存在，或当前账号没有访问权限',
            'The folder does not exist, or this account has no access'
          )
        )
        return null
      }
      return result.path
    },
    async listSystemFonts(): Promise<string[]> {
      return api<string[]>('/api/fonts')
    },
    async listOpeners() {
      return api('/api/openers')
    },
    async pickRefFiles(): Promise<RefFileData[]> {
      const files = await pickFiles()
      return Promise.all(files.map(fileToRef))
    },
    async readRefFiles(paths: string[]): Promise<RefFileData[]> {
      return api<RefFileData[]>('/api/ref-files', {
        method: 'POST',
        body: JSON.stringify({ paths })
      })
    },
    async readClipboardImage(): Promise<RefFileData | null> {
      try {
        const items = await navigator.clipboard.read()
        for (const item of items) {
          const type = item.types.find((candidate) => candidate.startsWith('image/'))
          if (!type) continue
          const blob = await item.getType(type)
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(String(reader.result))
            reader.onerror = () => reject(reader.error)
            reader.readAsDataURL(blob)
          })
          return {
            path: 'clipboard',
            name: 'clipboard.png',
            size: blob.size,
            kind: 'image',
            mimeType: type,
            dataUrl
          }
        }
      } catch {
        // 浏览器不支持或用户拒绝剪贴板权限
      }
      return null
    },
    async gitInfo(path: string) {
      return api(`/api/git?repo=${encodeURIComponent(path)}`)
    },
    async createWorktree(input) {
      return api('/api/git/worktree', {
        method: 'POST',
        body: JSON.stringify(input)
      })
    },
    async gitCheckout(input) {
      return api('/api/git/checkout', {
        method: 'POST',
        body: JSON.stringify(input)
      })
    },
    async gitReview(path: string) {
      return api(`/api/git/review?repo=${encodeURIComponent(path)}`)
    },
    async gitReviewFile(input) {
      return api('/api/git/review-file', {
        method: 'POST',
        body: JSON.stringify(input)
      })
    },
    async gitStage(input) {
      return api('/api/git/stage', {
        method: 'POST',
        body: JSON.stringify(input)
      })
    },
    async scratchWorkspace(): Promise<string> {
      const result = await api<{ path: string }>('/api/scratch')
      return result.path
    },
    async getSettings(): Promise<DesktopSettings> {
      return api<DesktopSettings>('/api/settings')
    },
    async updateSettings(patch: Partial<DesktopSettings>): Promise<DesktopSettings> {
      return api<DesktopSettings>('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify(patch)
      })
    },
    async openExternal(url: string): Promise<void> {
      if (!/^https?:\/\//i.test(url)) return
      // 用真实链接点击打开，避免 window.open 在异步回调里被浏览器拦截。
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.target = '_blank'
      anchor.rel = 'noopener noreferrer'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    },
    async browserOpen(url?: string): Promise<void> {
      if (url) window.open(url, '_blank', 'noopener,noreferrer')
    },
    async browserNavigate(url: string): Promise<void> {
      window.open(url, '_blank', 'noopener,noreferrer')
    },
    async browserAction() {},
    browserLayout() {},
    async browserGetState(): Promise<BrowserState> {
      return { url: '', title: '', loading: false, canGoBack: false, canGoForward: false }
    },
    onBrowserState() {
      return () => undefined
    },
    onBrowserOpenRequest() {
      return () => undefined
    },
    async appInfo() {
      return api('/api/info')
    },
    async exportDiagnostics() {
      return api<{ path: string | null }>('/api/diagnostics', {
        method: 'POST',
        body: '{}'
      })
    },
    notify(input) {
      if (typeof Notification === 'undefined') return
      const show = (): void => {
        const notification = new Notification(input.title, { body: input.body })
        notification.onclick = () => {
          window.focus()
          for (const listener of notifyClickListeners) {
            listener({
              kind: input.kind,
              workspace: input.workspace,
              sessionFile: input.sessionFile
            })
          }
          notification.close()
        }
      }
      if (Notification.permission === 'granted') {
        show()
      } else if (Notification.permission !== 'denied') {
        void Notification.requestPermission().then((permission) => {
          if (permission === 'granted') show()
        })
      }
    },
    onNotifyClick(listener) {
      notifyClickListeners.add(listener)
      return () => notifyClickListeners.delete(listener)
    },
    setBadgeCount(count: number): void {
      document.title = count > 0 ? `(${count}) Pi Desktop` : 'Pi Desktop'
    },
    async checkForUpdates() {
      const info = await api<{ version: string }>('/api/info')
      return { status: 'latest', currentVersion: info.version }
    },
    downloadUpdate(): Promise<void> {
      return Promise.resolve()
    },
    installUpdate() {},
    async getUpdateState() {
      const info = await api<{ version: string }>('/api/info')
      return { status: 'latest', currentVersion: info.version }
    },
    onUpdateState() {
      return () => undefined
    },
    async marketCatalog(force = false) {
      return api(`/api/market${force ? '?force=1' : ''}`)
    },
    async listSubagentRuns(input) {
      const query = new URLSearchParams({
        workspace: input.workspace,
        sessionFile: input.sessionFile ?? '',
        sessionId: input.sessionId ?? ''
      })
      return api(`/api/subagent-runs?${query}`)
    },
    async readSubagentRun(input) {
      const query = new URLSearchParams({
        workspace: input.workspace,
        sessionFile: input.sessionFile ?? '',
        sessionId: input.sessionId ?? '',
        runId: input.runId,
        agent: input.agent
      })
      return api(`/api/subagent-run?${query}`)
    },
    async controlSubagentRun(input) {
      return api('/api/subagent-control', {
        method: 'POST',
        body: JSON.stringify(input)
      })
    },
    async scheduledTasks() {
      return api('/api/scheduled-tasks')
    },
    async createScheduledTask(input) {
      return api('/api/scheduled-tasks', {
        method: 'POST',
        body: JSON.stringify(input)
      })
    },
    async updateScheduledTask(input) {
      return api('/api/scheduled-tasks', {
        method: 'PATCH',
        body: JSON.stringify(input)
      })
    },
    async deleteScheduledTask(id: string) {
      return api(`/api/scheduled-tasks?id=${encodeURIComponent(id)}`, {
        method: 'DELETE'
      })
    },
    getMobileAccessInfo(): Promise<MobileAccessInfo> {
      return Promise.resolve(webMobileAccessInfo())
    },
    configureMobileAccess(): Promise<MobileAccessInfo> {
      return Promise.resolve(webMobileAccessInfo())
    },
    rotateMobileAccessCode(): Promise<MobileAccessInfo> {
      return Promise.resolve(webMobileAccessInfo())
    }
  }

  window.pi = bridge
}
