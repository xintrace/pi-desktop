import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { listDirectories } from '../src/main/directory-browse.ts'

function withTree(build) {
  const root = mkdtempSync(join(tmpdir(), 'pi-browse-'))
  build(root)
  return root
}

test('lists only directories and puts hidden ones last', () => {
  const root = withTree((dir) => {
    mkdirSync(join(dir, 'zeta'))
    mkdirSync(join(dir, 'alpha'))
    mkdirSync(join(dir, '.hidden'))
    mkdirSync(join(dir, 'nested', 'deeper'), { recursive: true })
  })
  try {
    const listing = listDirectories({ path: root, workspace: null, recentWorkspaces: [], home: root })
    assert.equal(listing.ok, true)
    assert.deepEqual(
      listing.entries.map((item) => item.name),
      ['alpha', 'nested', 'zeta', '.hidden']
    )
    // 每一项都必须是可直接点进去的绝对路径
    for (const entry of listing.entries) assert.ok(entry.path.startsWith(root))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('falls back to the workspace, then the home directory', () => {
  const root = withTree((dir) => {
    mkdirSync(join(dir, 'workspace'))
    mkdirSync(join(dir, 'home'))
  })
  try {
    const workspace = join(root, 'workspace')
    const home = join(root, 'home')
    assert.equal(listDirectories({ workspace, recentWorkspaces: [], home }).path, workspace)
    assert.equal(listDirectories({ workspace: null, recentWorkspaces: [], home }).path, home)
    // 显式给的路径优先于两者
    assert.equal(listDirectories({ path: home, workspace, recentWorkspaces: [], home }).path, home)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('reports a readable error instead of throwing on a missing directory', () => {
  const missing = join(tmpdir(), 'pi-browse-does-not-exist-xyz')
  const listing = listDirectories({ path: missing, workspace: null, recentWorkspaces: [] })
  assert.equal(listing.ok, false)
  assert.match(listing.error, /目录不存在/)
})

test('places drop duplicates and keep only existing directories', () => {
  const root = withTree((dir) => {
    mkdirSync(join(dir, 'one'))
    mkdirSync(join(dir, 'two'))
  })
  try {
    const one = join(root, 'one')
    const two = join(root, 'two')
    const gone = join(root, 'gone')
    const listing = listDirectories({
      path: root,
      workspace: null,
      // 同一个项目重复出现、以及已经被删掉的项目都不能留在快捷入口里
      recentWorkspaces: [one, one, two, gone],
      home: root
    })
    assert.equal(listing.ok, true)
    const paths = listing.places.map((place) => place.path)
    assert.deepEqual(paths, [root, one, two])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
