import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  buildReviewFiles,
  flattenReviewFiles,
  mergeCounts,
  needsUntrackedPatch,
  parseNumstat,
  parseStatusEntries,
  parseWorktreePorcelain
} from '../src/main/review-scan.ts'

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  })
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pi-review-scan-'))
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  git(repo, ['init', '-q', '.'])
  git(repo, ['config', 'user.email', 'pi@example.com'])
  git(repo, ['config', 'user.name', 'pi'])
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-q', '-m', 'init'])
  const worktree = join(root, 'repo-feature')
  git(repo, ['worktree', 'add', '-q', '-b', 'feature/x', worktree])
  return {
    root,
    repo: realpathSync(repo),
    worktree: realpathSync(worktree),
    cleanup: () => rmSync(root, { recursive: true, force: true })
  }
}

/** 复刻 readReview 里「一个工作树 → 变更条目」这一步 */
function scanWorktree(worktree) {
  const status = git(worktree.root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  const counts = new Map()
  mergeCounts(counts, parseNumstat(git(worktree.root, ['diff', '--numstat', '--no-renames'])))
  mergeCounts(
    counts,
    parseNumstat(git(worktree.root, ['diff', '--cached', '--numstat', '--no-renames']))
  )
  return buildReviewFiles(worktree, parseStatusEntries(status), counts)
}

test('parseWorktreePorcelain reads root and branch, skipping prunable entries', () => {
  const output = [
    'worktree /repo/main',
    'HEAD 1111111111111111111111111111111111111111',
    'branch refs/heads/main',
    '',
    'worktree /repo/feature',
    'HEAD 2222222222222222222222222222222222222222',
    'branch refs/heads/feature/x',
    '',
    'worktree /repo/gone',
    'HEAD 3333333333333333333333333333333333333333',
    'branch refs/heads/gone',
    'prunable gitdir file points to non-existent location',
    ''
  ].join('\n')
  assert.deepEqual(parseWorktreePorcelain(output), [
    { root: '/repo/main', branch: 'main' },
    { root: '/repo/feature', branch: 'feature/x' }
  ])
  assert.deepEqual(parseWorktreePorcelain(''), [])
})

test('parseStatusEntries keeps rename source and untracked files', () => {
  const output = [' M a.txt', '?? new.txt', 'R  b.txt', 'old-b.txt', ''].join('\u0000')
  assert.deepEqual(parseStatusEntries(output), [
    { indexStatus: ' ', worktreeStatus: 'M', path: 'a.txt' },
    { indexStatus: '?', worktreeStatus: '?', path: 'new.txt' },
    { indexStatus: 'R', worktreeStatus: ' ', path: 'b.txt', previousPath: 'old-b.txt' }
  ])
})

test('changes in a sibling worktree show up while the main checkout is clean', () => {
  const { repo, worktree, cleanup } = fixture()
  try {
    // 改动只落在工作树里：主检出的 status 是空的
    writeFileSync(join(worktree, 'a.txt'), 'a changed\n')
    writeFileSync(join(worktree, 'new.txt'), 'new\n')
    assert.equal(git(repo, ['status', '--porcelain']).trim(), '')

    const main = { root: repo, branch: 'main' }
    const feature = { root: worktree, branch: 'feature/x' }
    const files = flattenReviewFiles(
      [scanWorktree(main), scanWorktree(feature)],
      repo
    )

    assert.deepEqual(
      files.map((file) => [file.path, file.root]),
      [
        ['a.txt', worktree],
        ['new.txt', worktree]
      ]
    )
    // 暂存/未暂存标记要能区分：a.txt 是改，new.txt 是新增未跟踪
    assert.equal(files[0].unstaged, true)
    assert.equal(files[1].worktreeStatus, '?')
    assert.ok(files[0].additions > 0, 'numstat 行数要带出来')
  } finally {
    cleanup()
  }
})

test('the same relative path in two worktrees stays two entries, main first', () => {
  const { repo, worktree, cleanup } = fixture()
  try {
    writeFileSync(join(repo, 'a.txt'), 'main change\n')
    writeFileSync(join(worktree, 'a.txt'), 'worktree change\n')
    const files = flattenReviewFiles(
      [
        scanWorktree({ root: repo, branch: 'main' }),
        scanWorktree({ root: worktree, branch: 'feature/x' })
      ],
      repo
    )
    assert.deepEqual(
      files.map((file) => [file.root, file.path]),
      [
        [repo, 'a.txt'],
        [worktree, 'a.txt']
      ]
    )
  } finally {
    cleanup()
  }
})

test('a folder that is not a repository contributes nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-review-plain-'))
  try {
    assert.deepEqual(parseWorktreePorcelain(''), [])
    assert.deepEqual(flattenReviewFiles([[]], root), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an empty patch is only treated as a new file when it is untracked', () => {
  // 未跟踪：需要按新增整份文件补一份补丁
  assert.equal(needsUntrackedPatch({ patch: '', staged: false, tracked: false }), true)
  // 已跟踪但没差异：不能补，否则没改过的文件会显示成「新增」
  assert.equal(needsUntrackedPatch({ patch: '', staged: false, tracked: true }), false)
  // 已有补丁：不需要兜底
  assert.equal(needsUntrackedPatch({ patch: 'diff --git a/x b/x\n', staged: false, tracked: false }), false)
  // 已暂存：暂存补丁另有来源
  assert.equal(needsUntrackedPatch({ patch: '', staged: true, tracked: false }), false)
})
