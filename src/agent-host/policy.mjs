import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** 只读或纯本地查询类工具，免审批 */
export const AUTO_ALLOW = new Set([
  'read',
  'read_symbol',
  'read_enclosing',
  'ls',
  'grep',
  'find',
  'symbol_search',
  'ast_grep_search',
  'ast_grep_outline',
  'lsp_navigation',
  'memory_read',
  'memory_search',
  'memory_status',
  'find_tools',
  'use_tools',
  'lens_diagnostics',
  'project_report',
  'module_report',
  'effective_config',
  'update_plan',
  'update_todos',
  // 子代理编排工具：放行它只是允许「派活」，子会话里真正执行读写/命令时
  // 仍会各自走审批。挡在这一层只会让每次委派都多一次无意义的确认。
  'subagent',
  'subagents_enable'
])

/** 会改文件的工具，写入路径仍需校验受保护目录 */
export const MUTATING_TOOLS = new Set(['write', 'edit', 'ast_grep_replace'])

/** 电脑控制工具：读取窗口与注入输入，必须逐次人工确认，不能标记为只读 */
export const COMPUTER_USE_TOOLS = new Set(['computer_list_apps', 'computer_observe', 'computer_act'])

/** 只有「列出应用」是纯查询；观察会读取窗口内容，动作会改变应用状态 */
export const COMPUTER_USE_READ_ONLY = new Set(['computer_list_apps'])

/**
 * 这些文件工具可以由一条「本会话允许写入工作区」授权整体放行。
 *
 * 逐个文件确认在真正的编码任务里成本很高：一次重构要改十几个文件，
 * 每个都点一遍「本会话允许写入 xxx.php」等于没放行。整类授权只取消审批，
 * 命中受保护配置目录的写入仍由 resolveWorkspacePath 挡下。
 */
export const WRITE_SCOPE_GRANTABLE = new Set(['write', 'edit', 'ast_grep_replace'])

/** 这些工具即使重新审批，也不能被 AI 或“本会话始终允许”自动放行 */
export const NEVER_AI_APPROVE = new Set(['memory_forget'])
export const NEVER_ALWAYS_ALLOW = new Set(['memory_forget'])

/**
 * 命令执行类工具：参数常常无法收窄成 argv 前缀（`bash -lc "..."`、`node script.mjs`、
 * `a && b` 这类复合命令），但用户仍可能想「本会话内这个工具后续都放行」。
 * 这类整工具放行只在本会话内存里生效，硬拦截照旧。
 */
export const TOOL_SCOPE_GRANTABLE = new Set(['bash', 'powershell'])

const MAX_PREFIX_PARTS = 16
const MAX_PREFIX_PART_LENGTH = 256

const SAFE_SINGLE_COMMANDS = new Set(['date', 'ls', 'pwd', 'uname', 'whoami'])
const BANNED_COMMANDS = new Set([
  'bash',
  'dd',
  'env',
  'eval',
  'exec',
  'fish',
  'mkfs',
  'node',
  'npx',
  'osascript',
  'perl',
  'php',
  'powershell',
  'pwsh',
  'python',
  'python3',
  'rm',
  'rmdir',
  'ruby',
  'sh',
  'shutdown',
  'su',
  'sudo',
  'unlink',
  'xargs',
  'zsh',
  'curl',
  'wget',
  'nc',
  'ncat',
  'scp',
  'ssh'
])
const BANNED_GIT_SUBCOMMANDS = new Set([
  'checkout',
  'clean',
  'merge',
  'push',
  'rebase',
  'reset',
  'restore'
])
const COMMAND_RUNNER_SUBCOMMANDS = new Set(['dlx', 'exec', 'run', 'x'])
const COMMAND_RUNNERS = new Set(['bun', 'npm', 'pnpm', 'yarn'])

export class PolicyError extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'PolicyError'
    this.code = code
  }
}

export function isPathWithin(root, target) {
  const pathFromRoot = relative(root, target)
  return pathFromRoot === '' || (!pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== '..')
}

/**
 * 把路径转换为真实绝对路径。目标不存在时从最近的存在祖先开始解析，
 * 这样既能检查新文件，也能识破“父目录是符号链接，链接到工作区外”的情况。
 */
export async function canonicalizePath(path, allowMissing = false) {
  let current = path
  const missingSegments = []

  while (true) {
    try {
      const canonical = await realpath(current)
      return resolve(canonical, ...missingSegments.reverse())
    } catch (error) {
      if (!allowMissing || error?.code !== 'ENOENT') {
        throw new PolicyError('路径不存在或无法访问', 'INVALID_PATH')
      }
      try {
        if ((await lstat(current)).isSymbolicLink()) {
          throw new PolicyError('拒绝写入目标不存在的符号链接', 'SYMLINK')
        }
      } catch (lstatError) {
        if (lstatError?.code !== 'ENOENT') throw lstatError
      }
      const parent = dirname(current)
      if (parent === current) throw new PolicyError('无法解析目标路径', 'INVALID_PATH')
      missingSegments.push(basename(current))
      current = parent
    }
  }
}

export async function resolveWorkspacePath({
  workspaceRoot,
  path,
  protectedPaths = []
}) {
  if (typeof path !== 'string' || !path.trim()) {
    throw new PolicyError('路径不能为空', 'INVALID_PATH')
  }
  const addressed = isAbsolute(path) ? resolve(path) : resolve(workspaceRoot, path)
  const target = await canonicalizePath(addressed, true)
  for (const protectedPath of protectedPaths) {
    if (!protectedPath) continue
    let canonicalProtected
    try {
      canonicalProtected = await canonicalizePath(resolve(protectedPath), true)
    } catch {
      canonicalProtected = resolve(protectedPath)
    }
    if (isPathWithin(canonicalProtected, target)) {
      throw new PolicyError('拒绝访问受保护的本地配置目录', 'PROTECTED')
    }
  }
  return target
}

export function targetPathOf(args, cwd) {
  const raw = args?.path ?? args?.file_path ?? args?.filePath
  if (typeof raw !== 'string') return null
  return isAbsolute(raw) ? raw : resolve(cwd ?? '.', raw)
}

function normalizeValue(value, seen) {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? String(value) : value
  }
  if (seen.has(value)) return '[Circular]'
  seen.add(value)
  if (Array.isArray(value)) return value.map((item) => normalizeValue(item, seen))
  const result = {}
  for (const key of Object.keys(value).sort()) {
    result[key] = normalizeValue(value[key], seen)
  }
  return result
}

export function stableStringify(value) {
  return JSON.stringify(normalizeValue(value, new WeakSet()))
}

export function argsFingerprint(args) {
  return createHash('sha256').update(stableStringify(args ?? null)).digest('hex')
}

export async function fileFingerprint(path) {
  try {
    const info = await stat(path, { bigint: true })
    return [
      info.dev,
      info.ino,
      info.mode,
      info.size,
      info.mtimeNs,
      info.ctimeNs,
      info.isFile() ? 'file' : 'other'
    ].join(':')
  } catch (error) {
    if (error?.code === 'ENOENT') return 'missing'
    throw error
  }
}

export function isCriticalDestructiveCommand(command, workspaceRoot) {
  const normalizedRoot = String(workspaceRoot ?? '').replaceAll('\\', '/').replace(/\/$/u, '')
  if (/\bgit\s+clean\b[^\r\n;&|]*(?:\s-f|\s--force)/iu.test(command)) return true
  if (/\bfind\s+(?:\.|\.\/|\/)[^\r\n;&|]*\s-delete\b/iu.test(command)) return true
  if (!/(?:^|[;&|\r\n])\s*(?:sudo\s+)?(?:rm|rmdir|del|erase|rd|remove-item)\b/iu.test(command)) {
    return false
  }
  const lower = command.toLocaleLowerCase().replaceAll('\\', '/')
  const hasRecursiveFlag = /(?:^|\s)(?:-[a-z]*r[a-z]*|--recursive|\/s)(?:\s|$)/iu.test(lower)
  const targetsRoot =
    /(?:^|\s)(?:\.{1,2}|\.\/|\.\/\*|\.\*|\*|\/)\/?(?:\s|$)/u.test(lower) ||
    (normalizedRoot.length > 0 && lower.includes(normalizedRoot.toLocaleLowerCase()))
  const first = lower.trim().split(/\s+/u)[0]?.split('/').at(-1) ?? ''
  return (
    (hasRecursiveFlag && targetsRoot) ||
    (parseSimpleCommand(command) === null &&
      ['rm', 'rmdir', 'del', 'erase', 'rd', 'remove-item'].includes(first))
  )
}

/** 只解析不含 Shell 控制符、展开、引用或重定向的单条命令。 */
export function parseSimpleCommand(command) {
  const trimmed = String(command ?? '').trim()
  if (!trimmed || /[\0\r\n;&|<>(){}[\]$`'"\\*?!#~]/u.test(trimmed)) return null
  const parts = trimmed.split(/\s+/u)
  if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(parts[0] ?? '')) return null
  return parts
}

/**
 * 把一条命令收窄成可持久化的 argv 前缀。无法安全收窄时返回 null，
 * 用户仍然可以“允许一次”，但不能在会话内长期放行整类命令。
 */
export function commandPrefixForAlways(command, workspaceRoot = '') {
  const parts = parseSimpleCommand(command)
  if (!parts || parts.length > MAX_PREFIX_PARTS) return null
  if (parts.some((part) => part.length > MAX_PREFIX_PART_LENGTH)) return null
  if (isCriticalDestructiveCommand(command, workspaceRoot)) return null

  const name = basename(parts[0]).toLocaleLowerCase()
  if (BANNED_COMMANDS.has(name)) return null
  if (parts.length === 1) return SAFE_SINGLE_COMMANDS.has(name) ? parts : null

  if (name === 'git') {
    const subcommand = parts[1]?.toLocaleLowerCase() ?? ''
    if (!subcommand || subcommand.startsWith('-')) return null
    if (BANNED_GIT_SUBCOMMANDS.has(subcommand)) return null
    return parts.slice(0, 2)
  }

  if (COMMAND_RUNNERS.has(name)) {
    const subcommand = parts[1]?.toLocaleLowerCase() ?? ''
    if (!subcommand || subcommand.startsWith('-')) return null
    if (COMMAND_RUNNER_SUBCOMMANDS.has(subcommand)) {
      if (parts.length < 3 || parts[2].startsWith('-')) return null
      return parts.slice(0, 3)
    }
    return parts.slice(0, 2)
  }

  return parts.slice(0, 2)
}

export function isCommandCoveredByPrefix(command, prefix) {
  if (!Array.isArray(prefix) || prefix.length === 0) return false
  const parts = parseSimpleCommand(command)
  if (!parts || parts.length < prefix.length) return false
  return prefix.every((part, index) => parts[index] === part)
}

/** 该工具能否被授予“本会话内整类放行” */
export function canGrantToolScope(toolName) {
  const name = String(toolName ?? '')
  if (!name || NEVER_ALWAYS_ALLOW.has(name)) return false
  return TOOL_SCOPE_GRANTABLE.has(name)
}

/** 构造整工具放行授权；不可放行的工具返回 null */
export function buildToolScopeGrant(toolName) {
  if (!canGrantToolScope(toolName)) return null
  const name = String(toolName)
  return {
    kind: 'tool-scope',
    key: `tool-scope:${name}`,
    toolName: name,
    label: name
  }
}

/** 该工具能否被纳入「本会话允许写入工作区」授权 */
export function canGrantWriteScope(toolName) {
  const name = String(toolName ?? '')
  if (!name || NEVER_ALWAYS_ALLOW.has(name)) return false
  return WRITE_SCOPE_GRANTABLE.has(name)
}

/**
 * 构造工作区级写入授权：write / edit 共用一条，授权按 kind 匹配而不是按工具名，
 * 这样用户点一次之后改文件、改代码都不再逐个确认。
 */
export function buildWriteScopeGrant(toolName) {
  if (!canGrantWriteScope(toolName)) return null
  return {
    kind: 'write-scope',
    key: 'write-scope',
    toolName: String(toolName),
    label: 'workspace'
  }
}

export async function buildAlwaysGrant({
  toolName,
  args,
  cwd,
  protectedPaths = []
}) {
  const name = String(toolName ?? '')
  if (!name || NEVER_ALWAYS_ALLOW.has(name)) return null
  // 电脑控制的动作参数相同也不代表业务操作相同（例如重复点击同一个“发送”），
  // 不允许生成“相同参数本会话允许”的授权；观察授权在 requestApproval 里单独处理。
  if (COMPUTER_USE_TOOLS.has(name)) return null

  if (name === 'bash' || name === 'powershell') {
    const command = typeof args?.command === 'string' ? args.command : ''
    const prefix = commandPrefixForAlways(command, cwd ?? '')
    if (!prefix) return null
    return {
      kind: 'command',
      key: `command:${name}:${prefix.join('\u0000')}`,
      toolName: name,
      prefix,
      label: `${name}: ${prefix.join(' ')}`
    }
  }

  if (MUTATING_TOOLS.has(name)) {
    const rawTarget = targetPathOf(args, cwd)
    if (!rawTarget) return null
    const target = await resolveWorkspacePath({
      workspaceRoot: cwd,
      path: rawTarget,
      protectedPaths
    })
    const shown = relative(cwd ?? '.', target) || basename(target)
    return {
      kind: 'file',
      key: `file:${name}:${target}`,
      toolName: name,
      path: target,
      fingerprint: await fileFingerprint(target),
      label: `${name}: ${shown}`
    }
  }

  const fingerprint = argsFingerprint(args)
  return {
    kind: 'tool',
    key: `tool:${name}:${fingerprint}`,
    toolName: name,
    fingerprint,
    label: `${name}（相同参数）`
  }
}

export async function matchesAlwaysGrant(grant, { toolName, args, cwd, protectedPaths = [] }) {
  if (!grant) return false
  // 工作区级写入放行：跨工具命中，但每个目标仍要过受保护目录检查
  if (grant.kind === 'write-scope') {
    if (!WRITE_SCOPE_GRANTABLE.has(String(toolName ?? ''))) return false
    const rawTarget = targetPathOf(args, cwd)
    if (!rawTarget) return false
    try {
      await resolveWorkspacePath({ workspaceRoot: cwd, path: rawTarget, protectedPaths })
      return true
    } catch {
      return false
    }
  }
  if (grant.toolName !== toolName) return false
  // 整类放行：只看工具名，不再看参数
  if (grant.kind === 'tool-scope') return true
  if (grant.kind === 'command') {
    const command = typeof args?.command === 'string' ? args.command : ''
    return isCommandCoveredByPrefix(command, grant.prefix)
  }
  if (grant.kind === 'file') {
    if (!MUTATING_TOOLS.has(toolName)) return false
    const rawTarget = targetPathOf(args, cwd)
    if (!rawTarget) return false
    try {
      const target = await resolveWorkspacePath({
        workspaceRoot: cwd,
        path: rawTarget,
        protectedPaths
      })
      if (target !== grant.path) return false
      return (await fileFingerprint(target)) === grant.fingerprint
    } catch {
      return false
    }
  }
  if (grant.kind === 'tool') {
    return argsFingerprint(args) === grant.fingerprint
  }
  return false
}

export async function captureTargetGuard({
  toolName,
  args,
  cwd,
  protectedPaths = []
}) {
  if (!MUTATING_TOOLS.has(toolName)) return null
  const rawTarget = targetPathOf(args, cwd)
  if (!rawTarget) return null
  const target = await resolveWorkspacePath({
    workspaceRoot: cwd,
    path: rawTarget,
    protectedPaths
  })
  return { target, fingerprint: await fileFingerprint(target) }
}

export async function isTargetGuardCurrent(guard) {
  if (!guard) return true
  return (await fileFingerprint(guard.target)) === guard.fingerprint
}

/** 含凭据的配置写入：0600 + 同目录临时文件 + rename，避免半截文件和过宽权限。 */
export function writePrivateFileAtomic(file, content) {
  const dir = dirname(file)
  mkdirSync(dir, { recursive: true })
  const tmp = join(
    dir,
    `.${basename(file)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  )
  try {
    writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, file)
    chmodSync(file, 0o600)
  } catch (error) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      // ignore cleanup failure
    }
    throw error
  }
}

export function directoryFingerprint(path) {
  try {
    const info = statSync(path)
    return `${info.dev}:${info.ino}:${info.mtimeMs}`
  } catch {
    return 'missing'
  }
}
