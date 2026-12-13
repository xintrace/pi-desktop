import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

/**
 * 进程内的信任决定。磁盘不可写时（macOS 沙箱、只读挂载、SIP 保护的目录），
 * 用户刚做出的选择仍然要在当前进程内生效，否则新建会话会一直失败。
 */
const overlay = new Map()

function overlayGet(cwd) {
  let current = canonicalPath(cwd)

  while (true) {
    if (overlay.has(current)) return overlay.get(current)

    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

function overlaySet(cwd, trusted) {
  const normalized = canonicalPath(cwd)
  for (const path of overlay.keys()) {
    if (samePath(path, normalized)) overlay.delete(path)
  }
  overlay.set(normalized, trusted)
}

function overlayClear(cwd) {
  const normalized = canonicalPath(cwd)
  for (const path of overlay.keys()) {
    if (samePath(path, normalized)) overlay.delete(path)
  }
}

function isPermissionError(error) {
  return error?.code === 'EACCES' || error?.code === 'EPERM'
}

function canonicalPath(path) {
  const absolute = resolve(path)
  let current = absolute
  const trailing = []

  // 路径可能还不存在（例如新建工作区里的子目录）。逐级上溯到最近的已存在祖先，
  // 用它的 realpath 拼回剩余部分，否则 /tmp 与 /private/tmp 这类软链接会出现两份键。
  while (true) {
    try {
      const real = realpathSync(current)
      return trailing.length === 0 ? real : join(real, ...trailing.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return absolute
      trailing.push(basename(current))
      current = parent
    }
  }
}

function samePath(left, right) {
  const a = canonicalPath(left)
  const b = canonicalPath(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function readTrustData(path) {
  if (!existsSync(path)) return {}

  const parsed = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''))
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid trust store ${path}: expected an object`)
  }

  for (const [key, value] of Object.entries(parsed)) {
    if (value !== true && value !== false && value !== null) {
      throw new Error(
        `Invalid trust store ${path}: value for ${JSON.stringify(key)} must be true, false, or null`
      )
    }
  }
  return parsed
}

function fallbackGet(agentDir, cwd) {
  const trustPath = join(resolve(agentDir), 'trust.json')
  const data = readTrustData(trustPath)
  let current = canonicalPath(cwd)

  while (true) {
    for (const [path, decision] of Object.entries(data)) {
      if (samePath(path, current) && (decision === true || decision === false)) {
        return decision
      }
    }

    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

function fallbackSet(agentDir, cwd, trusted) {
  const trustPath = join(resolve(agentDir), 'trust.json')
  const data = readTrustData(trustPath)
  const normalizedCwd = canonicalPath(cwd)

  for (const path of Object.keys(data)) {
    if (samePath(path, normalizedCwd)) delete data[path]
  }
  if (trusted !== null) data[normalizedCwd] = trusted

  mkdirSync(dirname(trustPath), { recursive: true, mode: 0o700 })
  const sorted = Object.fromEntries(
    Object.keys(data)
      .sort()
      .map((path) => [path, data[path]])
  )
  writeFileSync(trustPath, `${JSON.stringify(sorted, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600
  })
}

/**
 * proper-lockfile uses mkdir(trust.json.lock). Some macOS app/runtime
 * environments (seatbelt-sandboxed processes, read-only mounts) can read the
 * agent directory but reject that lock directory, and sometimes reject any
 * write at all. Keep the SDK's locking semantics when available, degrade to a
 * direct trust.json read/write for permission failures, and finally fall back
 * to a process-local decision so a new session still starts.
 */
export function getProjectTrustDecision({ ProjectTrustStore, agentDir, cwd }) {
  const cached = overlayGet(cwd)
  if (cached !== undefined) return cached

  try {
    return ProjectTrustStore ? new ProjectTrustStore(agentDir).get(cwd) : fallbackGet(agentDir, cwd)
  } catch (error) {
    if (!isPermissionError(error)) throw error
    try {
      return fallbackGet(agentDir, cwd)
    } catch (fallbackError) {
      // 连 trust.json 都读不到时按"未做决定"处理，让上层走默认值。
      if (!isPermissionError(fallbackError)) throw fallbackError
      return null
    }
  }
}

/** 返回 { persisted }：false 表示只写进了进程内，磁盘没有更新。 */
export function setProjectTrustDecision({ ProjectTrustStore, agentDir, cwd, trusted }) {
  try {
    if (ProjectTrustStore) {
      new ProjectTrustStore(agentDir).set(cwd, trusted)
    } else {
      fallbackSet(agentDir, cwd, trusted)
    }
    overlayClear(cwd)
    return { persisted: true }
  } catch (error) {
    if (!isPermissionError(error)) throw error
    try {
      fallbackSet(agentDir, cwd, trusted)
      overlayClear(cwd)
      return { persisted: true }
    } catch (fallbackError) {
      if (!isPermissionError(fallbackError)) throw fallbackError
      overlaySet(cwd, trusted)
      return { persisted: false }
    }
  }
}
