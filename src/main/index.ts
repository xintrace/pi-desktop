import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  WebContentsView,
  clipboard,
  dialog,
  ipcMain,
  net,
  screen,
  session,
  shell
} from 'electron'
import * as pty from 'node-pty'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve, sep } from 'node:path'
import type {
  BrowserAction,
  BrowserBounds,
  BrowserLayout,
  BrowserState,
  CommandEnvelope,
  DesktopSettings,
  HostEnvelope,
  HostEvent,
  MobileAccessInfo,
  NotifyInput,
  NotifyTarget,
  RefFileData,
  RunningChannel
} from '../shared/protocol'
import { getSettings, initSettings, rememberWorkspace, updateSettings } from './settings'
import { acceptsCommands, resolveChannel, type RoutingContext } from './command-routing'
import { isExistingWorkspace, WorkspaceManager } from './workspace-manager'
import {
  createWorktree,
  checkoutBranch,
  readGitInfo,
  readReview,
  readReviewFile,
  stageReviewFile
} from './git'
import { scratchWorkspacePath } from './scratch'
import { listAvailableOpeners, openWithApp } from './openers'
import { expandPath } from './path-expand'
import { listSystemFonts } from './fonts'
import { initMarket, marketCatalog } from './market'
import {
  controlSubagentRun,
  listSubagentRuns,
  readSubagentRun,
  startSubagentWatcher
} from './subagents'
import { MobileAccessServer } from './mobile-access'
import { CloudflareTunnel } from './cloudflare-tunnel'
import {
  checkForUpdates,
  downloadUpdate,
  getUpdateState,
  initUpdater,
  quitAndInstall,
  setRunningConversationsProvider
} from './updater'
import {
  createScheduledTask,
  deleteScheduledTask,
  initScheduledTasks,
  listScheduledTasks,
  scheduledTasksPath,
  startScheduledTasks,
  stopScheduledTasks,
  updateScheduledTask
} from './scheduled-tasks'
import { mergeLegacyUserData } from './user-data'
import { updateWorkbench, usageReport, workbenchSnapshot } from './workbench-data'
import type { WorkbenchAction } from '../shared/protocol'

const isDev = !app.isPackaged

// 显示名用 Pi Desktop，但数据目录固定为 pi-desktop：既延续旧版本数据，
// 也避免 Electron 在 ready 之后改名时把 Chromium 缓存写到另一个目录。
app.setName('Pi Desktop')
const canonicalUserData = join(app.getPath('appData'), 'pi-desktop')

/**
 * 旧版本使用 package name 作为 userData 目录。应用改名后把旧目录复制到新位置，
 * 避免工作区、设置和手机配对码看起来丢失；旧目录保留，便于回退旧版本。
 */
// 开发/并行测试：用独立 userData，避免和已运行实例抢单实例锁
const customUserData = process.env.PI_HARNESS_USER_DATA ?? process.env.PI_DESKTOP_USER_DATA
if (customUserData) {
  app.setPath('userData', customUserData)
} else {
  app.setPath('userData', canonicalUserData)
}
if (process.platform === 'darwin' && !customUserData) {
  mergeLegacyUserData(canonicalUserData)
}

initSettings(app.getPath('userData'))
initMarket({
  cacheDir: app.getPath('userData'),
  fetch: (input, init) => net.fetch(input as string, init)
})

// 开发/自动化：允许通过环境变量打开 CDP 端口，便于无点击验证
const debugPort = process.env.PI_HARNESS_DEBUG_PORT ?? process.env.PI_DESKTOP_DEBUG_PORT
if (debugPort) {
  app.commandLine.appendSwitch('remote-debugging-port', debugPort)
}

let mainWindow: BrowserWindow | null = null
let manager: WorkspaceManager | null = null
let stopSubagentWatcher: (() => void) | null = null
let mobileAccess: MobileAccessServer | null = null
let cloudflareTunnel: CloudflareTunnel | null = null
/** 正在跑 turn 的工作区；退出安装前用来提示会中断哪些对话 */
const activeRuns = new Set<string>()
/** 内置浏览器：所有会话共用一套持久化登录态，面板只负责定位和显隐 */
let browserView: WebContentsView | null = null
let browserError: string | null = null
let browserSessionReady = false

const BROWSER_PARTITION = 'persist:pi-browser'

/** 命令落点规则：三个宿主共用一套，避免只有某端能新建会话 */
const routingContext: RoutingContext = {
  scratchPath: scratchWorkspacePath(),
  exists: (path) => isExistingWorkspace(path)
}

function log(line: string): void {
  console.log(line)
  try {
    const dir = join(app.getPath('userData'), 'logs')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'agent-host.log'), `${new Date().toISOString()} ${line}\n`)
  } catch {
    // 日志失败不影响主流程
  }
}

function broadcast(workspace: string, event: HostEvent, channel?: string): void {
  const envelope: HostEnvelope = channel && channel !== workspace ? { workspace, channel, event } : { workspace, event }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pi:event', envelope)
  }
  mobileAccess?.broadcast(envelope)
}

function normalizedFsPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/** 子代理 status.json 里的 cwd 用来把变更事件路由回对应工作区的窗口 */
function workspaceForSubagentCwd(cwd: string): string | null {
  const settings = getSettings()
  const candidates = [
    settings.workspace,
    settings.defaultWorkspace,
    ...settings.recentWorkspaces,
    ...(manager?.runningWorkspaces() ?? [])
  ].filter((item): item is string => typeof item === 'string' && isExistingWorkspace(item))
  const target = normalizedFsPath(cwd)
  for (const workspace of [...new Set(candidates)]) {
    const root = normalizedFsPath(workspace)
    if (target === root || target.startsWith(`${root}${sep}`)) return workspace
  }
  return null
}

/** 浏览器错误跟随界面语言；未设置时与渲染进程一致，默认英文 */
const browserText = (zh: string, english: string): string =>
  getSettings().locale === 'zh' ? zh : english

/** 只接受 http/https；裸域名补 https，其它协议一律拒绝 */
function normalizeBrowserUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^(javascript|data|file|vbscript|about):/i.test(trimmed)) return null
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) return null
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

function currentBrowserState(): BrowserState {
  const contents = browserView && !browserView.webContents.isDestroyed() ? browserView.webContents : null
  return {
    url: contents?.getURL() ?? '',
    title: contents?.getTitle() ?? '',
    loading: contents?.isLoading() ?? false,
    canGoBack: contents?.navigationHistory.canGoBack() ?? false,
    canGoForward: contents?.navigationHistory.canGoForward() ?? false,
    ...(browserError ? { error: browserError } : {})
  }
}

function sendBrowserState(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pi:browser-state', currentBrowserState())
  }
}

/** 插件或其它入口直接调用浏览器 IPC 时，同时请求渲染进程展开右侧面板 */
function requestBrowserPanel(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pi:browser-open-request')
  }
}

function configureBrowserSession(): void {
  if (browserSessionReady) return
  browserSessionReady = true
  const browserSession = session.fromPartition(BROWSER_PARTITION)
  // 内置页面不需要摄像头、麦克风、定位等系统权限，默认全部拒绝。
  browserSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  browserSession.setPermissionCheckHandler(() => false)
}

function ensureBrowserView(): WebContentsView | null {
  if (!mainWindow || mainWindow.isDestroyed()) return null
  if (browserView && !browserView.webContents.isDestroyed()) return browserView

  configureBrowserSession()
  const view = new WebContentsView({
    webPreferences: {
      partition: BROWSER_PARTITION,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  view.setBackgroundColor('#ffffff')
  view.setVisible(false)
  mainWindow.contentView.addChildView(view)
  browserView = view

  const contents = view.webContents
  // 插件/网页里的 target=_blank 不另开系统窗口，直接在内置浏览器里继续导航。
  contents.setWindowOpenHandler(({ url }) => {
    const target = normalizeBrowserUrl(url)
    if (target) void navigateBrowser(target)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (!normalizeBrowserUrl(url)) event.preventDefault()
  })
  contents.on('will-redirect', (event, url) => {
    if (!normalizeBrowserUrl(url)) event.preventDefault()
  })
  contents.on('did-start-loading', () => {
    browserError = null
    sendBrowserState()
  })
  contents.on('did-stop-loading', () => sendBrowserState())
  contents.on('did-navigate', () => sendBrowserState())
  contents.on('did-navigate-in-page', () => sendBrowserState())
  contents.on('page-title-updated', () => sendBrowserState())
  contents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // -3 是用户主动中止，不算错误
    if (!isMainFrame || errorCode === -3) return
    browserError = browserText(
      `页面加载失败：${errorDescription || errorCode}${validatedURL ? `（${validatedURL}）` : ''}`,
      `Page failed to load: ${errorDescription || errorCode}${validatedURL ? ` (${validatedURL})` : ''}`
    )
    sendBrowserState()
  })
  contents.on('render-process-gone', () => {
    browserError = browserText(
      '内置浏览器进程已退出，请重新加载',
      'The built-in browser process exited; reload the page'
    )
    sendBrowserState()
  })
  contents.on('destroyed', () => {
    if (browserView?.webContents === contents) {
      browserView = null
    }
  })
  return view
}

async function navigateBrowser(url: string): Promise<void> {
  const view = ensureBrowserView()
  if (!view) return
  const target = normalizeBrowserUrl(url)
  if (!target) {
    browserError = browserText('只支持 http/https 网址', 'Only http/https URLs are supported')
    sendBrowserState()
    return
  }
  browserError = null
  try {
    await view.webContents.loadURL(target)
  } catch (error) {
    const message = String(error)
    if (!/ERR_ABORTED|\(-3\)/.test(message)) {
      browserError = browserText(`页面加载失败：${message}`, `Page failed to load: ${message}`)
    }
  }
  sendBrowserState()
}

function applyBrowserLayout(layout: BrowserLayout): void {
  let view = browserView && !browserView.webContents.isDestroyed() ? browserView : null
  if (!view && layout.visible) view = ensureBrowserView()
  if (!view) return
  if (!layout.visible || !layout.bounds) {
    view.setVisible(false)
    return
  }
  const bounds: BrowserBounds = {
    x: Math.max(0, Math.round(layout.bounds.x)),
    y: Math.max(0, Math.round(layout.bounds.y)),
    width: Math.max(0, Math.round(layout.bounds.width)),
    height: Math.max(0, Math.round(layout.bounds.height))
  }
  if (bounds.width < 2 || bounds.height < 2) {
    view.setVisible(false)
    return
  }
  view.setBounds(bounds)
  view.setVisible(true)
}

function clampTerminalSize(value: unknown, fallback: number, min: number, max: number): number {
  const size = Number(value)
  return Number.isFinite(size) ? Math.min(max, Math.max(min, Math.round(size))) : fallback
}

function windowBoundsFromSettings(): { x?: number; y?: number; width: number; height: number } {
  const saved = getSettings().windowBounds
  if (!saved) return { width: 1240, height: 820 }
  const { x, y } = saved
  if (x === undefined || y === undefined) return saved
  const visible = screen.getAllDisplays().some(({ workArea }) => {
    return (
      x < workArea.x + workArea.width &&
      x + saved.width > workArea.x &&
      y < workArea.y + workArea.height &&
      y + saved.height > workArea.y
    )
  })
  // 显示器变化后旧坐标可能落在屏幕外，此时交给 Electron 重新居中
  return visible ? saved : { width: saved.width, height: saved.height }
}

/**
 * 开发态图标：`npm run dev` 跑的是 Electron 可执行文件本身，Dock 里默认是 Electron 的图标。
 * 打包后的 .app 由 icns 决定，这里只补开发态；找不到图标文件就跳过。
 */
function devIconPath(): string | null {
  if (app.isPackaged) return null
  const icon = join(__dirname, '../../build/icon.png')
  return existsSync(icon) ? icon : null
}

function createWindow(): void {
  const saved = windowBoundsFromSettings()
  mainWindow = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    x: saved.x,
    y: saved.y,
    minWidth: 900,
    minHeight: 600,
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 15 },
    backgroundColor: '#ffffff',
    title: 'Pi Desktop',
    // 打包后由 .app 自带 icns 决定图标；dev 下这里让窗口本身也带上图标（Linux/Windows 生效）
    ...(process.platform === 'darwin' || !devIconPath() ? {} : { icon: devIconPath() as string }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl && url.startsWith(devUrl)) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  })

  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // 开发/自动化：PI_HARNESS_CAPTURE=/path/shot.png 时截图窗口，便于无人值守验证 UI
  const capturePath = process.env.PI_HARNESS_CAPTURE ?? process.env.PI_DESKTOP_CAPTURE
  if (capturePath) {
    mainWindow.webContents.once('did-finish-load', () => {
      const delay = Number(
        process.env.PI_HARNESS_CAPTURE_DELAY ?? process.env.PI_DESKTOP_CAPTURE_DELAY ?? 5000
      )
      setTimeout(() => {
        void mainWindow?.webContents
          .capturePage()
          .then((image) => {
            writeFileSync(capturePath, image.toPNG())
            log(`[capture] ${capturePath}`)
          })
          .catch((error: unknown) => log(`[capture] failed ${String(error)}`))
      }, delay)
    })
  }

  mainWindow.on('close', () => {
    const bounds = mainWindow?.getBounds()
    if (bounds) updateSettings({ windowBounds: bounds })
  })

  mainWindow.on('closed', () => {
    browserView = null
    mainWindow = null
  })
}

function buildMenu(): void {
  const en = getSettings().locale === 'en'
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Pi Desktop',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide', label: en ? 'Hide Pi Desktop' : '隐藏 Pi Desktop' },
        { role: 'hideOthers', label: en ? 'Hide Others' : '隐藏其他' },
        { role: 'unhide', label: en ? 'Show All' : '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: en ? 'Quit Pi Desktop' : '退出 Pi Desktop' }
      ]
    },
    {
      label: en ? 'Edit' : '编辑',
      submenu: [
        { role: 'undo', label: en ? 'Undo' : '撤销' },
        { role: 'redo', label: en ? 'Redo' : '重做' },
        { type: 'separator' },
        { role: 'cut', label: en ? 'Cut' : '剪切' },
        { role: 'copy', label: en ? 'Copy' : '复制' },
        { role: 'paste', label: en ? 'Paste' : '粘贴' },
        { role: 'selectAll', label: en ? 'Select All' : '全选' }
      ]
    },
    {
      label: en ? 'View' : '视图',
      submenu: [
        { role: 'reload', label: en ? 'Reload' : '重新载入' },
        { role: 'toggleDevTools', label: en ? 'Toggle Developer Tools' : '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: en ? 'Actual Size' : '实际大小' },
        { role: 'zoomIn', label: en ? 'Zoom In' : '放大' },
        { role: 'zoomOut', label: en ? 'Zoom Out' : '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: en ? 'Toggle Full Screen' : '全屏' }
      ]
    },
    {
      label: en ? 'Window' : '窗口',
      submenu: [
        { role: 'minimize', label: en ? 'Minimize' : '最小化' },
        { role: 'zoom', label: en ? 'Zoom' : '缩放' },
        { role: 'close', label: en ? 'Close' : '关闭' }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

let piVersionCache: string | null | undefined

/** 打包进应用的 pi SDK 版本（关于页展示） */
function bundledPiVersion(): string | null {
  if (piVersionCache !== undefined) return piVersionCache
  const file = join(
    app.getAppPath(),
    'node_modules',
    '@earendil-works',
    'pi-coding-agent',
    'package.json'
  )
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version?: string }
    piVersionCache = parsed.version ?? null
  } catch {
    piVersionCache = null
  }
  return piVersionCache
}

/** 文本引用上限：超过则不内联，只提示大小 */
const MAX_REF_TEXT_BYTES = 256 * 1024
/** 图片上限：超过让用户自己压缩，避免把大图塞进请求 */
const MAX_REF_IMAGE_BYTES = 8 * 1024 * 1024

function mimeOfExtension(path: string): string | undefined {
  switch (extname(path).toLowerCase()) {
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.gif':
      return 'image/gif'
    case '.webp':
      return 'image/webp'
    case '.bmp':
      return 'image/bmp'
    default:
      return undefined
  }
}

function looksBinary(buffer: Buffer): boolean {
  const probe = buffer.subarray(0, Math.min(buffer.length, 4096))
  for (const byte of probe) if (byte === 0) return true
  return false
}

const text = (zh: string, english: string): string =>
  getSettings().locale === 'en' ? english : zh

/** 把一个本机路径读成可引用的数据；失败时返回带 error 的条目而不是抛错 */
function readRefFile(path: string): RefFileData {
  const name = basename(path)
  const base = { path, name, size: 0 }
  if (!existsSync(path)) return { ...base, kind: 'binary', error: text('文件不存在', 'File not found') }
  let size = 0
  try {
    const stats = statSync(path)
    if (stats.isDirectory()) {
      return { ...base, kind: 'binary', error: text('不支持引用文件夹', 'Folders cannot be referenced') }
    }
    size = stats.size
  } catch (error) {
    return { ...base, kind: 'binary', error: String(error) }
  }

  const mimeType = mimeOfExtension(path)
  if (mimeType) {
    if (size > MAX_REF_IMAGE_BYTES) {
      return {
        ...base,
        size,
        kind: 'image',
        mimeType,
        error: text('图片超过 8 MB，请先压缩', 'Image is over 8 MB; compress it first')
      }
    }
    try {
      const buffer = readFileSync(path)
      if (buffer.length === 0) {
        return {
          ...base,
          size,
          kind: 'image',
          mimeType,
          error: text('无法解析这张图片', 'Could not read this image')
        }
      }
      return {
        ...base,
        size,
        kind: 'image',
        mimeType,
        dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`
      }
    } catch (error) {
      return { ...base, size, kind: 'image', mimeType, error: String(error) }
    }
  }

  if (size > MAX_REF_TEXT_BYTES) {
    return {
      ...base,
      size,
      kind: 'text',
      error: text(
        '文件超过 256 KB，请改用 @ 引用让 pi 自己读',
        'File is over 256 KB; use @ so pi reads it itself'
      )
    }
  }
  try {
    const buffer = readFileSync(path)
    if (looksBinary(buffer)) {
      return { ...base, size, kind: 'binary', error: text('二进制文件，无法内联', 'Binary file cannot be inlined') }
    }
    return { ...base, size, kind: 'text', content: buffer.toString('utf8') }
  } catch (error) {
    return { ...base, size, kind: 'text', error: String(error) }
  }
}

function ensureMobileAccessServer(): MobileAccessServer | null {
  if (!manager) return null
  if (!mobileAccess) {
    mobileAccess = new MobileAccessServer({
      appRoot: app.getAppPath(),
      rendererRoot: join(app.getAppPath(), 'out', 'renderer'),
      dataDir: app.getPath('userData'),
      manager,
      text,
      onLog: log
    })
  }
  return mobileAccess
}

function ensureCloudflareTunnel(): CloudflareTunnel {
  if (!cloudflareTunnel) {
    cloudflareTunnel = new CloudflareTunnel({
      resourcesPath: process.resourcesPath,
      appRoot: app.getAppPath(),
      isPackaged: app.isPackaged,
      text,
      onLog: log
    })
  }
  return cloudflareTunnel
}

function currentMobileAccessInfo(): MobileAccessInfo {
  const info =
    mobileAccess?.info() ?? {
      enabled: getSettings().mobileAccessEnabled === true,
      running: false,
      port: getSettings().mobileAccessPort ?? 3188,
      urls: [],
      code: null,
      remoteEnabled: getSettings().mobileRemoteAccessEnabled === true,
      remoteRunning: false,
      remoteUrl: null,
      remoteProvider: null,
      remoteExpiresAt: null
    }
  const remote = cloudflareTunnel?.state()
  return {
    ...info,
    running: info.running && info.enabled,
    remoteEnabled: getSettings().mobileRemoteAccessEnabled === true,
    remoteRunning: remote?.running ?? false,
    remoteUrl: remote?.url ?? null,
    remoteProvider: remote?.provider ?? null,
    remoteExpiresAt: remote?.expiresAt ?? null,
    ...(remote?.error ? { remoteError: remote.error } : {}),
    ...(remote?.warning ? { remoteWarning: remote.warning } : {})
  }
}

async function configureMobileAccess(input: {
  enabled: boolean
  port?: number
  remoteEnabled?: boolean
}): Promise<MobileAccessInfo> {
  const previous = currentMobileAccessInfo()
  const remoteEnabled = input.remoteEnabled ?? previous.remoteEnabled
  const next = updateSettings({
    mobileAccessEnabled: input.enabled,
    mobileRemoteAccessEnabled: remoteEnabled,
    ...(input.port !== undefined ? { mobileAccessPort: input.port } : {})
  })
  const server = ensureMobileAccessServer()
  if (!server) return currentMobileAccessInfo()
  if (!next.mobileAccessEnabled) {
    await cloudflareTunnel?.stop()
    await server.stop()
    return currentMobileAccessInfo()
  }
  const portChanged = previous.port !== (next.mobileAccessPort ?? 3188)
  if (portChanged) await cloudflareTunnel?.stop()
  const started = portChanged && previous.running ? await server.restart() : await server.start()
  if (started.running && remoteEnabled) {
    await ensureCloudflareTunnel().start(started.port)
  } else {
    await cloudflareTunnel?.stop()
  }
  return currentMobileAccessInfo()
}

function registerIpc(): void {
  ipcMain.on('pi:send', (_event, envelope: CommandEnvelope) => {
    if (!envelope || typeof envelope.workspace !== 'string' || !envelope.command) return
    const channel = resolveChannel(envelope.workspace, envelope.channel)
    // 草稿目录允许还不存在：agent host 会在开会话时把它建回来
    if (!acceptsCommands(envelope.workspace, routingContext)) {
      broadcast(
        envelope.workspace,
        {
          type: 'error',
          message: text(
            `工作区不存在：${envelope.workspace}`,
            `Workspace not found: ${envelope.workspace}`
          )
        },
        channel
      )
      return
    }
    manager?.send(envelope.workspace, envelope.command, channel)
  })

  /** 关掉一条通道（一个会话）；不传通道就是整个项目 */
  ipcMain.handle('pi:close-channel', async (_event, channel: string) => {
    if (typeof channel !== 'string' || !channel) return
    manager?.disposeChannel(channel)
  })

  /** 刷新后认回仍在跑的通道：只读，不改动任何 host */
  ipcMain.handle('pi:list-channels', (): RunningChannel[] => manager?.listChannels() ?? [])

  ipcMain.handle('pi:pick-workspace', async (): Promise<string | null> => {
    const en = getSettings().locale === 'en'
    const result = await dialog.showOpenDialog({
      title: en ? 'Choose workspace' : '选择工作区',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const path = result.filePaths[0]
    rememberWorkspace(path)
    return path
  })

  ipcMain.handle('pi:get-settings', (): DesktopSettings => getSettings())
  ipcMain.handle('pi:market-catalog', async (_event, force?: unknown) => marketCatalog(force === true))

  ipcMain.handle('pi:update-settings', (_event, patch: Partial<DesktopSettings>): DesktopSettings => {
    const next = updateSettings(patch)
    // 应用菜单由主进程绘制，语言切换后要重建一次，否则菜单栏仍是旧语言
    if (patch.locale) buildMenu()
    return next
  })

  /** 只挑目录，不写 recentWorkspaces：技能安装、字体目录这类场景用 */
  ipcMain.handle('pi:pick-directory', async (): Promise<string | null> => {
    const en = getSettings().locale === 'en'
    const result = await dialog.showOpenDialog({
      title: en ? 'Choose folder' : '选择目录',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle('pi:list-fonts', (): Promise<string[]> => listSystemFonts())

  ipcMain.handle('pi:close-workspace', async (_event, workspace: string) => {
    if (typeof workspace !== 'string' || !workspace) return
    manager?.disposeWorkspace(workspace)
    const settings = getSettings()
    updateSettings({
      recentWorkspaces: settings.recentWorkspaces.filter((item) => item !== workspace),
      ...(settings.workspace === workspace ? { workspace: null, lastSessionFile: null } : {})
    })
  })

  ipcMain.handle('pi:open-path', async (_event, path: string) => {
    if (typeof path !== 'string' || !path.trim()) return text('路径为空', 'Path is empty')
    // 会话里的路径可能是 `~/x`，先展开再判断存在性
    const target = expandPath(path)
    if (!existsSync(target)) {
      return text(`找不到文件：${target}`, `File not found: ${target}`)
    }
    // 设置了默认编辑器就交给它；没配或那个 app 已经不在，退回系统默认程序
    const handled = await openWithApp(target, getSettings().fileOpener)
    if (handled.handled) return handled.error
    const error = await shell.openPath(target)
    return error || null
  })

  /** 可选的编辑器列表（只含本机已安装的） */
  ipcMain.handle('pi:list-openers', () => listAvailableOpeners())

  ipcMain.handle('pi:show-in-folder', (_event, path: string) => {
    if (typeof path !== 'string' || !path) return text('路径为空', 'Path is empty')
    const target = expandPath(path)
    if (!existsSync(target)) return text(`找不到文件：${target}`, `File not found: ${target}`)
    shell.showItemInFolder(target)
    return null
  })

  ipcMain.handle('pi:pick-ref-files', async (): Promise<RefFileData[]> => {
    const en = getSettings().locale === 'en'
    const result = await dialog.showOpenDialog({
      title: en ? 'Reference local files or images' : '引用本机文件或图片',
      properties: ['openFile', 'multiSelections']
    })
    if (result.canceled) return []
    return result.filePaths.map(readRefFile)
  })

  ipcMain.handle('pi:read-ref-files', (_event, paths: unknown): RefFileData[] => {
    if (!Array.isArray(paths)) return []
    return paths
      .filter((path): path is string => typeof path === 'string' && path.length > 0)
      .slice(0, 12)
      .map(readRefFile)
  })

  /**
   * 剪贴板里的全部图片。
   * macOS 一次拷贝多张图时剪贴板里是多条 item，只取第一条会让「粘贴多张截图」只进一张，
   * 所以整批读出来交给渲染层编号。
   */
  ipcMain.handle('pi:read-clipboard-images', async (): Promise<RefFileData[]> => {
    try {
      const items = await clipboard.read()
      const files: RefFileData[] = []
      for (const item of items) {
        const type = item.types.find((candidate) => candidate.startsWith('image/'))
        if (!type) continue
        const blob = (await item.getType(type)) as Blob
        if (!blob || blob.size === 0) continue
        if (blob.size > MAX_REF_IMAGE_BYTES) {
          files.push({
            path: '',
            name: `${text('剪贴板图片', 'Clipboard image')}.${type.split('/')[1] ?? 'png'}`,
            size: blob.size,
            kind: 'image',
            mimeType: type,
            error: text('图片超过 8 MB，请先压缩', 'Image is over 8 MB; compress it first')
          })
          continue
        }
        const buffer = Buffer.from(await blob.arrayBuffer())
        files.push({
          path: '',
          name: `${text('剪贴板图片', 'Clipboard image')}.${type.split('/')[1] ?? 'png'}`,
          size: buffer.length,
          kind: 'image',
          mimeType: type,
          dataUrl: `data:${type};base64,${buffer.toString('base64')}`
        })
      }
      return files
    } catch (error) {
      log(`[clipboard] read failed ${String(error)}`)
      return []
    }
  })

  ipcMain.handle('pi:open-external', async (_event, url: string) => {
    if (/^https?:\/\//i.test(url)) await shell.openExternal(url)
  })

  ipcMain.handle('pi:browser-open', async (_event, url?: unknown) => {
    const view = ensureBrowserView()
    if (!view) return
    requestBrowserPanel()
    if (typeof url === 'string' && url.trim()) {
      await navigateBrowser(url)
      return
    }
    sendBrowserState()
  })

  ipcMain.handle('pi:browser-navigate', async (_event, url: unknown) => {
    if (typeof url !== 'string') return
    requestBrowserPanel()
    await navigateBrowser(url)
  })

  ipcMain.handle('pi:browser-action', async (_event, action: unknown) => {
    const contents = browserView?.webContents
    if (!contents || contents.isDestroyed()) return
    const value = action as BrowserAction
    if (value === 'back' && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack()
    else if (value === 'forward' && contents.navigationHistory.canGoForward()) {
      contents.navigationHistory.goForward()
    } else if (value === 'reload') contents.reload()
    else if (value === 'stop') contents.stop()
    sendBrowserState()
  })

  ipcMain.on('pi:browser-layout', (_event, layout: unknown) => {
    if (!layout || typeof layout !== 'object') return
    const input = layout as Partial<BrowserLayout>
    if (typeof input.visible !== 'boolean') return
    if (input.visible && input.bounds && typeof input.bounds === 'object') {
      const bounds = input.bounds as Partial<BrowserBounds>
      if (
        typeof bounds.x === 'number' &&
        typeof bounds.y === 'number' &&
        typeof bounds.width === 'number' &&
        typeof bounds.height === 'number' &&
        Number.isFinite(bounds.x) &&
        Number.isFinite(bounds.y) &&
        Number.isFinite(bounds.width) &&
        Number.isFinite(bounds.height)
      ) {
        applyBrowserLayout({ visible: true, bounds: bounds as BrowserBounds })
        return
      }
    }
    applyBrowserLayout({ visible: false })
  })

  ipcMain.handle('pi:browser-state', (): BrowserState => currentBrowserState())

  const terminals = new Map<
    string,
    { term: pty.IPty; workspace: string; lastDataAt: number; lastDataBytes: number }
  >()
  const terminalBuffers = new Map<string, Buffer>()
  const terminalTimers = new Map<string, NodeJS.Timeout>()
  const flushTerminalData = (id: string, force = false): void => {
    const entry = terminals.get(id)
    if (!entry || !mainWindow || mainWindow.isDestroyed()) return
    const now = Date.now()
    if (!force && now - entry.lastDataAt < 16) return
    const buffer = terminalBuffers.get(id) ?? Buffer.alloc(0)
    const data = buffer.slice(entry.lastDataBytes).toString('utf8')
    entry.lastDataAt = now
    if (data) {
      entry.lastDataBytes = buffer.length
      mainWindow.webContents.send('pi:terminal-data', { id, data })
    }
    const timer = terminalTimers.get(id)
    if (timer) {
      clearTimeout(timer)
      terminalTimers.delete(id)
    }
  }

  ipcMain.handle(
    'pi:terminal-start',
    async (
      _event,
      input: { workspace?: unknown; cols?: unknown; rows?: unknown }
    ): Promise<string> => {
      const workspace = input?.workspace
      if (typeof workspace !== 'string' || !isExistingWorkspace(workspace)) {
        throw new Error(text('工作区不存在', 'Workspace not found'))
      }
      const id = `term-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const shellPath = process.env.SHELL || (process.platform === 'win32' ? 'cmd.exe' : '/bin/sh')
      const isLoginShell = process.platform !== 'win32' && /sh$/.test(shellPath)
      const term = pty.spawn(shellPath, isLoginShell ? ['-l'] : [], {
        name: 'xterm-256color',
        cwd: workspace,
        cols: clampTerminalSize(input?.cols, 80, 20, 300),
        rows: clampTerminalSize(input?.rows, 24, 5, 120),
        env: { ...process.env, TERM: 'xterm-256color' } as Record<string, string>
      })
      terminals.set(id, { term, workspace, lastDataAt: 0, lastDataBytes: 0 })
      terminalBuffers.set(id, Buffer.alloc(0))
      term.onData((data) => {
        const buffer = Buffer.concat([terminalBuffers.get(id) ?? Buffer.alloc(0), Buffer.from(data, 'utf8')])
        if (buffer.length > 2_000_000) {
          terminalBuffers.set(id, buffer.slice(buffer.length - 500_000))
          for (const entry of terminals.values()) entry.lastDataBytes = Math.min(entry.lastDataBytes, buffer.length)
        } else {
          terminalBuffers.set(id, buffer)
        }
        if (!terminalTimers.has(id)) {
          terminalTimers.set(
            id,
            setTimeout(() => flushTerminalData(id, true), 16)
          )
        }
      })
      term.onExit(({ exitCode }) => {
        terminals.delete(id)
        terminalBuffers.delete(id)
        const timer = terminalTimers.get(id)
        if (timer) clearTimeout(timer)
        terminalTimers.delete(id)
        mainWindow?.webContents.send('pi:terminal-exit', { id, code: exitCode })
      })
      return id
    }
  )

  ipcMain.on('pi:terminal-write', (_event, input: { id?: unknown; data?: unknown }) => {
    if (typeof input?.id !== 'string' || typeof input.data !== 'string') return
    terminals.get(input.id)?.term.write(input.data)
  })

  ipcMain.on('pi:terminal-resize', (_event, input: { id?: unknown; cols?: unknown; rows?: unknown }) => {
    if (typeof input?.id !== 'string') return
    terminals.get(input.id)?.term.resize(
      clampTerminalSize(input.cols, 80, 20, 300),
      clampTerminalSize(input.rows, 24, 5, 120)
    )
  })

  ipcMain.on('pi:terminal-stop', (_event, id: unknown) => {
    if (typeof id !== 'string') return
    const entry = terminals.get(id)
    if (!entry) return
    entry.term.kill()
    terminals.delete(id)
    terminalBuffers.delete(id)
    const timer = terminalTimers.get(id)
    if (timer) clearTimeout(timer)
    terminalTimers.delete(id)
  })

  ipcMain.handle('pi:git-info', async (_event, path: string) => {
    if (typeof path !== 'string' || !path) return { repo: false, branch: null, branches: [] }
    return readGitInfo(path)
  })

  ipcMain.handle('pi:create-worktree', async (_event, input: unknown) => {
    if (!input || typeof input !== 'object') {
      return { path: null, error: text('参数无效', 'Invalid parameters') }
    }
    const { repo, branch, existing, target } = input as {
      repo?: unknown
      branch?: unknown
      existing?: unknown
      target?: unknown
    }
    if (typeof repo !== 'string' || typeof branch !== 'string') {
      return { path: null, error: text('参数无效', 'Invalid parameters') }
    }
    const result = await createWorktree({
      repo,
      branch,
      existing: existing === true,
      ...(typeof target === 'string' && target ? { target } : {})
    })
    if (result.path) rememberWorkspace(result.path)
    return result
  })

  ipcMain.handle('pi:git-checkout', async (_event, input: unknown) => {
    if (!input || typeof input !== 'object') {
      return { ok: false, error: text('参数无效', 'Invalid parameters') }
    }
    const { repo, branch } = input as { repo?: unknown; branch?: unknown }
    if (typeof repo !== 'string' || typeof branch !== 'string') {
      return { ok: false, error: text('参数无效', 'Invalid parameters') }
    }
    return checkoutBranch({ repo, branch })
  })

  ipcMain.handle('pi:git-review', async (_event, path: unknown) => {
    if (typeof path !== 'string' || !path) {
      return { repo: false, root: null, branch: null, files: [], changedFiles: 0 }
    }
    return readReview(path)
  })

  ipcMain.handle('pi:git-review-file', async (_event, input: unknown) => {
    if (!input || typeof input !== 'object') return { path: '', patch: '', stagedPatch: '', additions: 0, deletions: 0, binary: false }
    const { repo, path, staged, unstaged } = input as {
      repo?: unknown
      path?: unknown
      staged?: unknown
      unstaged?: unknown
    }
    if (typeof repo !== 'string' || typeof path !== 'string') {
      return { path: '', patch: '', stagedPatch: '', additions: 0, deletions: 0, binary: false }
    }
    return readReviewFile({
      repo,
      path,
      staged: staged === true,
      unstaged: unstaged === true
    })
  })

  ipcMain.handle('pi:git-stage', async (_event, input: unknown) => {
    if (!input || typeof input !== 'object') {
      return { ok: false, error: text('参数无效', 'Invalid parameters') }
    }
    const { repo, path, staged } = input as {
      repo?: unknown
      path?: unknown
      staged?: unknown
    }
    if (typeof repo !== 'string' || typeof path !== 'string') {
      return { ok: false, error: text('参数无效', 'Invalid parameters') }
    }
    return stageReviewFile({ repo, path, staged: staged === true })
  })

  // 渲染层启动时会问一次草稿目录路径，这里只返回路径：
  // 用户删掉该目录后，不该因为刷新界面又被悄悄建回来
  ipcMain.handle('pi:scratch-workspace', () => scratchWorkspacePath())

  ipcMain.handle(
    'pi:list-subagent-runs',
    (
      _event,
      input: { workspace?: unknown; sessionFile?: unknown; sessionId?: unknown }
    ) => {
      if (!input || typeof input !== 'object') return []
      const sessionFile = typeof input.sessionFile === 'string' ? input.sessionFile : null
      const sessionId = typeof input.sessionId === 'string' ? input.sessionId : null
      if (!sessionFile || !sessionId) return []
      return listSubagentRuns({ sessionFile, sessionId })
    }
  )

  ipcMain.handle(
    'pi:read-subagent-run',
    (
      _event,
      input: {
        workspace?: unknown
        sessionFile?: unknown
        sessionId?: unknown
        runId?: unknown
        agent?: unknown
      }
    ) => {
      if (!input || typeof input !== 'object') return null
      const sessionFile = typeof input.sessionFile === 'string' ? input.sessionFile : null
      const sessionId = typeof input.sessionId === 'string' ? input.sessionId : null
      const runId = typeof input.runId === 'string' ? input.runId : ''
      const agent = typeof input.agent === 'string' ? input.agent : ''
      if (!sessionFile || !sessionId || !runId || !agent) return null
      return readSubagentRun({ sessionFile, sessionId, runId, agent })
    }
  )

  ipcMain.handle(
    'pi:control-subagent-run',
    (
      _event,
      input: {
        workspace?: unknown
        sessionFile?: unknown
        sessionId?: unknown
        runId?: unknown
        action?: unknown
        message?: unknown
      }
    ) => {
      if (!input || typeof input !== 'object') {
        return { ok: false, error: text('参数无效', 'Invalid parameters') }
      }
      const sessionFile = typeof input.sessionFile === 'string' ? input.sessionFile : null
      const sessionId = typeof input.sessionId === 'string' ? input.sessionId : null
      const runId = typeof input.runId === 'string' ? input.runId : ''
      const action = input.action === 'stop' || input.action === 'steer' ? input.action : null
      const message = typeof input.message === 'string' ? input.message : undefined
      if (!sessionFile || !sessionId || !runId || !action) {
        return { ok: false, error: text('参数无效', 'Invalid parameters') }
      }
      return controlSubagentRun({ sessionFile, sessionId, runId, action, message })
    }
  )

  ipcMain.handle('pi:mobile-access-info', () => currentMobileAccessInfo())

  ipcMain.handle(
    'pi:mobile-access-configure',
    async (
      _event,
      input: { enabled?: unknown; port?: unknown; remoteEnabled?: unknown }
    ): Promise<MobileAccessInfo> => {
      if (!input || typeof input !== 'object' || typeof input.enabled !== 'boolean') {
        return currentMobileAccessInfo()
      }
      const port =
        typeof input.port === 'number' && Number.isInteger(input.port)
          ? Math.min(65535, Math.max(1024, input.port))
          : undefined
      return configureMobileAccess({
        enabled: input.enabled,
        ...(port ? { port } : {}),
        ...(typeof input.remoteEnabled === 'boolean' ? { remoteEnabled: input.remoteEnabled } : {})
      })
    }
  )

  ipcMain.handle('pi:mobile-access-rotate', (): MobileAccessInfo => {
    const server = ensureMobileAccessServer()
    server?.rotateCode()
    return currentMobileAccessInfo()
  })

  ipcMain.handle('pi:workbench', () => workbenchSnapshot(app.getPath('userData')))
  ipcMain.handle('pi:workbench-update', (_event, action: WorkbenchAction) => updateWorkbench(app.getPath('userData'), action))
  ipcMain.handle('pi:usage-report', (_event, days: number) => usageReport(days))
  ipcMain.handle('pi:scheduled-tasks', () => listScheduledTasks())
  ipcMain.handle('pi:scheduled-task-create', (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error(text('参数无效', 'Invalid parameters'))
    return createScheduledTask(input as Parameters<typeof createScheduledTask>[0])
  })
  ipcMain.handle('pi:scheduled-task-update', (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error(text('参数无效', 'Invalid parameters'))
    return updateScheduledTask(input as Parameters<typeof updateScheduledTask>[0])
  })
  ipcMain.handle('pi:scheduled-task-delete', (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) throw new Error(text('参数无效', 'Invalid parameters'))
    return deleteScheduledTask(id)
  })

  ipcMain.on('pi:notify', (_event, input: NotifyInput) => {
    showNotification(input)
  })

  // macOS Dock 角标：渲染进程按「未读 + 待审批」的会话数同步，传 0 清除
  ipcMain.on('pi:set-badge-count', (_event, count: unknown) => {
    const value = typeof count === 'number' && Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
    try {
      app.setBadgeCount(value)
    } catch (error) {
      log(`[badge] 设置失败: ${String(error)}`)
    }
  })

  ipcMain.handle('pi:check-updates', () => checkForUpdates())
  ipcMain.handle('pi:download-update', () => downloadUpdate())
  ipcMain.handle('pi:update-state', () => getUpdateState())
  ipcMain.on('pi:install-update', () => quitAndInstall())

  ipcMain.handle('pi:app-info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    node: process.versions.node,
    pi: bundledPiVersion()
  }))

  ipcMain.handle('pi:export-diagnostics', async () => {
    const dir = join(app.getPath('userData'), 'logs')
    mkdirSync(dir, { recursive: true })
    const path = join(dir, `pi-desktop-diagnostics-${Date.now()}.txt`)
    const lines: string[] = [
      `generatedAt: ${new Date().toISOString()}`,
      `version: ${app.getVersion()}`,
      `electron: ${process.versions.electron}`,
      `node: ${process.versions.node}`,
      `platform: ${process.platform} ${process.arch}`,
      `userData: ${app.getPath('userData')}`,
      `workspaces: ${getSettings().recentWorkspaces.length}`,
      `runningConversations: ${activeRuns.size}`
    ]
    const agentLog = join(dir, 'agent-host.log')
    if (existsSync(agentLog)) {
      try {
        const tail = readFileSync(agentLog, 'utf8').split('\n').slice(-200).join('\n')
        lines.push('', '--- agent-host.log (last 200 lines) ---', tail)
      } catch (error) {
        lines.push('', `agent-host.log read failed: ${String(error)}`)
      }
    }
    try {
      writeFileSync(path, lines.join('\n'), 'utf8')
      return { path }
    } catch (error) {
      return { path: null, error: String(error) }
    }
  })
}

/**
 * 系统通知：是否打扰由渲染进程判断（它知道用户当前停在哪个会话），
 * 这里不再按「窗口是否在前台」拦截，否则看着别的会话时收不到提醒。
 * 点击通知要能回到对应会话，所以把目标信息随通知带回去。
 */
function showNotification(input: NotifyInput): void {
  if (!Notification.isSupported()) {
    log('[notify] 系统不支持通知')
    return
  }
  const notification = new Notification({
    title: input.title,
    body: input.body,
    silent: false
  })
  notification.on('show', () => log(`[notify] 已弹出: ${input.title}`))
  notification.on('failed', (_event, error) => log(`[notify] 失败: ${error}`))
  notification.on('click', () => {
    const target: NotifyTarget = {
      kind: input.kind,
      workspace: input.workspace,
      sessionFile: input.sessionFile
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
      mainWindow.webContents.send('pi:notify-click', target)
    }
    if (process.platform === 'darwin') app.dock?.show()
  })
  notification.show()
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (hasSingleInstanceLock) {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    // macOS 的 Dock 图标只能运行时用 setIcon 换，dev 下补上项目自带的图标
    const icon = devIconPath()
    if (icon && process.platform === 'darwin') app.dock?.setIcon(icon)
    buildMenu()
    registerIpc()
    createWindow()

    // 更新状态推给渲染进程；窗口还没就绪时先存着，等它加载完再补一次
    initUpdater((state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('pi:update-state', state)
      }
    })

    // 打包版启动后自动检查更新，结果由左下角提醒展示；开发态不检查
    const noUpdateCheck =
      process.env.PI_HARNESS_NO_UPDATE_CHECK ?? process.env.PI_DESKTOP_NO_UPDATE_CHECK
    if (app.isPackaged && noUpdateCheck !== '1') {
      setTimeout(() => {
        void checkForUpdates()
      }, 3000)
    }

    setRunningConversationsProvider(() => activeRuns.size)
    manager = new WorkspaceManager({
      hostPath: app.isPackaged
        ? join(process.resourcesPath, 'app.asar.unpacked', 'src', 'agent-host', 'index.mjs')
        : join(app.getAppPath(), 'src', 'agent-host', 'index.mjs'),
      settingsPath: () => join(app.getPath('userData'), 'settings.json'),
      onEvent: (workspace, event, channel) => {
        // 运行中的对话按通道计数：同一项目里两个会话同时跑就是 2
        if (event.type === 'run-start') activeRuns.add(channel)
        else if (event.type === 'run-end') activeRuns.delete(channel)
        broadcast(workspace, event, channel)
      },
      onLog: log,
      onExit: (workspace, { code, restarted }, channel) => {
        activeRuns.delete(channel)
        log(`[workspace] host exited ws=${workspace} channel=${channel} code=${code} restarted=${restarted}`)
        if (restarted) {
          broadcast(
            workspace,
            {
              type: 'notice',
              level: 'warn',
              text: text('agent 进程已退出，正在自动重连…', 'Agent process exited; reconnecting…')
            },
            channel
          )
        }
      }
    })
    const hostPath = app.isPackaged
      ? join(process.resourcesPath, 'app.asar.unpacked', 'src', 'agent-host', 'index.mjs')
      : join(app.getAppPath(), 'src', 'agent-host', 'index.mjs')
    initScheduledTasks(scheduledTasksPath(app.getPath('userData')), {
      hostPath,
      settingsPath: () => join(app.getPath('userData'), 'settings.json'),
      onLog: log
    })
    startScheduledTasks()
    stopSubagentWatcher = startSubagentWatcher(({ cwd, runId, state }) => {
      const workspace = workspaceForSubagentCwd(cwd)
      if (!workspace) return
      broadcast(workspace, { type: 'subagents-changed', runId, state })
    })
    if (getSettings().mobileAccessEnabled) {
      void configureMobileAccess({
        enabled: true,
        remoteEnabled: getSettings().mobileRemoteAccessEnabled === true
      })
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
} else {
  app.quit()
}

app.on('window-all-closed', () => {
  manager?.disposeAll()
  if (process.platform !== 'darwin') app.quit()
})

let shuttingDown = false
app.on('before-quit', () => {
  stopScheduledTasks()
  stopSubagentWatcher?.()
  stopSubagentWatcher = null
  void cloudflareTunnel?.stop()
  void mobileAccess?.stop()
  manager?.disposeAll()
})
