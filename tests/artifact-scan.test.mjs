import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  diffScans,
  isBinaryArtifact,
  isNoiseArtifactPath,
  scanWorkspace
} from '../src/agent-host/artifact-scan.mjs'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pi-artifacts-'))
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('scan picks up files a script produced but ignores dependencies', () => {
  const { root, cleanup } = fixture()
  try {
    mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true })
    writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), 'x')
    const before = scanWorkspace(root)
    assert.equal(before.size, 0, 'node_modules must not be tracked')

    // 模拟脚本生成 Excel：内容不参与判断，只靠 stat
    writeFileSync(join(root, 'report.xlsx'), 'binary-ish')
    const after = scanWorkspace(root)
    const changes = diffScans(before, after)
    assert.deepEqual(
      changes.map((c) => [c.path, c.status]),
      [['report.xlsx', 'added']]
    )
  } finally {
    cleanup()
  }
})

test('a changed file is reported even without a text diff', () => {
  const { root, cleanup } = fixture()
  try {
    const file = join(root, 'data.bin')
    writeFileSync(file, 'aaa')
    const before = scanWorkspace(root)
    writeFileSync(file, 'aaaa-bbbb')
    const changes = diffScans(before, scanWorkspace(root))
    assert.equal(changes.length, 1)
    assert.equal(changes[0].status, 'modified')
    assert.equal(changes[0].size, 9)
  } finally {
    cleanup()
  }
})

test('untouched files are not reported', () => {
  const { root, cleanup } = fixture()
  try {
    writeFileSync(join(root, 'stable.txt'), 'same')
    const before = scanWorkspace(root)
    assert.deepEqual(diffScans(before, scanWorkspace(root)), [])
  } finally {
    cleanup()
  }
})

test('binary document types are recognized', () => {
  assert.equal(isBinaryArtifact('/tmp/report.xlsx'), true)
  assert.equal(isBinaryArtifact('/tmp/slides.PDF'), true)
  assert.equal(isBinaryArtifact('/tmp/notes.md'), false)
  assert.equal(isBinaryArtifact('/tmp/app.ts'), false)
})

/** 带一次提交的 git fixture：`onlyChanged` 依赖 HEAD 才能判定「脏」 */
function repoFixture() {
  const root = mkdtempSync(join(tmpdir(), 'pi-artifacts-git-'))
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, stdio: 'ignore', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  git('init', '-q', '.')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  return { root, git, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('a touched file with identical content is not reported as an artifact', () => {
  const { root, cleanup } = fixture()
  try {
    const file = join(root, 'stable.ts')
    writeFileSync(file, 'export const a = 1\n')
    const before = scanWorkspace(root)
    // touch：mtime 变了但内容没变，旧实现会把它当成改动
    const later = new Date(Date.now() + 5_000)
    utimesSync(file, later, later)
    const changes = diffScans(before, scanWorkspace(root))
    assert.deepEqual(changes, [], 'mtime-only changes must not count as artifacts')
  } finally {
    cleanup()
  }
})

test('content changes are still reported when mtime is preserved', () => {
  const { root, cleanup } = fixture()
  try {
    const file = join(root, 'data.bin')
    writeFileSync(file, 'aaaa')
    const before = scanWorkspace(root)
    writeFileSync(file, 'bbbb')
    assert.equal(diffScans(before, scanWorkspace(root)).length, 1)
  } finally {
    cleanup()
  }
})

test('dependency and cache paths are treated as noise', () => {
  // 依赖目录出现在任意层级
  assert.equal(isNoiseArtifactPath('vendor/pkg/index.php'), true)
  assert.equal(isNoiseArtifactPath('web/node_modules/x/index.js'), true)
  assert.equal(isNoiseArtifactPath('runtime/.php-accessor/meta/a.json'), true)
  // 根目录的构建输出与系统垃圾文件
  assert.equal(isNoiseArtifactPath('out/main/index.js'), true)
  assert.equal(isNoiseArtifactPath('.DS_Store'), true)
  // 同名但属于源码的路径要保留
  assert.equal(isNoiseArtifactPath('app/runtime.ts'), false)
  assert.equal(isNoiseArtifactPath('src/build/resolve.ts'), false)
  assert.equal(isNoiseArtifactPath('app/Application/Service/Auth.php'), false)
})

test('onlyChanged ignores content a branch switch moved in', () => {
  const { root, git, cleanup } = repoFixture()
  try {
    writeFileSync(join(root, 'one.txt'), 'one\n')
    writeFileSync(join(root, 'two.txt'), 'two\n')
    git('add', '.')
    git('commit', '-qm', 'init')

    // 模拟本次会话的产出：工作区里真的改了一个文件
    writeFileSync(join(root, 'one.txt'), 'one changed\n')
    const before = scanWorkspace(root)

    // 模拟 git switch 把另一个分支的内容搬进来：内容变了，但工作区相对 HEAD 是干净的
    writeFileSync(join(root, 'two.txt'), 'two from another branch\n')
    git('add', 'two.txt')
    git('commit', '-qm', 'another branch')

    const after = scanWorkspace(root, { onlyChanged: true })
    assert.deepEqual(
      [...after.keys()],
      ['one.txt'],
      '只有相对 HEAD 仍然脏掉的 one.txt 进入收尾快照'
    )
    assert.deepEqual(
      diffScans(before, after).map((change) => change.path),
      [],
      '改前基线里 one.txt 已经是新内容，所以这一轮并没有新的产出'
    )
  } finally {
    cleanup()
  }
})

test('onlyChanged still sees a new file that .gitignore excludes', () => {
  const { root, git, cleanup } = repoFixture()
  try {
    writeFileSync(join(root, '.gitignore'), 'reports/\n')
    writeFileSync(join(root, 'tracked.txt'), 'x')
    git('add', '.')
    git('commit', '-qm', 'init')

    const before = scanWorkspace(root)
    mkdirSync(join(root, 'reports'))
    writeFileSync(join(root, 'reports', 'summary.xlsx'), 'binary-ish')
    const changes = diffScans(before, scanWorkspace(root, { onlyChanged: true }))
    assert.deepEqual(
      changes.map((change) => [change.path, change.status]),
      [['reports/summary.xlsx', 'added']]
    )
  } finally {
    cleanup()
  }
})

test('a truncated scan never invents new files', () => {
  const before = new Map()
  const after = new Map([['a.ts', { size: 1, mtimeMs: 1, hash: 'x' }]])
  after.truncated = true
  assert.deepEqual(diffScans(before, after), [], 'truncated snapshots must not report additions')
})

test('a workspace that is a repository subdirectory reports its own relative paths', () => {
  const { root, git, cleanup } = repoFixture()
  try {
    mkdirSync(join(root, 'app'))
    writeFileSync(join(root, 'app', 'inside.ts'), 'one\n')
    writeFileSync(join(root, 'outside.ts'), 'one\n')
    git('add', '.')
    git('commit', '-qm', 'init')

    const before = scanWorkspace(join(root, 'app'))
    writeFileSync(join(root, 'app', 'inside.ts'), 'inside changed\n')
    writeFileSync(join(root, 'outside.ts'), 'outside changed\n')

    const changes = diffScans(before, scanWorkspace(join(root, 'app'), { onlyChanged: true }))
    assert.deepEqual(
      changes.map((change) => [change.path, change.status]),
      [['inside.ts', 'modified']],
      '工作区是仓库子目录时，只报子目录里的改动，路径也相对工作区'
    )
  } finally {
    cleanup()
  }
})
