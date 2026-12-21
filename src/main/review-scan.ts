import type { ReviewFile } from '../shared/protocol'

/**
 * 「变更」面板的数据组装。
 *
 * 会话切出 worktree 之后，改动落在那个目录里，会话工作区自己的 `git status`
 * 是干净的：只读一个目录，面板就是空的。这里把同一仓库每个工作树的 status
 * 解析成条目再汇总，主进程只负责跑 git 命令。
 *
 * 单独成模块是为了能脱离 Electron 直接测：解析和组装都是纯函数。
 */

/** 一个工作树：目录 + 当前分支 */
export interface ReviewWorktree {
  root: string
  branch: string | null
}

export interface StatusEntry {
  indexStatus: string
  worktreeStatus: string
  path: string
  previousPath?: string
}

export interface FileCounts {
  additions: number
  deletions: number
}

/**
 * 解析 `git worktree list --porcelain`。
 *
 * `prunable` 的工作树目录已经被删掉，只剩 git 里的登记；同名目录后来可能被
 * 别的东西占用，这时再读它等于把仓库外的目录混进「变更」，所以跳过。
 */
export function parseWorktreePorcelain(output: string): ReviewWorktree[] {
  const entries: ReviewWorktree[] = []
  let current: ReviewWorktree | null = null
  let prunable = false
  const flush = (): void => {
    if (current && !prunable) entries.push(current)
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
      current = { root: line.slice('worktree '.length).trim(), branch: null }
      continue
    }
    if (line.startsWith('prunable')) {
      prunable = true
      continue
    }
    if (current && line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim()
      current.branch = ref.replace(/^refs\/heads\//, '') || null
    }
  }
  flush()
  return entries
}

/** 解析 `git status --porcelain=v1 -z`，重命名记录后面紧跟旧路径 */
export function parseStatusEntries(output: string): StatusEntry[] {
  const records = String(output ?? '').split('\u0000')
  const entries: StatusEntry[] = []
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    if (!record) continue
    const indexStatus = record[0] ?? ' '
    const worktreeStatus = record[1] ?? ' '
    const path = record.slice(3)
    if (!path) continue
    const renameOrCopy = /[RC]/.test(`${indexStatus}${worktreeStatus}`)
    const previousPath = renameOrCopy ? records[index + 1] || undefined : undefined
    if (previousPath) index += 1
    entries.push({ indexStatus, worktreeStatus, path, ...(previousPath ? { previousPath } : {}) })
  }
  return entries
}

/** numstat 的路径可能与 status 不完全一致，这里只用来补增删行数 */
export function parseNumstat(output: string): Map<string, FileCounts> {
  const counts = new Map<string, FileCounts>()
  for (const line of String(output ?? '').split('\n')) {
    const [addText, delText, ...pathParts] = line.split('\t')
    const path = pathParts.join('\t')
    if (!path) continue
    const additions = Number(addText)
    const deletions = Number(delText)
    counts.set(path, {
      additions: Number.isFinite(additions) ? additions : 0,
      deletions: Number.isFinite(deletions) ? deletions : 0
    })
  }
  return counts
}

/** 把同一个工作树的未暂存/已暂存行数并进一张表 */
export function mergeCounts(
  target: Map<string, FileCounts>,
  source: Map<string, FileCounts>
): void {
  for (const [path, counts] of source) {
    const current = target.get(path)
    if (!current) {
      target.set(path, { ...counts })
      continue
    }
    current.additions += counts.additions
    current.deletions += counts.deletions
  }
}

/** 一个工作树的 status 条目 → 「变更」面板里的文件 */
export function buildReviewFiles(
  worktree: ReviewWorktree,
  entries: StatusEntry[],
  counts: Map<string, FileCounts>
): ReviewFile[] {
  return entries.map((entry) => {
    const staged = entry.indexStatus !== ' ' && entry.indexStatus !== '?'
    const unstaged = entry.worktreeStatus !== ' ' || entry.indexStatus === '?'
    const countsForFile = counts.get(entry.path) ?? counts.get(entry.previousPath ?? '')
    return {
      path: entry.path,
      relativePath: entry.previousPath ? `${entry.previousPath} → ${entry.path}` : entry.path,
      root: worktree.root,
      branch: worktree.branch,
      indexStatus: entry.indexStatus,
      worktreeStatus: entry.worktreeStatus,
      additions: countsForFile?.additions ?? 0,
      deletions: countsForFile?.deletions ?? 0,
      binary: false,
      staged,
      unstaged
    }
  })
}

/**
 * 汇总多个工作树的变更，主检出排在最前面。
 * 主检出优先是因为它才是「当前项目」，别的工作树是附带的来源。
 */
export function flattenReviewFiles(groups: ReviewFile[][], mainRoot: string): ReviewFile[] {
  const main = groups.flatMap((files) => files.filter((file) => file.root === mainRoot))
  const others = groups.flatMap((files) => files.filter((file) => file.root !== mainRoot))
  return [...main, ...others]
}

/**
 * 未暂存 diff 为空时，要不要按「新增整份文件」补一份补丁。
 *
 * 只有未跟踪文件才需要：`git diff` 对它们永远输出空，得拿 `/dev/null` 对比。
 * 已跟踪但当前没有差异的文件不能走这条路——那会把一份没改过的文件显示成
 * 「新增」，切到别的工作树看同名文件时尤其容易踩到。
 */
export function needsUntrackedPatch(input: {
  patch: string
  staged: boolean
  tracked: boolean
}): boolean {
  return !input.patch.trim() && !input.staged && !input.tracked
}
