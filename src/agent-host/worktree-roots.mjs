/**
 * 同一仓库的其它工作树目录。
 *
 * 会话的工作区（cwd）可能只是仓库的一个工作树：用户勾了 worktree 新建会话、
 * 子代理在隔离工作树里改文件、或者 agent 自己 `git worktree add` 切出去干活。
 * 这些目录里的文件仍然属于同一个仓库，产物列表和变更列表都会带出它们的绝对
 * 路径，但文件预览原先只认 cwd 这一个根，点开就报「只能查看工作区内的文件」。
 *
 * 这里问 git 要同一仓库的全部工作树，供只读预览放行。判定只放宽到「同一仓库」：
 * 别的仓库、仓库外的任意路径照旧被拦下。
 */
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

/** 单次询问 git 的超时：预览是交互路径，不能卡住 */
const GIT_TIMEOUT = 5_000

/** 目录不是仓库时的缓存时长：之后可能 `git init`，不能永久否定 */
const NOT_A_REPO_TTL = 5_000

/** cwd -> { at, roots }，roots 为 null 表示这次没问到工作树 */
const cache = new Map()

/**
 * 解析 `git worktree list --porcelain`，返回工作树目录（含主检出）。
 *
 * `prunable` 的工作树目录已经被删掉，只剩 git 里的登记；同名目录后来可能被
 * 别的东西占用，这时再放行就等于让「仓库外的新目录」混进来，所以跳过。
 */
export function parseWorktreeList(output) {
  const roots = []
  let current = null
  let prunable = false
  const flush = () => {
    if (current && !prunable) roots.push(current)
    current = null
    prunable = false
  }
  for (const line of String(output ?? '').split('\n')) {
    if (!line.trim()) {
      flush()
      continue
    }
    if (line.startsWith('worktree ')) {
      flush()
      current = line.slice('worktree '.length).trim() || null
      continue
    }
    if (line.startsWith('prunable')) prunable = true
  }
  flush()
  return roots
}

function defaultRunGit(cwd, args) {
  return new Promise((resolvePromise) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: GIT_TIMEOUT,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
      },
      (error, stdout) => resolvePromise(error ? null : String(stdout ?? ''))
    )
  })
}

function realOrSelf(path) {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** target 是否等于 root 或位于其下（按路径分段，不按字符串前缀） */
export function isInsideDir(root, target) {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * 读取 cwd 所属仓库的全部工作树目录（真实路径）。
 * 不是仓库、git 不可用时返回空数组，调用方按原来的单根限制处理。
 */
export async function readWorktreeRoots(cwd, options = {}) {
  if (!cwd) return []
  const runGit = options.runGit ?? defaultRunGit
  const output = await runGit(resolve(cwd), ['worktree', 'list', '--porcelain'])
  if (!output) return []
  return [...new Set(parseWorktreeList(output).map(realOrSelf))]
}

/**
 * 目标是否落在同一仓库的某个工作树里。
 *
 * 缓存只用于快速放行：命中就直接返回，不必每点一个文件都 fork 一次 git。
 * 未命中时总是重新问 git，这样刚 `git worktree add` 出来的目录立刻就能预览，
 * 不会因为缓存还留着旧列表而被拒绝。
 */
export async function isInsideWorktree(cwd, target, options = {}) {
  if (!cwd || !target) return false
  const realTarget = realOrSelf(resolve(target))
  const matches = (roots) => roots.some((root) => isInsideDir(root, realTarget))

  const now = options.now ?? Date.now()
  const known = cache.get(cwd)
  if (known) {
    if (known.roots && matches(known.roots)) return true
    // 不是仓库的结论很快可能过时（`git init`、`worktree add`），只短暂记住
    if (!known.roots && now - known.at < (options.notARepoTtl ?? NOT_A_REPO_TTL)) return false
  }

  const roots = await readWorktreeRoots(cwd, options)
  cache.set(cwd, { at: now, roots: roots.length > 0 ? roots : null })
  return matches(roots)
}

/** 清空缓存：切换工作区或新建工作树后，旧列表没有复用价值 */
export function resetWorktreeRootCache() {
  cache.clear()
}

/**
 * 这个路径能不能在文件面板里预览：工作区内，或同一仓库的其它工作树内。
 * 调用方传真实路径（已经过 realpath），符号链接因此不会被当成区内。
 */
export async function isPreviewablePath(cwd, target, options = {}) {
  if (!cwd || !target) return false
  const root = realOrSelf(resolve(cwd))
  const real = realOrSelf(resolve(target))
  if (isInsideDir(root, real)) return true
  return isInsideWorktree(cwd, real, options)
}
