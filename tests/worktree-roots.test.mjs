import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  isInsideDir,
  isInsideWorktree,
  isPreviewablePath,
  parseWorktreeList,
  readWorktreeRoots,
  resetWorktreeRootCache
} from '../src/agent-host/worktree-roots.mjs'

function git(cwd, args) {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  })
}

/** 建一个仓库，并额外切出一个工作树 */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pi-worktree-'))
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  git(repo, ['init', '-q', '.'])
  git(repo, ['config', 'user.email', 'pi@example.com'])
  git(repo, ['config', 'user.name', 'pi'])
  writeFileSync(join(repo, 'README.md'), '# repo\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-q', '-m', 'init'])
  const worktree = join(root, 'repo-feature')
  git(repo, ['worktree', 'add', '-q', '-b', 'feature/x', worktree])
  writeFileSync(join(worktree, 'feature.txt'), 'feature\n')
  return {
    root,
    repo: realpathSync(repo),
    worktree: realpathSync(worktree),
    cleanup: () => rmSync(root, { recursive: true, force: true })
  }
}

test('parseWorktreeList reads every worktree path', () => {
  const output = [
    'worktree /repo/main',
    'HEAD 1111111111111111111111111111111111111111',
    'branch refs/heads/main',
    '',
    'worktree /repo/feature',
    'HEAD 2222222222222222222222222222222222222222',
    'branch refs/heads/feature/x',
    '',
    ''
  ].join('\n')
  assert.deepEqual(parseWorktreeList(output), ['/repo/main', '/repo/feature'])
  assert.deepEqual(parseWorktreeList(''), [])
})

test('parseWorktreeList skips prunable worktrees whose folder is gone', () => {
  const output = [
    'worktree /repo/main',
    'HEAD 1111111111111111111111111111111111111111',
    'branch refs/heads/main',
    '',
    'worktree /repo/gone',
    'HEAD 2222222222222222222222222222222222222222',
    'branch refs/heads/gone',
    'prunable gitdir file points to non-existent location',
    ''
  ].join('\n')
  assert.deepEqual(parseWorktreeList(output), ['/repo/main'])
})

test('isInsideDir compares path segments, not string prefixes', () => {
  assert.equal(isInsideDir('/repo/app', '/repo/app'), true)
  assert.equal(isInsideDir('/repo/app', '/repo/app/src/a.ts'), true)
  assert.equal(isInsideDir('/repo/app', '/repo/app-extra/a.ts'), false)
  assert.equal(isInsideDir('/repo/app', '/repo/other/a.ts'), false)
})

test('sibling worktrees of the same repository are readable', async () => {
  const { repo, worktree, cleanup } = fixture()
  try {
    resetWorktreeRootCache()
    const roots = await readWorktreeRoots(repo)
    assert.ok(roots.includes(repo), 'main checkout must be listed')
    assert.ok(roots.includes(worktree), 'linked worktree must be listed')

    // 从工作树里开会话：主检出里的文件同样属于这个仓库
    assert.equal(await isInsideWorktree(worktree, join(repo, 'README.md')), true)
    assert.equal(await isInsideWorktree(worktree, join(worktree, 'feature.txt')), true)
  } finally {
    cleanup()
  }
})

test('a freshly created worktree is readable even when the cache is stale', async () => {
  const { root, repo, cleanup } = fixture()
  try {
    resetWorktreeRootCache()
    assert.equal(await isInsideWorktree(repo, join(repo, 'README.md')), true)
    // 缓存里还没有这条新工作树：未命中必须再问一次 git，而不是直接拒绝
    const later = join(root, 'repo-later')
    git(repo, ['worktree', 'add', '-q', '-b', 'feature/later', later])
    writeFileSync(join(later, 'later.txt'), 'later\n')
    assert.equal(await isInsideWorktree(repo, join(later, 'later.txt')), true)
  } finally {
    cleanup()
  }
})

test('paths outside the repository are still rejected', async () => {
  const { root, repo, cleanup } = fixture()
  try {
    resetWorktreeRootCache()
    const outside = join(root, 'elsewhere')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'notes.md'), '# notes\n')
    assert.equal(await isInsideWorktree(repo, join(outside, 'notes.md')), false)
    assert.equal(await isPreviewablePath(repo, join(outside, 'notes.md')), false)
  } finally {
    cleanup()
  }
})

test('preview allows the workspace and its sibling worktrees only', async () => {
  const { root, repo, worktree, cleanup } = fixture()
  try {
    resetWorktreeRootCache()
    assert.equal(await isPreviewablePath(repo, join(repo, 'README.md')), true)
    // 会话开在工作树里，主检出与工作树两个方向都要能预览
    assert.equal(await isPreviewablePath(worktree, join(repo, 'README.md')), true)
    assert.equal(await isPreviewablePath(repo, join(worktree, 'feature.txt')), true)
    assert.equal(await isPreviewablePath(repo, join(root, 'nope.txt')), false)
  } finally {
    cleanup()
  }
})

test('a directory that is not a git repository allows nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-worktree-plain-'))
  try {
    resetWorktreeRootCache()
    const file = join(root, 'a.txt')
    writeFileSync(file, 'a\n')
    assert.deepEqual(await readWorktreeRoots(root), [])
    assert.equal(await isInsideWorktree(root, file), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
