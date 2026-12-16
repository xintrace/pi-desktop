import { isIP } from 'node:net'

/** 只读我们需要的字段，测试里可以直接传字面量对象，也兼容 IncomingMessage */
export interface RequestLike {
  headers?: { host?: string | string[] | undefined }
  socket?: { remoteAddress?: string | null }
}

/**
 * 判断 IPv4 字面量是否落在 127.0.0.0/8。
 * 必须先用 isIP 确认是 IP 字面量：`127.0.0.1.nip.io` 这类域名以 127. 开头，
 * 只做字符串前缀判断会被它骗过去（DNS rebinding 正是这么绕过校验的）。
 */
function isLoopbackIpv4(value: string): boolean {
  if (isIP(value) !== 4) return false
  return value.split('.')[0] === '127'
}

/**
 * 判断请求是否来自本机。
 * socket 的对端地址无法伪造，因此可以据此放行本机访问，避免同一台电脑上还要输令牌。
 * IPv4 映射到 IPv6 的形式（::ffff:127.0.0.1）也要认。
 */
export function isLocalRequest(req: RequestLike): boolean {
  const address = req.socket?.remoteAddress
  if (!address) return false
  const normalized = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address
  return normalized === '::1' || isLoopbackIpv4(normalized)
}

/**
 * 只认回环名字与回环地址作为 Host。
 * 本机免令牌必须配合这条校验：否则恶意页面只要把自己的域名解析到 127.0.0.1，
 * 浏览器发出的请求既是「本机来源」又是「同源 Host」，就能绕过令牌直接操作 Agent。
 */
export function isLoopbackHostHeader(req: RequestLike): boolean {
  const raw = req.headers?.host
  const header = Array.isArray(raw) ? raw[0] : raw
  if (!header) return false
  let hostname: string
  try {
    hostname = new URL(`http://${header}`).hostname
  } catch {
    return false
  }
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) return true
  if (normalized === '::1') return true
  return isLoopbackIpv4(normalized)
}

/** 本机访问可以免令牌：既来自回环地址，Host 又确实是回环名 */
export function isTrustedLocalRequest(req: RequestLike): boolean {
  return isLocalRequest(req) && isLoopbackHostHeader(req)
}

/**
 * 请求的源地址是不是这台电脑自己的某个网卡地址。
 *
 * 从浏览器里打开 `http://<本机局域网 IP>:30141` 时，对端地址是本机网卡地址而不是
 * 127.0.0.1 —— 用户就在自己的电脑上，却会被当成远程访问。网卡地址列表由调用方传入，
 * 因为这个模块要能脱离 Node 网络接口直接测。
 */
export function isOwnAddressRequest(req: RequestLike, addresses: readonly string[]): boolean {
  const address = req.socket?.remoteAddress
  if (!address) return false
  const normalized = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address
  return addresses.includes(normalized)
}
