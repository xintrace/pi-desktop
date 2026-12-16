import { execFileSync } from 'node:child_process'
import { networkInterfaces } from 'node:os'

/** 本机所有非回环 IPv4（局域网地址） */
export function localAddresses(): string[] {
  const found = new Set<string>()
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue
      found.add(entry.address)
    }
  }
  return [...found]
}

/**
 * 这台电脑自己的全部网卡地址（IPv4 与 IPv6）。
 *
 * 用来判断「请求是不是本机发出的」：在浏览器里打开 `http://<自己的局域网 IP>:30141`
 * 时，服务端看到的对端地址就是这条网卡地址，而不是 127.0.0.1。TCP 的源地址无法伪造，
 * 所以对上其中任一条就说明请求来自这台电脑本身。
 */
export function ownAddresses(): string[] {
  const found = new Set<string>()
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal) continue
      // 链路本地 IPv6 带 `%en0` 后缀，比较时要去掉
      found.add(entry.address.split('%')[0])
    }
  }
  return [...found]
}

function isGlobalIpv6(address: string): boolean {
  const value = address.toLowerCase()
  if (value === '::1' || value.startsWith('fe80:')) return false
  // fc00::/7 是唯一本地地址，只在链路内部有意义
  if (value.startsWith('fc') || value.startsWith('fd')) return false
  return true
}

/**
 * macOS 会同时下发稳定地址与临时隐私地址（ifconfig 里带 temporary 标记）。
 * 临时地址会轮换，对外提供服务应当优先给出稳定地址。
 */
function temporaryIpv6(): Set<string> {
  if (process.platform !== 'darwin') return new Set()
  try {
    const output = execFileSync('ifconfig', [], { encoding: 'utf8', timeout: 2_000 })
    const found = new Set<string>()
    for (const line of output.split('\n')) {
      const matched = /^\s+inet6\s+([0-9a-f:]+)[^\s]*\s+.*\btemporary\b/i.exec(line)
      if (matched) found.add(matched[1].toLowerCase())
    }
    return found
  } catch {
    return new Set()
  }
}

/** 本机全局 IPv6 地址；运营商分配了公网 IPv6 时，其他设备可直接连入 */
export function globalIpv6Addresses(): string[] {
  const found = new Set<string>()
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv6' || entry.internal) continue
      if (!isGlobalIpv6(entry.address)) continue
      found.add(entry.address.split('%')[0])
    }
  }
  const temporary = temporaryIpv6()
  return [...found].sort((left, right) => {
    const leftTemporary = temporary.has(left.toLowerCase()) ? 1 : 0
    const rightTemporary = temporary.has(right.toLowerCase()) ? 1 : 0
    return leftTemporary - rightTemporary
  })
}

const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

function isIpv4(value: string): boolean {
  const matched = IPV4_PATTERN.exec(value)
  if (!matched) return false
  return matched.slice(1).every((part) => Number(part) <= 255)
}

const EGRESS_ENDPOINTS = ['https://api.ipify.org', 'https://ipv4.icanhazip.com']

/**
 * 查询出口公网 IPv4。
 * 结果只是「这台机器出网时的地址」，如果不是公网直连（CGNAT、多层 NAT），
 * 这个地址本身并不指向本机，需要端口映射才能访问，因此调用方要把它当提示信息显示。
 */
export async function egressIpv4(timeoutMs = 2500): Promise<string | null> {
  for (const endpoint of EGRESS_ENDPOINTS) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref()
    try {
      const response = await fetch(endpoint, { signal: controller.signal })
      if (!response.ok) continue
      const value = (await response.text()).trim()
      if (isIpv4(value)) return value
    } catch {
      // 离线或网络受限时静默跳过，公网地址只是提示信息
    } finally {
      clearTimeout(timer)
    }
  }
  return null
}

/** IPv6 地址放进 URL 必须加方括号 */
export function httpUrl(host: string, port: number): string {
  return host.includes(':') ? `http://[${host}]:${port}` : `http://${host}:${port}`
}
