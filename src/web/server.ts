import { execFile } from 'node:child_process'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib'
import { WebSocket, WebSocketServer } from 'ws'
import type {
  CommandEnvelope,
  DesktopSettings,
  HostEvent,
  MobileAccessInfo,
  RefFileData
} from '../shared/protocol'
import {
  checkoutBranch,
  createWorktree,
  readGitInfo,
  readReview,
  readReviewFile,
  stageReviewFile
} from '../main/git'
import { initMarket, marketCatalog } from '../main/market'
import { listAvailableOpeners, openWithApp } from '../main/openers'
import { expandPath } from '../main/path-expand'
import { scratchWorkspacePath } from '../main/scratch'
import { acceptsCommands, resolveChannel, type RoutingContext } from '../main/command-routing'
import { listDirectories } from '../main/directory-browse'
import { getSettings, initSettings, rememberWorkspace, updateSettings } from '../main/settings'
import { isExistingWorkspace, WorkspaceManager } from '../main/workspace-manager'
import {
  controlSubagentRun,
  listSubagentRuns,
  readSubagentRun,
  startSubagentWatcher
} from '../main/subagents'
import {
  createScheduledTask,
  deleteScheduledTask,
  initScheduledTasks,
  listScheduledTasks,
  scheduledTasksPath,
  startScheduledTasks,
  stopScheduledTasks,
  updateScheduledTask
} from '../main/scheduled-tasks'
import { httpUrl, ownAddresses } from './addresses'
import { isOwnAddressRequest, isTrustedLocalRequest } from './local-access'
import { insideAnyRoot } from './path-boundary'
import { updateWorkbench, usageReport, workbenchSnapshot } from '../main/workbench-data'
import type { WorkbenchAction } from '../shared/protocol'

const execFileAsync = promisify(execFile)
const MAX_BODY_BYTES = 32 * 1024 * 1024
const SESSION_COOKIE = 'pi_harness_web'
const SESSION_MAX_AGE = 60 * 60 * 24 * 30
const DEFAULT_PORT = 30141

const MIME_TYPES: Record<string, string> = {
  '.bmp': 'image/bmp',
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
}

/**
 * 这些扩展名都是文本，压缩收益大。图片、字体本身已经压过，
 * 再压一遍只会浪费 CPU，所以不放进这个集合。
 */
const COMPRESSIBLE_EXTENSIONS = new Set([
  '.css',
  '.html',
  '.htm',
  '.js',
  '.json',
  '.map',
  '.svg',
  '.webmanifest'
])

/** 太小的响应压缩后反而更大，直接发原文 */
const COMPRESS_MIN_BYTES = 1024

type ContentEncoding = 'br' | 'gzip'

/**
 * 压缩结果按「文件 + 修改时间 + 算法」缓存。入口脚本 1.3 MB，
 * 每次请求现压要几十毫秒；构建产物带哈希且不可变，缓存命中率接近 100%。
 */
const compressionCache = new Map<string, { body: Buffer; encoding: ContentEncoding }>()
const COMPRESSION_CACHE_LIMIT = 32

/** 按 Accept-Encoding 的 q 值挑一个算法，未声明支持时返回 null */
function pickContentEncoding(header: string | undefined): ContentEncoding | null {
  if (!header) return null
  const weights = new Map<string, number>()
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.trim().split(';')
    const name = rawName.trim().toLowerCase()
    if (!name) continue
    let weight = 1
    for (const param of params) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param)
      if (match) weight = Number(match[1])
    }
    weights.set(name, Number.isFinite(weight) ? weight : 0)
  }
  // * 表示「其它未列出的编码」，br 与 gzip 已被显式列出时以显式值为准
  const wildcard = weights.get('*') ?? 0
  const weightOf = (name: ContentEncoding): number => {
    const explicit = weights.get(name)
    if (explicit !== undefined) return explicit
    return wildcard
  }
  const brotli = weightOf('br')
  const gzip = weightOf('gzip')
  if (brotli > 0 && brotli >= gzip) return 'br'
  if (gzip > 0) return 'gzip'
  return null
}

function compressForEncoding(body: Buffer, encoding: ContentEncoding): Buffer {
  if (encoding === 'br') {
    return brotliCompressSync(body, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: body.length
      }
    })
  }
  return gzipSync(body, { level: 6 })
}

/** HTML 预览走带令牌的独立路径，便于相对资源按文件所在目录解析 */
const PREVIEW_PATH_PREFIX = '/preview/'
const PREVIEW_TOKEN_TTL = 12 * 60 * 60 * 1000
const WEB_ICON_LINK = '<link rel="icon" type="image/svg+xml" href="/icon.svg">'
const PREVIEW_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' http: https: data: blob:; style-src 'unsafe-inline' http: https:; img-src * data: blob:; font-src * data:; media-src * data: blob:; connect-src http: https: ws: wss: data: blob:; frame-src http: https:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'"

interface WebServerOptions {
  appRoot?: string
  rendererRoot?: string
  dataDir?: string
  host?: string
  port?: number
  token?: string
  /** 未配置令牌时自动生成一个随机令牌，供非本机监听使用 */
  generateToken?: boolean
  allowedOrigins?: string[]
}

export interface RunningWebServer {
  server: Server
  host: string
  port: number
  url: string
  token: string | null
  /** 是否为本次启动自动生成的令牌 */
  generatedToken: boolean
  close: () => Promise<void>
}

function platformDataDir(): string {
  const current = 'pi-desktop'
  const legacy = 'pi-harness'
  if (process.platform === 'darwin') {
    const root = join(homedir(), 'Library', 'Application Support')
    const currentDir = join(root, current)
    const legacyDir = join(root, legacy)
    return existsSync(currentDir) || !existsSync(legacyDir) ? currentDir : legacyDir
  }
  const root = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config')
  const currentDir = join(root, current)
  const legacyDir = join(root, legacy)
  return existsSync(currentDir) || !existsSync(legacyDir) ? currentDir : legacyDir
}

function isLoopback(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1'
}

function readBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson<T>(req: IncomingMessage): Promise<T> {
  const body = await readBody(req)
  if (body.length === 0) return {} as T
  return JSON.parse(body.toString('utf8')) as T
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  })
  res.end(body)
}

function cookieValue(req: IncomingMessage, name: string): string | null {
  const raw = req.headers.cookie
  if (!raw) return null
  for (const part of raw.split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return decodeURIComponent(rest.join('='))
  }
  return null
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function normalizeBrowserPath(path: string): string | null {
  const trimmed = path.trim()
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

function loginPage(error?: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${WEB_ICON_LINK}
  <title>pi-web</title>
  <style>
    :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #f5f5f5; color: #1a1a1a; }
    main { width: min(100%, 400px); padding: 28px; border: 1px solid #e0e0e0; border-radius: 20px; background: #fff; }
    h1 { margin: 0 0 8px; font-size: 20px; letter-spacing: -0.02em; }
    p { margin: 0 0 22px; color: #5e6673; line-height: 1.55; }
    label { display: block; margin-bottom: 8px; color: #515c6b; font-size: 13px; }
    input { width: 100%; height: 44px; padding: 0 12px; border: 1px solid #d9d9d9; border-radius: 11px; background: #fff; color: inherit; font: inherit; }
    button { width: 100%; height: 44px; margin-top: 12px; border: 0; border-radius: 11px; background: #1a1a1a; color: #fff; font: inherit; font-weight: 650; }
    .error { margin: 12px 0 0; color: #b71c1c; font-size: 13px; }
    @media (prefers-color-scheme: dark) {
      body { background: #1a1a1a; color: #e8e8e8; }
      main { border-color: #454545; background: #242424; }
      p, label { color: #b7b7b7; }
      input { border-color: #454545; background: #1a1a1a; }
      button { background: #a4c2f4; color: #182234; }
      .error { color: #ff8a8a; }
    }
  </style>
</head>
<body>
  <main>
    <h1>Pi Desktop</h1>
    <p>输入启动服务时设置的访问令牌。</p>
    <form method="post" action="/login">
      <label for="token">访问令牌</label>
      <input id="token" name="token" type="password" autocomplete="current-password" autofocus required>
      ${error ? `<p class="error">${error}</p>` : ''}
      <button type="submit">进入工作区</button>
    </form>
  </main>
</body>
</html>`
}

function looksBinary(buffer: Buffer): boolean {
  for (const byte of buffer.subarray(0, Math.min(buffer.length, 4096))) {
    if (byte === 0) return true
  }
  return false
}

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

const PREVIEW_MIME_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.css': 'text/css; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.gif': 'image/gif',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.oga': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.ogv': 'video/ogg',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xhtml': 'application/xhtml+xml; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8'
}

function previewMimeOf(extension: string): string {
  return PREVIEW_MIME_TYPES[extension] ?? 'application/octet-stream'
}

function readRefFile(path: string): RefFileData {
  const name = basename(path)
  const base = { path, name, size: 0 }
  if (!existsSync(path)) return { ...base, kind: 'binary', error: '文件不存在' }
  let size = 0
  try {
    const info = statSync(path)
    if (info.isDirectory()) return { ...base, kind: 'binary', error: '不支持引用文件夹' }
    size = info.size
  } catch (error) {
    return { ...base, kind: 'binary', error: String(error) }
  }

  const mimeType = mimeOfExtension(path)
  if (mimeType) {
    if (size > 8 * 1024 * 1024) {
      return { ...base, size, kind: 'image', mimeType, error: '图片超过 8 MB，请先压缩' }
    }
    try {
      const buffer = readFileSync(path)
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

  if (size > 256 * 1024) {
    return { ...base, size, kind: 'text', error: '文件超过 256 KB，请改用 @ 引用让 pi 自己读' }
  }
  try {
    const buffer = readFileSync(path)
    if (looksBinary(buffer)) {
      return { ...base, size, kind: 'binary', error: '二进制文件，无法内联' }
    }
    return { ...base, size, kind: 'text', content: buffer.toString('utf8') }
  } catch (error) {
    return { ...base, size, kind: 'text', error: String(error) }
  }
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

export async function startWebServer(options: WebServerOptions = {}): Promise<RunningWebServer> {
  const appRoot = resolve(options.appRoot ?? process.env.PI_HARNESS_APP_ROOT ?? process.cwd())
  const dataDir = resolve(
    options.dataDir ??
      process.env.PI_HARNESS_WEB_DATA ??
      process.env.PI_HARNESS_DATA_DIR ??
      platformDataDir()
  )
  const rendererRoot = resolve(
    options.rendererRoot ?? join(appRoot, 'out', 'web')
  )
  const host = options.host ?? process.env.PI_HARNESS_WEB_HOST ?? '127.0.0.1'
  const port = Number(options.port ?? process.env.PI_HARNESS_WEB_PORT ?? DEFAULT_PORT)
  const configuredToken =
    options.token ??
    process.env.PI_HARNESS_WEB_TOKEN ??
    process.env.PI_HARNESS_WEB_PASSWORD ??
    ''
  // 公网隧道会把服务暴露给任何拿到地址的人，因此开启时必须有令牌
  const generatedToken = !configuredToken && options.generateToken === true
  const token = configuredToken || (generatedToken ? randomBytes(24).toString('base64url') : '')
  const allowRemoteWithoutToken = process.env.PI_HARNESS_WEB_ALLOW_REMOTE === '1'
  const allowedOrigins = new Set(
    (options.allowedOrigins ?? (process.env.PI_HARNESS_WEB_ALLOWED_ORIGINS ?? '').split(','))
      .map((item) => item.trim())
      .filter(Boolean)
  )

  if (!isLoopback(host) && !token && !allowRemoteWithoutToken) {
    throw new Error(
      `Listening on ${host} exposes a high-privilege agent. Set PI_HARNESS_WEB_TOKEN, or set PI_HARNESS_WEB_ALLOW_REMOTE=1 only when you accept the risk.`
    )
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port: ${String(port)}`)
  }

  mkdirSync(dataDir, { recursive: true })
  initSettings(dataDir)
  initMarket({ cacheDir: dataDir })

  const logFile = join(dataDir, 'logs', 'web.log')
  const log = (line: string): void => {
    const message = `${new Date().toISOString()} ${line}`
    console.log(line)
    try {
      mkdirSync(dirname(logFile), { recursive: true })
      appendFileSync(logFile, `${message}\n`)
    } catch {
      // 日志失败不影响主流程
    }
  }

  const eventClients = new Set<WebSocket>()
  let closing = false

  /** 命令落点规则与桌面端、手机访问服务共用，避免只有某一端能新建会话 */
  const routingContext: RoutingContext = {
    scratchPath: scratchWorkspacePath(),
    exists: (path) => isExistingWorkspace(path)
  }

  const manager = new WorkspaceManager({
    hostPath: join(appRoot, 'src', 'agent-host', 'index.mjs'),
    settingsPath: () => join(dataDir, 'settings.json'),
    onEvent: (workspace, event, channel) => broadcast(workspace, event, channel),
    onLog: log,
    onExit: (workspace, info, channel) => {
      log(
        `[workspace] ${workspace} host exited channel=${channel} (${info.code ?? 'signal'}, restarted=${info.restarted})`
      )
    }
  })

  initScheduledTasks(scheduledTasksPath(dataDir), {
    hostPath: join(appRoot, 'src', 'agent-host', 'index.mjs'),
    settingsPath: () => join(dataDir, 'settings.json'),
    onLog: log
  })
  startScheduledTasks()

  const broadcast = (workspace: string, event: HostEvent, channel?: string): void => {
    const payload = JSON.stringify({
      kind: 'host',
      workspace,
      ...(channel && channel !== workspace ? { channel } : {}),
      event
    })
    for (const client of eventClients) {
      if (client.readyState === WebSocket.OPEN) client.send(payload)
    }
  }

  const normalizedFsPath = (path: string): string => {
    try {
      return realpathSync(path)
    } catch {
      return resolve(path)
    }
  }

  /** status.json 里的 cwd 只用于路由通知，最终仍按工作区维度广播。 */
  const workspaceForSubagentCwd = (cwd: string): string | null => {
    const settings = getSettings()
    const candidates = [
      settings.workspace,
      settings.defaultWorkspace,
      ...settings.recentWorkspaces,
      ...manager.runningWorkspaces()
    ].filter((item): item is string => typeof item === 'string' && isExistingWorkspace(item))
    const target = normalizedFsPath(cwd)
    for (const workspace of [...new Set(candidates)]) {
      const root = normalizedFsPath(workspace)
      if (target === root || target.startsWith(`${root}${sep}`)) return workspace
    }
    return null
  }

  let stopSubagentWatcher: (() => void) | null = null

  const authorized = (req: IncomingMessage): boolean => {
    if (!token) return true
    // 本机访问不再要求令牌：能连进来的人本来就能直接读这台电脑上的文件。
    // Host 必须也是回环名，否则会退化成 DNS rebinding 的突破口。
    if (isTrustedLocalRequest(req)) return true
    const supplied = cookieValue(req, SESSION_COOKIE)
    if (supplied && safeEqual(supplied, token)) return true
    const header = req.headers.authorization
    if (header?.startsWith('Bearer ') && safeEqual(header.slice(7), token)) return true
    return false
  }

  const sameOrigin = (req: IncomingMessage): boolean => {
    const origin = req.headers.origin
    if (!origin) return true
    if (allowedOrigins.has(origin)) return true
    try {
      return new URL(origin).host === req.headers.host
    } catch {
      return false
    }
  }

  const insideAllowedRoot = (candidate: string): boolean => {
    const roots = [
      ...manager.runningWorkspaces(),
      ...getSettings().recentWorkspaces,
      getSettings().workspace,
      getSettings().defaultWorkspace,
      // 这里只做路径判断，不能建目录：否则删掉的草稿目录会被任意一次请求复活
      scratchWorkspacePath(),
      join(homedir(), '.pi'),
      dataDir
    ].filter((item): item is string => typeof item === 'string' && item !== 'scratch')
    return insideAnyRoot(candidate, roots)
  }

  /**
   * 本机请求不受根目录限制，远程请求仍然只能访问允许的根。
   *
   * 会话里的路径经常指向工作区之外（`~/.agents/skills`、同机另一个项目、`~/.pi` 配置），
   * 桌面端点这些链接时从来不问范围；Web 端如果一律按工作区拦截，同一个链接在桌面端
   * 能开、在浏览器里却是「路径不在允许范围内」。能连到本机端口的人本来就能直接读这台
   * 电脑上的文件，这层限制对他们是纯粹的误伤，所以只留给无法确认为本机的请求。
   *
   * 从浏览器打开 `http://<本机局域网 IP>:30141` 时对端不是回环地址，因此还要认下本机
   * 自己的网卡地址，否则「在自己电脑上用另一个地址打开」会退化成远程受限。
   */
  const readablePath = (candidate: string, req: IncomingMessage): boolean => {
    if (!candidate) return false
    if (isTrustedLocalRequest(req)) return true
    // 每次现算网卡地址：换了网络（插网线、切 Wi-Fi）之后不该还按旧地址表判断
    return isOwnAddressRequest(req, ownAddresses()) || insideAllowedRoot(candidate)
  }

  const previewSecret = randomBytes(32)

  /** 预览的是用户文件，不去改源文件，只在 HTTP 响应里补上 Web 图标。 */
  const injectWebIcon = (body: Buffer): Buffer => {
    const prefix = body.subarray(0, Math.min(body.length, 1024 * 1024)).toString('latin1')
    if (/<link\b[^>]*\brel\s*=\s*["']?[^"'>]*\bicon\b/i.test(prefix)) return body
    const head = /<head(?:\s[^>]*)?>/i.exec(prefix)
    if (!head || head.index === undefined) return body
    const offset = head.index + head[0].length
    return Buffer.concat([
      body.subarray(0, offset),
      Buffer.from(WEB_ICON_LINK, 'utf8'),
      body.subarray(offset)
    ])
  }

  /** 预览令牌绑定到 HTML 所在目录，签名后放进 URL，便于相对资源解析 */
  const signPreviewRoot = (root: string): string => {
    const payload = Buffer.from(
      JSON.stringify({ root, exp: Date.now() + PREVIEW_TOKEN_TTL }),
      'utf8'
    ).toString('base64url')
    const signature = createHmac('sha256', previewSecret)
      .update(payload)
      .digest('base64url')
      .slice(0, 32)
    return `${payload}.${signature}`
  }

  const readPreviewRoot = (value: string): string | null => {
    const [payload, signature] = value.split('.')
    if (!payload || !signature) return null
    const expected = createHmac('sha256', previewSecret)
      .update(payload)
      .digest('base64url')
      .slice(0, 32)
    if (!safeEqual(signature, expected)) return null
    try {
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        root?: unknown
        exp?: unknown
      }
      if (typeof parsed.root !== 'string' || typeof parsed.exp !== 'number') return null
      if (Date.now() > parsed.exp) return null
      return parsed.root
    } catch {
      return null
    }
  }

  const servePreview = (resource: string, req: IncomingMessage, res: ServerResponse): void => {
    const [token, ...rest] = resource.split('/').filter(Boolean)
    const root = token ? readPreviewRoot(decodeURIComponent(token)) : null
    // 令牌本身来自一次已鉴权的请求，这里按同一条「本机放行、远程收敛」的口径复核
    if (!root || !readablePath(root, req)) {
      sendJson(res, 403, { error: '预览链接已失效，请重新打开文件' })
      return
    }
    let relative = ''
    try {
      relative = rest.map((part) => decodeURIComponent(part)).join('/')
    } catch {
      sendJson(res, 400, { error: 'bad path' })
      return
    }
    // 相对资源以 HTML 所在目录为基准，`../` 允许，但必须仍在这条请求能读的范围内
    let candidate = resolve(root, relative || 'index.html')
    if (!readablePath(candidate, req)) {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }
    // 只放行可静态预览的资源，避免相对路径读到 .env 之类的敏感文件
    const relativeParts = relative.split('/').filter(Boolean)
    if (
      relativeParts.some((part) => part.startsWith('.')) ||
      !(extname(candidate).toLowerCase() in PREVIEW_MIME_TYPES)
    ) {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      candidate = join(candidate, 'index.html')
    }
    if (!existsSync(candidate) || statSync(candidate).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    const info = statSync(candidate)
    if (info.size > MAX_BODY_BYTES) {
      res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('file too large')
      return
    }
    let body: Buffer
    try {
      body = readFileSync(candidate)
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    const extension = extname(candidate).toLowerCase()
    if (extension === '.html' || extension === '.htm' || extension === '.xhtml') {
      body = injectWebIcon(body)
    }
    const headers: Record<string, string | number> = {
      'Content-Type': previewMimeOf(extension),
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    }
    if (extension === '.html' || extension === '.htm' || extension === '.xhtml') {
      headers['Content-Security-Policy'] = PREVIEW_CSP
    }
    res.writeHead(200, headers)
    res.end(req.method === 'HEAD' ? undefined : body)
  }

  const serveStatic = (resource: string, req: IncomingMessage, res: ServerResponse): void => {
    if (!existsSync(join(rendererRoot, 'index.html'))) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Web UI has not been built. Run npm run web:build first.')
      return
    }
    const relative = normalize(decodeURIComponent(resource)).replace(/^([/\\])+/, '')
    let target = resolve(rendererRoot, relative || 'index.html')
    if (!target.startsWith(rendererRoot + sep) && target !== rendererRoot) {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }
    if (!existsSync(target) || statSync(target).isDirectory()) {
      target = join(rendererRoot, 'index.html')
    }
    try {
      const body = readFileSync(target)
      const extension = extname(target).toLowerCase()
      const headers: Record<string, string | number> = {
        'Content-Type': MIME_TYPES[extension] ?? 'application/octet-stream',
        'Cache-Control': target.endsWith('index.html')
          ? 'no-cache'
          : 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer'
      }
      if (extension === '.html') {
        headers['Content-Security-Policy'] =
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; connect-src 'self' ws: wss:; font-src 'self' data:; frame-src https: http:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
      }
      // 文本资源按浏览器声明的编码压缩；图片和字体不压，避免白费 CPU
      let payload: Buffer = body
      const requested = req.headers['accept-encoding']
      const encoding = COMPRESSIBLE_EXTENSIONS.has(extension)
        ? pickContentEncoding(
            Array.isArray(requested) ? requested.join(',') : requested
          )
        : null
      if (encoding && body.length >= COMPRESS_MIN_BYTES) {
        const cacheKey = `${target}:${statSync(target).mtimeMs}:${encoding}`
        const cached = compressionCache.get(cacheKey)
        if (cached) {
          payload = cached.body
        } else {
          payload = compressForEncoding(body, encoding)
          if (compressionCache.size >= COMPRESSION_CACHE_LIMIT) compressionCache.clear()
          compressionCache.set(cacheKey, { body: payload, encoding })
        }
        headers['Content-Encoding'] = encoding
        // 压缩结果随请求头变化，必须声明 Vary，否则 CDN/代理会串味
        headers.Vary = 'Accept-Encoding'
      }
      headers['Content-Length'] = payload.length
      res.writeHead(200, headers)
      res.end(req.method === 'HEAD' ? undefined : payload)
    } catch {
      sendJson(res, 404, { error: 'not found' })
    }
  }

  const appInfo = (): { version: string; electron: string; node: string; pi: string | null } => {
    let version = '0.0.0'
    let pi: string | null = null
    try {
      const pkg = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8')) as {
        version?: string
      }
      version = pkg.version ?? version
    } catch {
      // 使用兜底版本
    }
    try {
      const pkg = JSON.parse(
        readFileSync(
          join(appRoot, 'node_modules', '@earendil-works', 'pi-coding-agent', 'package.json'),
          'utf8'
        )
      ) as { version?: string }
      pi = pkg.version ?? null
    } catch {
      // 没有依赖信息时返回 null
    }
    return { version, electron: 'web', node: process.version, pi }
  }

  const handleApi = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL
  ): Promise<void> => {
    const method = req.method ?? 'GET'
    const path = url.pathname

    if (path === '/api/health' && method === 'GET') {
      sendJson(res, 200, { ok: true, version: appInfo().version })
      return
    }

    if (path === '/api/command' && method === 'POST') {
      const envelope = await readJson<CommandEnvelope>(req)
      if (!envelope || typeof envelope.workspace !== 'string' || !envelope.command) {
        sendJson(res, 400, { error: 'invalid envelope' })
        return
      }
      // 草稿目录是内置虚拟工作区：用户删掉它之后仍然要能重新开会话，
      // 真正的创建发生在 agent host 建会话时。
      if (!acceptsCommands(envelope.workspace, routingContext)) {
        sendJson(res, 400, { error: 'workspace does not exist' })
        return
      }
      rememberWorkspace(envelope.workspace)
      const channel = resolveChannel(envelope.workspace, envelope.channel)
      manager.send(envelope.workspace, envelope.command, channel)
      sendJson(res, 200, { ok: true })
      return
    }

    if (path === '/api/settings') {
      if (method === 'GET') {
        sendJson(res, 200, getSettings())
        return
      }
      if (method === 'PATCH' || method === 'POST') {
        const patch = (await readJson<Partial<DesktopSettings>>(req)) ?? {}
        sendJson(res, 200, updateSettings(patch))
        return
      }
    }

    if (path === '/api/scratch' && method === 'GET') {
      // 只报告路径：客户端每次启动都会问一次，不能借此把用户删掉的目录建回来
      sendJson(res, 200, { path: scratchWorkspacePath() })
      return
    }

    if (path === '/api/workspace/validate' && method === 'POST') {
      const input = await readJson<{ path?: unknown }>(req)
      const candidate = typeof input.path === 'string' ? resolve(input.path.trim()) : ''
      // 草稿目录可以还不存在：目录由 agent host 真正开会话时创建
      if (!candidate || !acceptsCommands(candidate, routingContext)) {
        sendJson(res, 200, { ok: false })
        return
      }
      rememberWorkspace(candidate)
      sendJson(res, 200, { ok: true, path: candidate })
      return
    }

    if (path === '/api/path/validate' && method === 'POST') {
      const input = await readJson<{ path?: unknown }>(req)
      const candidate = typeof input.path === 'string' ? resolve(input.path.trim()) : ''
      sendJson(res, 200, {
        ok: Boolean(candidate && existsSync(candidate) && !statSync(candidate).isFile()),
        path: candidate
      })
      return
    }

    // Web 版没有系统目录选择框，这里给前端提供只列目录的浏览接口
    if (path === '/api/fs/list' && method === 'POST') {
      const input = await readJson<{ path?: unknown }>(req)
      sendJson(
        res,
        200,
        listDirectories({
          path: typeof input.path === 'string' ? input.path : '',
          workspace: getSettings().workspace,
          recentWorkspaces: getSettings().recentWorkspaces
        })
      )
      return
    }

    if (path === '/api/channel/close' && method === 'POST') {
      const input = await readJson<{ channel?: unknown }>(req)
      if (typeof input.channel !== 'string' || !input.channel) {
        sendJson(res, 400, { error: 'invalid channel' })
        return
      }
      manager.disposeChannel(input.channel)
      sendJson(res, 200, { ok: true })
      return
    }

    // 刷新页面后渲染层靠它认回仍在跑的通道，不用为同一个会话再开一个 host
    if (path === '/api/channels' && method === 'GET') {
      sendJson(res, 200, { channels: manager.listChannels() })
      return
    }

    if (path === '/api/workspace/close' && method === 'POST') {
      const input = await readJson<{ workspace?: unknown }>(req)
      if (typeof input.workspace !== 'string') {
        sendJson(res, 400, { error: 'invalid workspace' })
        return
      }
      manager.disposeWorkspace(input.workspace)
      // 关闭项目要落盘：否则刷新页面会按旧的 recentWorkspaces 把它恢复出来
      const settings = getSettings()
      updateSettings({
        recentWorkspaces: settings.recentWorkspaces.filter((item) => item !== input.workspace),
        ...(settings.workspace === input.workspace ? { workspace: null, lastSessionFile: null } : {})
      })
      sendJson(res, 200, { ok: true })
      return
    }

    if (path === '/api/openers' && method === 'GET') {
      sendJson(res, 200, listAvailableOpeners())
      return
    }

    if (path === '/api/git' && method === 'GET') {
      sendJson(res, 200, await readGitInfo(url.searchParams.get('repo') ?? ''))
      return
    }

    if (path === '/api/git/worktree' && method === 'POST') {
      const input = await readJson<{ repo: string; branch: string; existing: boolean; target?: string }>(req)
      sendJson(res, 200, await createWorktree(input))
      return
    }

    if (path === '/api/git/checkout' && method === 'POST') {
      const input = await readJson<{ repo: string; branch: string }>(req)
      sendJson(res, 200, await checkoutBranch(input))
      return
    }

    if (path === '/api/git/review' && method === 'GET') {
      sendJson(res, 200, await readReview(url.searchParams.get('repo') ?? ''))
      return
    }

    if (path === '/api/git/review-file' && method === 'POST') {
      const input = await readJson<{
        repo: string
        path: string
        staged: boolean
        unstaged: boolean
      }>(req)
      sendJson(res, 200, await readReviewFile(input))
      return
    }

    if (path === '/api/git/stage' && method === 'POST') {
      const input = await readJson<{ repo: string; path: string; staged: boolean }>(req)
      sendJson(res, 200, await stageReviewFile(input))
      return
    }

    if (path === '/api/market' && method === 'GET') {
      sendJson(res, 200, await marketCatalog(url.searchParams.get('force') === '1'))
      return
    }

    if (path === '/api/workbench' && method === 'GET') {
      sendJson(res, 200, workbenchSnapshot(dataDir))
      return
    }
    if (path === '/api/workbench' && method === 'POST') {
      sendJson(res, 200, updateWorkbench(dataDir, await readJson<WorkbenchAction>(req)))
      return
    }
    if (path === '/api/usage-report' && method === 'GET') {
      sendJson(res, 200, await usageReport(Number(url.searchParams.get('days')) || 30))
      return
    }
    if (path === '/api/scheduled-tasks') {
      if (method === 'GET') {
        sendJson(res, 200, listScheduledTasks())
        return
      }
      if (method === 'POST') {
        const input = await readJson<Parameters<typeof createScheduledTask>[0]>(req)
        sendJson(res, 200, createScheduledTask(input))
        return
      }
      if (method === 'PATCH') {
        const input = await readJson<Parameters<typeof updateScheduledTask>[0]>(req)
        sendJson(res, 200, updateScheduledTask(input))
        return
      }
      if (method === 'DELETE') {
        const id = url.searchParams.get('id') ?? ''
        sendJson(res, 200, deleteScheduledTask(id))
        return
      }
    }

    if (path === '/api/info' && method === 'GET') {
      sendJson(res, 200, appInfo())
      return
    }

    if (path === '/api/subagent-runs' && method === 'GET') {
      sendJson(
        res,
        200,
        listSubagentRuns({
          sessionFile: url.searchParams.get('sessionFile') || null,
          sessionId: url.searchParams.get('sessionId') || null
        })
      )
      return
    }

    if (path === '/api/subagent-run' && method === 'GET') {
      sendJson(
        res,
        200,
        readSubagentRun({
          sessionFile: url.searchParams.get('sessionFile') || null,
          sessionId: url.searchParams.get('sessionId') || null,
          runId: url.searchParams.get('runId') ?? '',
          agent: url.searchParams.get('agent') ?? ''
        })
      )
      return
    }

    if (path === '/api/subagent-control' && method === 'POST') {
      const input = await readJson<{
        workspace?: unknown
        sessionFile?: unknown
        sessionId?: unknown
        runId?: unknown
        action?: unknown
        message?: unknown
      }>(req)
      const sessionFile = typeof input.sessionFile === 'string' ? input.sessionFile : null
      const sessionId = typeof input.sessionId === 'string' ? input.sessionId : null
      const runId = typeof input.runId === 'string' ? input.runId : ''
      const action = input.action === 'stop' || input.action === 'steer' ? input.action : null
      const message = typeof input.message === 'string' ? input.message : undefined
      if (!sessionFile || !sessionId || !runId || !action) {
        sendJson(res, 400, { ok: false, error: 'invalid subagent control request' })
        return
      }
      sendJson(res, 200, controlSubagentRun({ sessionFile, sessionId, runId, action, message }))
      return
    }

    if (path === '/api/open-path' && method === 'POST') {
      const input = await readJson<{ path?: unknown }>(req)
      // 会话里的路径可能是 `~/x`，入口处统一展开，与桌面端保持一致
      const candidate = typeof input.path === 'string' ? resolve(expandPath(input.path)) : ''
      if (!candidate || !existsSync(candidate)) {
        sendJson(res, 400, { error: `找不到文件：${candidate || String(input.path ?? '')}` })
        return
      }
      if (!readablePath(candidate, req)) {
        sendJson(res, 403, { error: '路径不在允许范围内' })
        return
      }
      const opener = getSettings().fileOpener
      const opened = await openWithApp(candidate, opener)
      if (!opened.handled) {
        await execFileAsync('open', [candidate])
      }
      sendJson(res, 200, { ok: true, error: opened.error })
      return
    }

    if (path === '/api/workspace-raw' && (method === 'GET' || method === 'HEAD')) {
      const input = url.searchParams.get('path') ?? ''
      const candidate = resolve(input)
      if (!input || !existsSync(candidate)) {
        sendJson(res, 404, { error: '文件不存在' })
        return
      }
      const info = statSync(candidate)
      if (info.isDirectory()) {
        sendJson(res, 404, { error: '文件不存在' })
        return
      }
      if (!readablePath(candidate, req)) {
        sendJson(res, 403, { error: '路径不在允许范围内' })
        return
      }
      const mimeType = mimeOfExtension(candidate)
      if (!mimeType) {
        sendJson(res, 415, { error: '不支持的预览文件类型' })
        return
      }
      if (info.size > 32 * 1024 * 1024) {
        sendJson(res, 413, { error: '图片超过 32 MB' })
        return
      }
      const body = readFileSync(candidate)
      res.writeHead(200, {
        'Content-Type': mimeType,
        'Content-Length': body.length,
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff'
      })
      res.end(method === 'HEAD' ? undefined : body)
      return
    }

    if (path === '/api/html-preview' && (method === 'GET' || method === 'POST')) {
      const input: { path?: unknown } =
        method === 'GET'
          ? { path: url.searchParams.get('path') }
          : await readJson<{ path?: unknown }>(req)
      const candidate = typeof input.path === 'string' ? resolve(input.path) : ''
      if (!candidate || !existsSync(candidate) || statSync(candidate).isDirectory()) {
        sendJson(res, 404, { error: '文件不存在' })
        return
      }
      if (!readablePath(candidate, req)) {
        sendJson(res, 403, { error: '路径不在允许范围内' })
        return
      }
      if (!/\.(html?|xhtml)$/i.test(candidate)) {
        sendJson(res, 415, { error: '不是 HTML 文件' })
        return
      }
      const root = dirname(candidate)
      const token = signPreviewRoot(root)
      const name = basename(candidate)
      const previewUrl = `${PREVIEW_PATH_PREFIX}${encodeURIComponent(token)}/${encodeURIComponent(name)}`
      if (method === 'GET') {
        res.writeHead(302, {
          Location: previewUrl,
          'Cache-Control': 'no-store'
        })
        res.end()
        return
      }
      sendJson(res, 200, { url: previewUrl })
      return
    }

    if (path === '/api/show-in-folder' && method === 'POST') {
      const input = await readJson<{ path?: unknown }>(req)
      const candidate = typeof input.path === 'string' ? resolve(expandPath(input.path)) : ''
      if (!candidate || !existsSync(candidate)) {
        sendJson(res, 400, { error: `找不到文件：${candidate || String(input.path ?? '')}` })
        return
      }
      if (!readablePath(candidate, req)) {
        sendJson(res, 403, { error: '路径不在允许范围内' })
        return
      }
      await execFileAsync('open', ['-R', candidate])
      sendJson(res, 200, { ok: true })
      return
    }

    if (path === '/api/ref-files' && method === 'POST') {
      const input = await readJson<{ paths?: unknown }>(req)
      const paths = Array.isArray(input.paths)
        ? input.paths.filter((item): item is string => typeof item === 'string')
        : []
      sendJson(
        res,
        200,
        paths.filter((item) => isAbsolute(item) && readablePath(item, req)).map(readRefFile)
      )
      return
    }

    if (path === '/api/diagnostics' && method === 'POST') {
      const info = appInfo()
      const settings = { ...getSettings(), mobileAccessEnabled: undefined, mobileRemoteAccessEnabled: undefined }
      const body = [
        `version: ${info.version}`,
        `pi: ${info.pi ?? 'unknown'}`,
        `node: ${info.node}`,
        `platform: ${process.platform} ${process.arch}`,
        `dataDir: ${dataDir}`,
        `workspaces: ${manager.runningWorkspaces().join(', ') || '(none)'}`,
        `settings: ${JSON.stringify(settings, null, 2)}`,
        '',
        'recent log:',
        readFileSync(logFile, 'utf8').split('\n').slice(-200).join('\n')
      ].join('\n')
      const target = join(dataDir, 'logs', `pi-desktop-web-diagnostics-${Date.now()}.txt`)
      writeFileSync(target, body, 'utf8')
      sendJson(res, 200, { path: target })
      return
    }

    if (path === '/api/mobile-access') {
      sendJson(res, 200, webMobileAccessInfo())
      return
    }

    if (path === '/api/fonts' && method === 'GET') {
      const { listSystemFonts } = await import('../main/fonts')
      sendJson(res, 200, await listSystemFonts())
      return
    }

    sendJson(res, 404, { error: 'not found' })
  }

  const eventWss = new WebSocketServer({ noServer: true })

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${port}`}`)
      try {
        // 预览路径用 URL 内的签名令牌鉴权，沙箱 iframe 拿不到会话 Cookie
        if (
          url.pathname.startsWith(PREVIEW_PATH_PREFIX) &&
          (req.method === 'GET' || req.method === 'HEAD')
        ) {
          servePreview(url.pathname.slice(PREVIEW_PATH_PREFIX.length), req, res)
          return
        }
        if (token && !authorized(req)) {
          if (url.pathname === '/login' && req.method === 'POST') {
            const body = (await readBody(req, 16 * 1024)).toString('utf8')
            const supplied = new URLSearchParams(body).get('token') ?? ''
            if (!safeEqual(supplied, token)) {
              res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' })
              res.end(loginPage('访问令牌不正确。'))
              return
            }
            res.setHeader(
              'Set-Cookie',
              `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MAX_AGE}`
            )
            res.writeHead(302, { Location: '/' })
            res.end()
            return
          }
          const supplied = url.searchParams.get('token')
          if (supplied && safeEqual(supplied, token)) {
            res.setHeader(
              'Set-Cookie',
              `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MAX_AGE}`
            )
            url.searchParams.delete('token')
            res.writeHead(302, { Location: `${url.pathname}${url.search}` })
            res.end()
            return
          }
          if (url.pathname.startsWith('/api/')) {
            sendJson(res, 401, { error: 'login required' })
          } else {
            res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end(loginPage())
          }
          return
        }

        if (
          req.method !== 'GET' &&
          req.method !== 'HEAD' &&
          req.method !== 'OPTIONS' &&
          !sameOrigin(req)
        ) {
          sendJson(res, 403, { error: 'cross-origin request rejected' })
          return
        }
        if (req.method === 'OPTIONS') {
          res.writeHead(204)
          res.end()
          return
        }
        if (url.pathname.startsWith('/api/')) {
          await handleApi(req, res, url)
          return
        }
        if (req.method === 'GET' || req.method === 'HEAD') {
          serveStatic(url.pathname, req, res)
          return
        }
        sendJson(res, 405, { error: 'method not allowed' })
      } catch (error) {
        log(`request failed ${req.method} ${url.pathname}: ${String(error)}`)
        if (!res.headersSent) sendJson(res, 500, { error: String(error) })
        else res.end()
      }
    })()
  })

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${port}`}`)
    if (!authorized(req) || !sameOrigin(req)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      return
    }
    if (url.pathname === '/api/events') {
      eventWss.handleUpgrade(req, socket, head, (client) => eventWss.emit('connection', client, req))
      return
    }
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
  })

  eventWss.on('connection', (client) => {
    eventClients.add(client)
    client.on('close', () => eventClients.delete(client))
    client.on('error', () => eventClients.delete(client))
  })

  const heartbeat = setInterval(() => {
    for (const client of eventClients) {
      if (client.readyState === WebSocket.OPEN) client.ping()
    }
  }, 20_000)
  heartbeat.unref()

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error): void => rejectListen(error)
    server.once('error', onError)
    server.listen(port, host, () => {
      server.off('error', onError)
      resolveListen()
    })
  })

  stopSubagentWatcher = startSubagentWatcher(({ cwd, runId, state }) => {
    const workspace = workspaceForSubagentCwd(cwd)
    if (!workspace) return
    broadcast(workspace, { type: 'subagents-changed', runId, state })
  })

  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host
  const resolvedPort = (server.address() as { port: number }).port
  const url = httpUrl(displayHost, resolvedPort)
  log(`[web] listening on ${url}`)

  const close = async (): Promise<void> => {
    if (closing) return
    closing = true
    clearInterval(heartbeat)
    for (const client of eventClients) client.close(1001, 'server stopping')
    eventClients.clear()
    stopSubagentWatcher?.()
    stopSubagentWatcher = null
    stopScheduledTasks()
    manager.disposeAll()
    eventWss.close()
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
  }

  return {
    server,
    host,
    port: resolvedPort,
    url,
    token: token || null,
    generatedToken,
    close
  }
}

export { normalizeBrowserPath }
