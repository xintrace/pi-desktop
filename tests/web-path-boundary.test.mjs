import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { insideAnyRoot, isInsideRoot } from '../src/web/path-boundary.ts'

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'pi-path-boundary-'))
  const workspace = join(root, 'workspace')
  mkdirSync(join(workspace, 'src'), { recursive: true })
  writeFileSync(join(workspace, 'src', 'app.ts'), 'export {}\n')
  const outside = join(root, 'elsewhere')
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'notes.md'), '# notes\n')
  return { root, workspace, outside }
}

test('isInsideRoot accepts the root itself and its children only', () => {
  assert.equal(isInsideRoot('/repo/app', '/repo/app'), true)
  assert.equal(isInsideRoot('/repo/app/src/a.ts', '/repo/app'), true)
  // 只按字符串前缀比较会把 app-extra 也算进来
  assert.equal(isInsideRoot('/repo/app-extra/a.ts', '/repo/app'), false)
  assert.equal(isInsideRoot('/repo/other/a.ts', '/repo/app'), false)
  assert.equal(isInsideRoot('', '/repo/app'), false)
})

test('insideAnyRoot ignores empty root entries', () => {
  const { workspace } = sandbox()
  const roots = [null, undefined, '', workspace]
  assert.equal(insideAnyRoot(join(workspace, 'src', 'app.ts'), roots), true)
  assert.equal(insideAnyRoot('/Users/someone/else.md', roots), false)
})

test('insideAnyRoot follows symlinks pointing outside the root', () => {
  const { workspace, outside } = sandbox()
  const link = join(workspace, 'linked-notes.md')
  try {
    symlinkSync(join(outside, 'notes.md'), link)
  } catch {
    // 某些文件系统（容器里的临时目录）不允许建软链，跳过这条即可
    return
  }
  // 字面路径看起来在区内
  assert.equal(isInsideRoot(link, workspace), true)
  // 真实路径在区外：不允许仅凭字面路径放行
  assert.equal(insideAnyRoot(link, [workspace]), false)
})

test('insideAnyRoot still matches when the root itself is a symlink', () => {
  const { root, workspace } = sandbox()
  const alias = join(root, 'workspace-alias')
  try {
    symlinkSync(workspace, alias)
  } catch {
    return
  }
  // 用户把软链路径存成了工作区，真实路径与它不同，两侧都要比
  assert.equal(insideAnyRoot(join(workspace, 'src', 'app.ts'), [alias]), true)
})

test('insideAnyRoot accepts paths that do not exist yet under a root', () => {
  const { workspace } = sandbox()
  assert.equal(insideAnyRoot(join(workspace, 'draft', 'not-created.html'), [workspace]), true)
  assert.equal(insideAnyRoot(join(workspace, '..', 'escaped.html'), [workspace]), false)
})

test('insideAnyRoot rejects a candidate outside every root', () => {
  const { workspace, outside } = sandbox()
  assert.equal(insideAnyRoot(join(outside, 'notes.md'), [workspace]), false)
  assert.equal(insideAnyRoot(join(outside, 'notes.md'), [workspace, outside]), true)
})
