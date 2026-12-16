import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_FILES_PER_ADD,
  planRefFiles,
  realPathOf,
  uniqueLabel
} from '../src/renderer/src/lib/refs.ts'

const image = (path, name = 'shot.png') => ({
  path,
  name,
  size: 1024,
  kind: 'image',
  mimeType: 'image/png',
  dataUrl: `data:image/png;base64,${path || 'x'}`
})

test('real paths are deduped, pathless images never are', () => {
  const first = planRefFiles([], [image(''), image('')])
  assert.equal(first.added.length, 2, '两张没有路径的截图都要留下')
  assert.notEqual(first.added[0].id, first.added[1].id)
  // 同名照片自动编号，卡片上能分辨
  assert.deepEqual(
    first.added.map((ref) => ref.label),
    ['shot.png', 'shot 2.png']
  )

  const again = planRefFiles(first.added, [image('')])
  assert.equal(again.added.length, 1, '再粘一张新截图仍然要进引用')

  const local = planRefFiles([], [image('/tmp/a.png'), image('/tmp/a.png')])
  assert.equal(local.added.length, 1, '同一个磁盘文件重复添加要跳过')
  assert.equal(local.skipped, 1)

  const both = planRefFiles(local.added, [image('/tmp/a.png')])
  assert.equal(both.added.length, 0)
  assert.equal(both.skipped, 1)
})

test('pathless references do not collide when they share a seed', () => {
  const plan = planRefFiles([], [image(''), image('')], { seed: () => 'same' })
  assert.equal(plan.added.length, 1)
  assert.equal(plan.skipped, 1)
})

test('one batch is capped so a huge drop cannot flood the composer', () => {
  const many = Array.from({ length: MAX_FILES_PER_ADD + 5 }, () => image(''))
  assert.equal(planRefFiles([], many).added.length, MAX_FILES_PER_ADD)
})

test('refs keep their payload and errors', () => {
  const [ref] = planRefFiles([], [
    { path: '/tmp/a.txt', name: 'a.txt', size: 12, kind: 'text', content: 'hello' }
  ]).added
  assert.equal(ref.kind, 'file')
  assert.equal(ref.path, '/tmp/a.txt')
  assert.equal(ref.content, 'hello')

  const [broken] = planRefFiles([], [
    { path: '/tmp/big.png', name: 'big.png', size: 1, kind: 'image', error: '图片超过 8 MB，请先压缩' }
  ]).added
  assert.equal(broken.error, '图片超过 8 MB，请先压缩')
})

test('only absolute disk paths count as identity', () => {
  assert.equal(realPathOf('/Users/tester/a.png'), '/Users/tester/a.png')
  assert.equal(realPathOf('C:\\dev\\a.png'), 'C:\\dev\\a.png')
  assert.equal(realPathOf('a.png'), '')
  assert.equal(realPathOf('clipboard'), '')
  assert.equal(realPathOf(undefined), '')
})

test('label numbering keeps the extension', () => {
  const taken = new Set(['poster.png', 'poster 2.png'])
  assert.equal(uniqueLabel('poster.png', taken), 'poster 3.png')
  assert.equal(uniqueLabel('new.png', taken), 'new.png')
  assert.equal(uniqueLabel('readme', new Set(['readme'])), 'readme 2')
})

test('mime falls back to the extension when the browser sends none', async () => {
  const { mimeOfFileName } = await import('../src/renderer/src/lib/refs.ts')
  assert.equal(mimeOfFileName('shot.PNG'), 'image/png')
  assert.equal(mimeOfFileName('a.jpeg'), 'image/jpeg')
  assert.equal(mimeOfFileName('notes.txt'), '')
  assert.equal(mimeOfFileName('noext'), '')
})
