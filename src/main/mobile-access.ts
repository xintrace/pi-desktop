import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { WebSocket, WebSocketServer } from 'ws'
import type {
  CommandEnvelope,
  DesktopSettings,
  HostEnvelope,
  MobileAccessInfo
} from '../shared/protocol'
import { acceptsCommands, channelFrom, routeCommand, type RoutingContext } from './command-routing'
import { listDirectories } from './directory-browse'
import { listSystemFonts } from './fonts'
import { checkoutBranch, createWorktree, readGitInfo } from './git'
import { marketCatalog } from './market'
import { listAvailableOpeners } from './openers'
import { scratchWorkspacePath } from './scratch'
import { getSettings, rememberWorkspace, updateSettings } from './settings'
import { listSubagentRuns, readSubagentRun } from './subagents'
import { isExistingWorkspace, WorkspaceManager } from './workspace-manager'

const DEFAULT_PORT = 3188
const SESSION_COOKIE = 'pi_mobile_session'
const SESSION_MAX_AGE = 60 * 60 * 24 * 30
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 10
const MAX_BODY_BYTES = 32 * 1024 * 1024

interface MobileAccessOptions {
  appRoot: string
  rendererRoot: string
  dataDir: string
  manager: WorkspaceManager
  text: (zh: string, english: string) => string
  onLog: (line: string) => void
}

interface PairingState {
  failures: number
  resetAt: number
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
}

function makeCode(): string {
  const bytes = randomBytes(CODE_LENGTH)
  return Array.from(bytes, (value) => CODE_ALPHABET[value % CODE_ALPHABET.length]).join('')
}

function writeAccessCode(file: string, code: string): void {
  writeFileSync(file, JSON.stringify({ code }, null, 2), { encoding: 'utf8', mode: 0o600 })
  chmodSync(file, 0o600)
}

function equalCode(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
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

function privateIPv4(address: string): boolean {
  const octets = address.split('.').map(Number)
  if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value))) return false
  return (
    octets[0] === 10 ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127)
  )
}

function localAddresses(): string[] {
  const found = new Set<string>()
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal || !privateIPv4(entry.address)) continue
      found.add(entry.address)
    }
  }
  return [...found]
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

type PairingError = 'blocked' | 'invalid'

function pairingPage(error?: PairingError): string {
  const en = getSettings().locale !== 'zh'
  const title = en ? 'Connect to Pi Desktop' : 'Pi Desktop 手机访问'
  const heading = en ? 'Connect to Pi Desktop' : '连接 Pi Desktop'
  const instructions = en
    ? 'Enable mobile access in Settings → Remote Access on your computer, then enter the pairing code shown there.'
    : '在电脑的“设置 → 远程访问”中开启服务，然后输入页面显示的配对码。'
  const codeLabel = en ? 'Pairing code' : '配对码'
  const connectLabel = en ? 'Connect' : '连接'
  const errorText =
    error === 'blocked'
      ? en
        ? 'Too many attempts. Try again in five minutes.'
        : '尝试次数过多，请五分钟后重试。'
      : error === 'invalid'
        ? en
          ? 'The pairing code is incorrect.'
          : '配对码不正确。'
        : ''
  return `<!doctype html>
<html lang="${en ? 'en' : 'zh-CN'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#17171a">
  <title>${title}</title>
  <style>
    :root { color-scheme: dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px; background: #17171a; color: #f4f4f5; }
    main { width: min(100%, 420px); padding: 28px; border: 1px solid #303036; border-radius: 22px; background: #202024; }
    h1 { margin: 0 0 8px; font-size: 22px; }
    p { margin: 0 0 22px; color: #a8a8b1; line-height: 1.55; }
    label { display: block; margin-bottom: 8px; color: #d4d4d8; font-size: 14px; }
    input { width: 100%; min-height: 48px; padding: 0 14px; border: 1px solid #3d3d44; border-radius: 12px; background: #17171a; color: inherit; font: inherit; text-transform: uppercase; letter-spacing: .12em; }
    button { width: 100%; min-height: 48px; margin-top: 12px; border: 0; border-radius: 12px; background: #f4f4f5; color: #111113; font: inherit; font-weight: 650; }
    .error { margin: 12px 0 0; color: #fca5a5; }
  </style>
</head>
<body>
  <main>
    <h1>${heading}</h1>
    <p>${instructions}</p>
    <form method="post" action="/pair">
      <label for="code">${codeLabel}</label>
      <input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" required>
      ${errorText ? `<p class="error">${errorText}</p>` : ''}
      <button type="submit">${connectLabel}</button>
    </form>
  </main>
</body>
</html>`
}

export class MobileAccessServer {
  private server: Server | null = null
  private eventClients = new Set<ServerResponse>()
  private socketClients = new Map<WebSocket, boolean>()
  private socketServer = new WebSocketServer({ noServer: true })
  private heartbeat: NodeJS.Timeout | null = null
  private pairingFailures = new Map<string, PairingState>()
  private accessCode: string | null = null
  private port = DEFAULT_PORT
  private error: string | null = null

  constructor(private options: MobileAccessOptions) {}

  /** 命令落点规则：与桌面窗口、独立 web 服务共用同一套判断 */
  private routing(): RoutingContext {
    return { scratchPath: scratchWorkspacePath(), exists: isExistingWorkspace }
  }

  private code(): string {
    if (this.accessCode) return this.accessCode
    const file = join(this.options.dataDir, 'mobile-access.json')
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8')) as { code?: unknown }
      if (typeof stored.code === 'string' && stored.code.length >= CODE_LENGTH) {
        try {
          chmodSync(file, 0o600)
        } catch {
          // 权限收紧失败不阻止已配对设备继续连接
        }
        this.accessCode = stored.code
        return stored.code
      }
    } catch {
      // 首次启用时生成
    }
    const code = makeCode()
    mkdirSync(this.options.dataDir, { recursive: true })
    writeAccessCode(file, code)
    this.accessCode = code
    return code
  }

  private urls(): string[] {
    const addresses = localAddresses()
    return (addresses.length > 0 ? addresses : ['localhost']).map((address) => `http://${address}:${this.port}`)
  }

  info(): MobileAccessInfo {
    return {
      enabled: getSettings().mobileAccessEnabled === true,
      running: this.server?.listening === true,
      port: this.port,
      urls: this.urls(),
      code: this.code(),
      remoteEnabled: false,
      remoteRunning: false,
      remoteUrl: null,
      remoteProvider: null,
      remoteExpiresAt: null,
      ...(this.error ? { error: this.error } : {})
    }
  }

  async start(): Promise<MobileAccessInfo> {
    if (this.server?.listening) return this.info()
    if (!existsSync(join(this.options.rendererRoot, 'index.html'))) {
      this.error = this.options.text(
        '网页界面尚未构建。请先运行 npm run build，再开启手机访问。',
        'The web interface has not been built. Run npm run build before enabling mobile access.'
      )
      return this.info()
    }

    this.port = getSettings().mobileAccessPort ?? DEFAULT_PORT
    this.error = null
    const server = createServer((req, res) => {
      void this.handle(req, res)
    })
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `localhost:${this.port}`}`)
      if (url.pathname !== '/api/events') {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
        return
      }
      if (!this.authorized(req)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
        return
      }
      if (!this.sameOrigin(req)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        return
      }
      this.socketServer.handleUpgrade(req, socket, head, (client) => {
        this.socketServer.emit('connection', client, req)
      })
    })
    this.socketServer.on('connection', (client) => {
      this.socketClients.set(client, true)
      client.on('pong', () => this.socketClients.set(client, true))
      client.on('close', () => this.socketClients.delete(client))
      client.on('error', () => this.socketClients.delete(client))
    })
    this.server = server

    try {
      await new Promise<void>((resolveListen, reject) => {
        const onError = (error: Error): void => reject(error)
        server.once('error', onError)
        server.listen(this.port, '0.0.0.0', () => {
          server.off('error', onError)
          resolveListen()
        })
      })
      this.heartbeat = setInterval(() => {
        for (const client of this.eventClients) client.write(': ping\n\n')
        for (const [client, alive] of this.socketClients) {
          if (!alive) {
            client.terminate()
            this.socketClients.delete(client)
            continue
          }
          this.socketClients.set(client, false)
          client.ping()
        }
      }, 20_000)
      this.heartbeat.unref()
      this.options.onLog(`[mobile] listening on ${this.urls().join(', ')}`)
    } catch (error) {
      this.error = String(error)
      this.server = null
      try {
        server.close()
      } catch {
        // 启动失败时没有活动连接
      }
    }
    return this.info()
  }

  async stop(): Promise<MobileAccessInfo> {
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = null
    for (const client of this.eventClients) client.end()
    this.eventClients.clear()
    for (const client of this.socketClients.keys()) client.close(1001, 'server stopping')
    this.socketClients.clear()
    const server = this.server
    this.server = null
    if (server) {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    }
    return this.info()
  }

  async restart(): Promise<MobileAccessInfo> {
    await this.stop()
    return this.start()
  }

  rotateCode(): MobileAccessInfo {
    const code = makeCode()
    mkdirSync(this.options.dataDir, { recursive: true })
    writeAccessCode(join(this.options.dataDir, 'mobile-access.json'), code)
    this.accessCode = code
    this.pairingFailures.clear()
    return this.info()
  }

  broadcast(envelope: HostEnvelope): void {
    const payload = JSON.stringify({ kind: 'host', ...envelope })
    if (this.eventClients.size > 0) {
      const frame = `data: ${payload}\n\n`
      for (const client of this.eventClients) client.write(frame)
    }
    for (const client of this.socketClients.keys()) {
      if (client.readyState === WebSocket.OPEN) client.send(payload)
    }
  }

  private authorized(req: IncomingMessage): boolean {
    return equalCode(cookieValue(req, SESSION_COOKIE) ?? '', this.code())
  }

  private setSessionCookie(req: IncomingMessage, res: ServerResponse): void {
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE}=${encodeURIComponent(this.code())}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MAX_AGE}${secure}`
    )
  }

  private pairingBlocked(req: IncomingMessage): boolean {
    const key = req.socket.remoteAddress ?? 'unknown'
    const current = this.pairingFailures.get(key)
    if (!current || current.resetAt <= Date.now()) return false
    return current.failures >= 10
  }

  private recordPairingFailure(req: IncomingMessage): void {
    const key = req.socket.remoteAddress ?? 'unknown'
    const now = Date.now()
    const current = this.pairingFailures.get(key)
    if (!current || current.resetAt <= now) {
      this.pairingFailures.set(key, { failures: 1, resetAt: now + 5 * 60_000 })
      return
    }
    current.failures += 1
  }

  private clearPairingFailures(req: IncomingMessage): void {
    this.pairingFailures.delete(req.socket.remoteAddress ?? 'unknown')
  }

  private sameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin
    if (!origin) return true
    try {
      return new URL(origin).host === req.headers.host
    } catch {
      return false
    }
  }

  private redirect(res: ServerResponse, location: string): void {
    res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' })
    res.end()
  }

  private async pair(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (url.pathname === '/pair' && req.method === 'POST') {
      if (this.pairingBlocked(req)) {
        res.writeHead(429, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(pairingPage('blocked'))
        return true
      }
      const body = (await readBody(req, 16 * 1024)).toString('utf8')
      const submitted = new URLSearchParams(body).get('code')?.trim().toUpperCase() ?? ''
      if (!equalCode(submitted, this.code())) {
        this.recordPairingFailure(req)
        res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(pairingPage('invalid'))
        return true
      }
      this.clearPairingFailures(req)
      this.setSessionCookie(req, res)
      this.redirect(res, '/')
      return true
    }

    const supplied = url.searchParams.get('code')?.trim().toUpperCase()
    if (!supplied) return false
    if (!equalCode(supplied, this.code())) {
      this.recordPairingFailure(req)
      res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(pairingPage('invalid'))
      return true
    }
    this.clearPairingFailures(req)
    this.setSessionCookie(req, res)
    url.searchParams.delete('code')
    this.redirect(res, `${url.pathname}${url.search}`)
    return true
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `localhost:${this.port}`}`)
    try {
      if (await this.pair(req, res, url)) return
      if (!this.authorized(req)) {
        if (url.pathname.startsWith('/api/')) {
          sendJson(res, 401, { error: 'pairing required' })
        } else {
          res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(pairingPage())
        }
        return
      }

      if (req.method !== 'GET' && req.method !== 'HEAD' && !this.sameOrigin(req)) {
        sendJson(res, 403, { error: 'cross-origin request rejected' })
        return
      }
      if (url.pathname.startsWith('/api/')) {
        await this.handleApi(req, res, url)
        return
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        this.serveStatic(url.pathname, req, res)
        return
      }
      sendJson(res, 405, { error: 'method not allowed' })
    } catch (error) {
      this.options.onLog(`[mobile] request failed ${req.method} ${url.pathname}: ${String(error)}`)
      if (!res.headersSent) sendJson(res, 500, { error: String(error) })
      else res.end()
    }
  }

  private serveStatic(pathname: string, req: IncomingMessage, res: ServerResponse): void {
    const relative = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '')
    let target = resolve(this.options.rendererRoot, relative || 'index.html')
    if (!target.startsWith(this.options.rendererRoot + sep) && target !== this.options.rendererRoot) {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }
    if (!existsSync(target) || statSync(target).isDirectory()) target = join(this.options.rendererRoot, 'index.html')
    try {
      const body = readFileSync(target)
      const extension = extname(target).toLowerCase()
      const headers: Record<string, string | number> = {
        'Content-Type': MIME_TYPES[extension] ?? 'application/octet-stream',
        'Content-Length': body.length,
        'Cache-Control': target.endsWith('index.html')
          ? 'no-cache'
          : 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer'
      }
      if (extension === '.html') {
        headers['Content-Security-Policy'] =
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
      }
      res.writeHead(200, headers)
      res.end(req.method === 'HEAD' ? undefined : body)
    } catch {
      sendJson(res, 404, { error: 'not found' })
    }
  }

  private async handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? 'GET'
    const path = url.pathname

    if (path === '/api/events' && method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      })
      res.write('retry: 3000\n\n')
      this.eventClients.add(res)
      req.on('close', () => this.eventClients.delete(res))
      return
    }

    if (path === '/api/command' && method === 'POST') {
      const envelope = await readJson<CommandEnvelope>(req)
      const routed = routeCommand(envelope, this.routing())
      if (!routed.ok && routed.reason === 'invalid') {
        sendJson(res, 400, { error: 'invalid envelope' })
        return
      }
      if (!routed.ok) {
        sendJson(res, 400, { error: 'workspace does not exist' })
        return
      }
      rememberWorkspace(routed.routed.workspace)
      // 通道必须原样转发：新建会话被分到新通道，丢掉 channel 会让命令
      // 落到主通道上，而渲染层的新通道永远等不到 ready/session，表现为「点了没反应」。
      this.options.manager.send(
        routed.routed.workspace,
        routed.routed.command,
        routed.routed.channel
      )
      sendJson(res, 200, { ok: true })
      return
    }

    if (path === '/api/settings') {
      if (method === 'GET') {
        sendJson(res, 200, getSettings())
        return
      }
      if (method === 'PATCH' || method === 'POST') {
        const raw = await readJson<Partial<DesktopSettings>>(req)
        const {
          mobileAccessEnabled: _enabled,
          mobileAccessPort: _port,
          mobileRemoteAccessEnabled: _remoteEnabled,
          ...patch
        } = raw ?? {}
        sendJson(res, 200, updateSettings(patch))
        return
      }
    }

    if (path === '/api/scratch' && method === 'GET') {
      // 只报告路径：客户端每次连接都会问一次，不能借此把用户删掉的目录建回来
      sendJson(res, 200, { path: scratchWorkspacePath() })
      return
    }

    // 手机上同样没有系统目录选择框：不给这个接口，「打开项目」就永远是空的，
    // 没有项目自然也谈不上在项目里新建会话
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

    if (path === '/api/workspace/validate' && method === 'POST') {
      const input = await readJson<{ path?: unknown }>(req)
      const candidate = typeof input.path === 'string' ? resolve(input.path.trim()) : ''
      // 草稿目录可能还没建出来（真正建目录发生在开会话时），它也必须算可用
      if (!candidate || !acceptsCommands(candidate, this.routing())) {
        sendJson(res, 200, { ok: false })
        return
      }
      rememberWorkspace(candidate)
      sendJson(res, 200, { ok: true, path: candidate })
      return
    }

    if (path === '/api/channel/close' && method === 'POST') {
      const input = await readJson<{ channel?: unknown }>(req)
      const channel = channelFrom(input.channel)
      if (!channel) {
        sendJson(res, 400, { error: 'invalid channel' })
        return
      }
      this.options.manager.disposeChannel(channel)
      sendJson(res, 200, { ok: true })
      return
    }

    // 刷新页面后渲染层靠它认回仍在跑的通道，不用为同一个会话再开一个 host
    if (path === '/api/channels' && method === 'GET') {
      sendJson(res, 200, { channels: this.options.manager.listChannels() })
      return
    }

    if (path === '/api/workspace/close' && method === 'POST') {
      const input = await readJson<{ workspace?: unknown }>(req)
      if (typeof input.workspace !== 'string') {
        sendJson(res, 400, { error: 'invalid workspace' })
        return
      }
      this.options.manager.disposeWorkspace(input.workspace)
      // 与桌面端一致：关闭项目同时写回设置，刷新后不再恢复
      const settings = getSettings()
      updateSettings({
        recentWorkspaces: settings.recentWorkspaces.filter((item) => item !== input.workspace),
        ...(settings.workspace === input.workspace ? { workspace: null, lastSessionFile: null } : {})
      })
      sendJson(res, 200, { ok: true })
      return
    }

    if (path === '/api/fonts' && method === 'GET') {
      sendJson(res, 200, await listSystemFonts())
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

    if (path === '/api/market' && method === 'GET') {
      sendJson(res, 200, await marketCatalog(url.searchParams.get('force') === '1'))
      return
    }

    if (path === '/api/info' && method === 'GET') {
      sendJson(res, 200, this.appInfo())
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

    sendJson(res, 404, { error: 'not found' })
  }

  private appInfo(): { version: string; electron: string; node: string; pi: string | null } {
    let version = '0.0.0'
    let pi: string | null = null
    try {
      const pkg = JSON.parse(readFileSync(join(this.options.appRoot, 'package.json'), 'utf8')) as {
        version?: string
      }
      version = pkg.version ?? version
    } catch {
      // 使用兜底版本
    }
    try {
      const pkg = JSON.parse(
        readFileSync(
          join(this.options.appRoot, 'node_modules', '@earendil-works', 'pi-coding-agent', 'package.json'),
          'utf8'
        )
      ) as { version?: string }
      pi = pkg.version ?? null
    } catch {
      // 没有依赖信息时返回 null
    }
    return { version, electron: 'web', node: process.version, pi }
  }
}
