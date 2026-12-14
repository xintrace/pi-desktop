import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ignoredPaths, markIgnored } from '../src/agent-host/git-ignore.mjs'
import { diffScans, scanWorkspace } from '../src/agent-host/artifact-scan.mjs'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pi-ignore-'))
  execFileSync('git', ['init', '-q', '.'], { cwd: root })
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

/** 写一个文件，必要时先建目录；返回绝对路径 */
function put(root, path, body = 'x') {
  const full = join(root, path)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, body)
  return full
}

test('build output and logs that .gitignore excludes are reported as ignored', async () => {
  const { root, cleanup } = fixture()
  try {
    put(root, '.gitignore', 'out/\n*.log\n.DS_Store\n')
    const out = put(root, 'out/main/index.js')
    const log = put(root, 'run.log')
    const store = put(root, '.DS_Store')
    const source = put(root, 'src/app.ts')

    const ignored = await ignoredPaths(root, [out, log, store, source])
    assert.deepEqual([...ignored].sort(), [store, log, out].sort())
  } finally {
    cleanup()
  }
})

test('nested .gitignore rules and negations follow git itself', async () => {
  const { root, cleanup } = fixture()
  try {
    put(root, '.gitignore', '*.tmp\n')
    put(root, 'deep/.gitignore', '*.log\n!keep.log\n')
    const tmp = put(root, 'deep/a.tmp')
    const log = put(root, 'deep/b.log')
    const kept = put(root, 'deep/keep.log')

    const ignored = await ignoredPaths(root, [tmp, log, kept])
    assert.deepEqual([...ignored].sort(), [log, tmp].sort())
  } finally {
    cleanup()
  }
})

test('a tracked file stays visible even when a rule matches its name', async () => {
  const { root, cleanup } = fixture()
  try {
    put(root, '.gitignore', '*.log\n')
    const forced = put(root, 'forced.log')
    execFileSync('git', ['add', '-f', 'forced.log'], { cwd: root })
    const untracked = put(root, 'untracked.log')

    const ignored = await ignoredPaths(root, [forced, untracked])
    assert.deepEqual([...ignored], [untracked], 'check-ignore skips indexed files')
  } finally {
    cleanup()
  }
})

test('folders outside the workspace and non-repositories are left alone', async () => {
  const { root, cleanup } = fixture()
  try {
    put(root, '.gitignore', '*.log\n')
    const inside = put(root, 'inside.log')
    const outside = join(tmpdir(), 'pi-ignore-outside.log')
    const ignored = await ignoredPaths(root, [inside, outside])
    assert.deepEqual([...ignored], [inside])

    // 非仓库：没有规则可用，一个都不该判定为忽略
    const plain = mkdtempSync(join(tmpdir(), 'pi-plain-'))
    try {
      const file = join(plain, 'anything.log')
      writeFileSync(file, 'x')
      assert.deepEqual([...await ignoredPaths(plain, [file])], [])
    } finally {
      rmSync(plain, { recursive: true, force: true })
    }
  } finally {
    cleanup()
  }
})

test('scan results separate what was produced from what actually changed', async () => {
  const { root, cleanup } = fixture()
  try {
    put(root, '.gitignore', 'reports/\n')
    const before = scanWorkspace(root)
    put(root, 'reports/bundle.js', 'built')
    put(root, 'src/feature.ts', 'export {}')

    const produced = diffScans(before, scanWorkspace(root)).map((change) => ({
      ...change,
      path: join(root, change.path)
    }))
    assert.equal(produced.length, 2, 'the scan sees both files')

    // 两个都是产物：被忽略的那个也要留着，只是打上标记
    const marked = await markIgnored(root, produced)
    assert.equal(marked.length, 2, '被忽略的产物仍然保留')
    assert.deepEqual(
      marked.map((change) => [change.path.replace(`${root}/`, ''), !!change.ignored]),
      [
        ['reports/bundle.js', true],
        ['src/feature.ts', false]
      ]
    )
    // 「变更文件」只统计没有标记的那些
    assert.deepEqual(
      marked.filter((change) => !change.ignored).map((change) => change.path),
      [join(root, 'src/feature.ts')]
    )
  } finally {
    cleanup()
  }
})

test('markIgnored keeps the order and returns the input untouched when nothing matches', async () => {
  const { root, cleanup } = fixture()
  try {
    put(root, '.gitignore', '*.log\n')
    const files = [
      { path: put(root, 'b.log'), status: 'added' },
      { path: put(root, 'src/b.ts'), status: 'modified' },
      { path: put(root, 'a.log'), status: 'modified' },
      { path: put(root, 'src/a.ts'), status: 'added' }
    ]
    const marked = await markIgnored(root, files)
    assert.deepEqual(
      marked.map((file) => [file.path, !!file.ignored]),
      [
        [files[0].path, true],
        [files[1].path, false],
        [files[2].path, true],
        [files[3].path, false]
      ]
    )

    // 空数组与没有命中时都原样返回，调用方不必担心结构被复制
    assert.deepEqual(await markIgnored(root, []), [])
    const clean = [{ path: put(root, 'src/clean.ts') }]
    assert.equal(await markIgnored(root, clean), clean)
  } finally {
    cleanup()
  }
})
