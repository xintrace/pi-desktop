import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import type {
  GitRepoInfo,
  ReviewFile,
  ReviewFileDiff,
  ReviewState,
  WorktreeResult
} from '../shared/protocol'
import {
  buildReviewFiles,
  flattenReviewFiles,
  mergeCounts,
  needsUntrackedPatch,
  parseNumstat,
  parseStatusEntries,
  parseWorktreePorcelain,
  type FileCounts,
  type ReviewWorktree
} from './review-scan'
import { getSettings } from './settings'

/** git 命令超时：仓库很大时 status 也可能慢，给足时间但不无限等待 */
const GIT_TIMEOUT = 15_000

const text = (zh: string, english: string): string =>
  getSettings().locale === 'en' ? english : zh

interface GitRun {
  ok: boolean
  stdout: string
  stderr: string
}

function runGit(cwd: string, args: string[]): Promise<GitRun> {
  return new Promise((resolvePromise) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: GIT_TIMEOUT,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
      },
      (error, stdout, stderr) => {
        resolvePromise({
          ok: !error,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? '') || (error ? String(error.message) : '')
        })
      }
    )
  })
}

function isDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

function firstLine(text: string): string {
  return text.trim().split('\n').filter(Boolean)[0] ?? ''
}

/** git 把进度信息也写到 stderr，取错误时要跳过 "Preparing worktree" 这类噪声 */
function errorLine(text: string): string {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const real = lines.find((line) => /^(fatal|error):/i.test(line))
  if (real) return real.replace(/^(fatal|error):\s*/i, '')
  const useful = lines.filter((line) => !/^(Preparing|HEAD is now|Note:|hint:)/i.test(line))
  return useful[0] ?? firstLine(text)
}

/** 读取项目目录的 git 状态；非仓库或 git 不可用时返回 repo=false */
export async function readGitInfo(path: string): Promise<GitRepoInfo> {
  const empty: GitRepoInfo = { repo: false, branch: null, branches: [] }
  if (!path || !isDirectory(path)) return { ...empty, error: text('目录不存在', 'Folder not found') }

  const inside = await runGit(path, ['rev-parse', '--is-inside-work-tree'])
  if (!inside.ok) {
    // 区分「不是仓库」和「git 不可用」：后者 stderr 里通常带 command not found / ENOENT
    const detail = `${inside.stderr}`.toLowerCase()
    if (detail.includes('not a git repository')) return empty
    if (detail.includes('enoent') || detail.includes('not found')) {
      return { ...empty, error: text('未找到 git 命令', 'git command not found') }
    }
    return empty
  }

  const rootResult = await runGit(path, ['rev-parse', '--show-toplevel'])
  const root = rootResult.ok ? rootResult.stdout.trim() : path

  const branchResult = await runGit(path, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const rawBranch = branchResult.ok ? branchResult.stdout.trim() : ''
  const branch = rawBranch && rawBranch !== 'HEAD' ? rawBranch : null

  const branchesResult = await runGit(path, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
  const branches = branchesResult.ok
    ? branchesResult.stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
    : []
  if (branch && !branches.includes(branch)) branches.unshift(branch)
  const statusResult = await runGit(path, ['status', '--porcelain'])
  const changedFiles = statusResult.ok
    ? statusResult.stdout.split('\n').filter((line) => line.trim()).length
    : undefined
  const upstreamResult = await runGit(path, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'])
  let ahead: number | undefined
  let behind: number | undefined
  if (upstreamResult.ok) {
    const [behindText, aheadText] = upstreamResult.stdout.trim().split(/\s+/)
    behind = Number.isFinite(Number(behindText)) ? Number(behindText) : undefined
    ahead = Number.isFinite(Number(aheadText)) ? Number(aheadText) : undefined
  }

  return {
    repo: true,
    branch,
    branches,
    root,
    worktree: existsSync(join(root, '.git')) && !statSync(join(root, '.git')).isDirectory(),
    dirty: changedFiles !== undefined ? changedFiles > 0 : undefined,
    changedFiles,
    ahead,
    behind
  }
}

/** 由仓库目录推导工作树目录：<仓库父目录>/<仓库名>-<分支安全名> */
function defaultWorktreePath(repo: string, branch: string): string {
  const safe = branch.replace(/[^\w.@-]+/g, '-').replace(/^-+|-+$/g, '') || 'worktree'
  const base = `${basename(repo)}-${safe}`
  const parent = dirname(repo)
  let candidate = join(parent, base)
  let index = 2
  while (existsSync(candidate)) {
    candidate = join(parent, `${base}-${index}`)
    index += 1
  }
  return candidate
}

/**
 * 为项目创建 git 工作树。
 * existing=true 时基于已有分支检出（分支已被其他工作树占用会失败并返回原因），
 * existing=false 时以 -b 新建分支。
 */export async function createWorktree(input: {
  repo: string
  branch: string
  existing: boolean
  target?: string
}): Promise<WorktreeResult> {
  const branch = input.branch.trim()
  if (!isDirectory(input.repo)) return { path: null, error: text('项目目录不存在', 'Project folder not found') }
  if (!branch) return { path: null, error: text('请选择或填写分支名', 'Pick or type a branch name') }

  const info = await readGitInfo(input.repo)
  if (!info.repo) return { path: null, error: info.error ?? text('不是 git 仓库', 'Not a git repository') }
  const repo = info.root ?? input.repo

  const target = input.target?.trim() ? resolve(input.target.trim()) : defaultWorktreePath(repo, branch)
  if (existsSync(target)) {
    return {
      path: null,
      branch,
      error: text(`目录已存在：${target}`, `Folder already exists: ${target}`)
    }
  }

  const args = input.existing
    ? ['worktree', 'add', target, branch]
    : ['worktree', 'add', '-b', branch, target]
  const result = await runGit(repo, args)
  if (!result.ok) {
    return { path: null, branch, error: errorLine(result.stderr) || text('创建失败', 'Create failed') }
  }
  return { path: target, branch }
}

/** 在项目目录里切换分支（仅工作树内有效，不创建新目录） */
export async function checkoutBranch(input: {
  repo: string
  branch: string
}): Promise<{ ok: boolean; error?: string }> {
  const branch = input.branch.trim()
  if (!isDirectory(input.repo)) {
    return { ok: false, error: text('项目目录不存在', 'Project folder not found') }
  }
  if (!branch) return { ok: false, error: text('请选择或填写分支名', 'Pick or type a branch name') }

  const info = await readGitInfo(input.repo)
  if (!info.repo) {
    return { ok: false, error: info.error ?? text('不是 git 仓库', 'Not a git repository') }
  }
  if (info.branch === branch) return { ok: true }

  const exists = info.branches.includes(branch)
  const args = exists ? ['checkout', branch] : ['checkout', '-b', branch]
  const result = await runGit(input.repo, args)
  if (!result.ok) {
    return { ok: false, error: errorLine(result.stderr) || text('切换分支失败', 'Failed to switch branch') }
  }
  return { ok: true }
}

function countPatchLines(patch: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1
  }
  return { additions, deletions }
}

function isBinaryPatch(patch: string): boolean {
  return /^(Binary files|GIT binary patch)/m.test(patch)
}

/** 校验相对路径没有越出仓库根目录 */
function insideRepo(root: string, path: string): boolean {
  const absolute = resolve(root, path)
  return absolute === root || absolute.startsWith(`${root}${sep}`)
}

/**
 * 同一仓库的全部工作树（含主检出）。
 *
 * 会话切出 worktree 之后，改动落在那个目录里，而会话工作区的 `git status`
 * 是干净的：只看一个目录，「变更」面板就是空的。这里把同一仓库的每个工作树
 * 都列出来，由调用方逐个读取。
 */
async function readWorktrees(root: string): Promise<ReviewWorktree[]> {
  const result = await runGit(root, ['worktree', 'list', '--porcelain'])
  if (!result.ok) return []
  return parseWorktreePorcelain(result.stdout)
}

/** 读一个工作树里的变更条目；读不到时返回空数组 */
async function readWorktreeFiles(worktree: ReviewWorktree): Promise<ReviewFile[]> {
  const status = await runGit(worktree.root, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all'
  ])
  if (!status.ok) return []

  const [unstagedStats, stagedStats] = await Promise.all([
    runGit(worktree.root, ['diff', '--numstat', '--no-renames', '--no-color']),
    runGit(worktree.root, ['diff', '--cached', '--numstat', '--no-renames', '--no-color'])
  ])
  const counts = new Map<string, FileCounts>()
  if (unstagedStats.ok) mergeCounts(counts, parseNumstat(unstagedStats.stdout))
  if (stagedStats.ok) mergeCounts(counts, parseNumstat(stagedStats.stdout))

  return buildReviewFiles(worktree, parseStatusEntries(status.stdout), counts)
}

/** 读取工作区的变更文件列表与暂存状态 */
export async function readReview(path: string): Promise<ReviewState> {
  const empty: ReviewState = { repo: false, root: null, branch: null, files: [], changedFiles: 0 }
  if (!path || !isDirectory(path)) {
    return { ...empty, error: text('目录不存在', 'Folder not found') }
  }
  const info = await readGitInfo(path)
  if (!info.repo) return { ...empty, error: info.error ?? text('不是 git 仓库', 'Not a git repository') }
  const root = info.root ?? path

  // 切出 worktree 之后改动不在会话工作区里：只看当前目录，「变更」会是空的。
  // 汇总同一仓库的每个工作树，主检出排在前面。
  const worktrees = await readWorktrees(root)
  const targets =
    worktrees.length > 0
      ? [
          ...worktrees.filter((item) => item.root === root),
          ...worktrees.filter((item) => item.root !== root)
        ]
      : [{ root, branch: info.branch }]

  const perWorktree = await Promise.all(
    targets.map(async (target) => ({
      target,
      files: await readWorktreeFiles(target)
    }))
  )
  const files = flattenReviewFiles(
    perWorktree.map((item) => item.files),
    root
  )

  return {
    repo: true,
    root,
    branch: info.branch,
    files,
    changedFiles: files.length,
    worktrees: targets.length
  }
}

/** 读取单个文件的暂存/未暂存 diff；未跟踪文件按空文件对比生成补丁 */
export async function readReviewFile(input: {
  repo: string
  path: string
  staged: boolean
  unstaged: boolean
}): Promise<ReviewFileDiff> {
  const path = input.path.trim()
  const base: ReviewFileDiff = {
    path,
    patch: '',
    stagedPatch: '',
    additions: 0,
    deletions: 0,
    binary: false
  }
  if (!path || path.startsWith('/') || path.includes('\u0000')) {
    return { ...base, error: text('路径无效', 'Invalid path') }
  }
  const info = await readGitInfo(input.repo)
  if (!info.repo) return { ...base, error: info.error ?? text('不是 git 仓库', 'Not a git repository') }
  const root = info.root ?? input.repo
  if (!insideRepo(root, path)) return { ...base, error: text('路径无效', 'Invalid path') }

  let patch = ''
  let stagedPatch = ''
  if (input.unstaged) {
    const unstaged = await runGit(root, ['diff', '--no-color', '--', path])
    patch = unstaged.stdout
    if (!patch.trim() && !input.staged) {
      // 空补丁只有「未跟踪」才需要按新增整份文件生成；
      // 已跟踪但没有差异的文件不能走这条路，否则会凭空显示成「新增」。
      const tracked = await runGit(root, ['ls-files', '--error-unmatch', '--', path])
      if (needsUntrackedPatch({ patch, staged: input.staged, tracked: tracked.ok })) {
        const untracked = await runGit(root, [
          'diff',
          '--no-index',
          '--no-color',
          '--',
          '/dev/null',
          path
        ])
        patch = untracked.stdout
      }
    }
  }
  if (input.staged) {
    const staged = await runGit(root, ['diff', '--cached', '--no-color', '--', path])
    stagedPatch = staged.stdout
  }

  const combined = `${patch}\n${stagedPatch}`
  const counts = countPatchLines(combined)
  return {
    ...base,
    patch,
    stagedPatch,
    additions: counts.additions,
    deletions: counts.deletions,
    binary: isBinaryPatch(combined)
  }
}

/** 暂存或取消暂存单个文件 */
export async function stageReviewFile(input: {
  repo: string
  path: string
  staged: boolean
}): Promise<{ ok: boolean; error?: string }> {
  const path = input.path.trim()
  if (!path || path.startsWith('/') || path.includes('\u0000')) {
    return { ok: false, error: text('路径无效', 'Invalid path') }
  }
  const info = await readGitInfo(input.repo)
  if (!info.repo) return { ok: false, error: info.error ?? text('不是 git 仓库', 'Not a git repository') }
  const root = info.root ?? input.repo
  if (!insideRepo(root, path)) return { ok: false, error: text('路径无效', 'Invalid path') }

  const args = input.staged
    ? ['restore', '--staged', '--', path]
    : ['add', '--', path]
  const result = await runGit(root, args)
  // 仓库还没有首个提交时 restore 找不到 HEAD，退回到从索引里移除
  if (input.staged && !result.ok && /HEAD|ambiguous argument/i.test(result.stderr)) {
    const fallback = await runGit(root, ['rm', '--cached', '--', path])
    if (fallback.ok) return { ok: true }
    return { ok: false, error: errorLine(fallback.stderr) || text('操作失败', 'Operation failed') }
  }
  if (!result.ok) {
    return { ok: false, error: errorLine(result.stderr) || text('操作失败', 'Operation failed') }
  }
  return { ok: true }
}
