import assert from 'node:assert/strict'
import test from 'node:test'
import { splitNotice } from '../src/renderer/src/lib/notice.ts'

const CHILD_NOTICE =
  'Workflow child completed: **coder**\nWorkflow run: 8cbdce30-052e-4fe0-abfa-f0f71dcfa888\n' +
  'Child run: 6d7434c0-1e99-4908-91cb-a73f2daea85a\n' +
  'Output: /Users/ligudian/.pi/agent/sessions/--Users-ligudian-kk-code-bi-service--/subagent-artifacts/6d7434c0-1e99-4908-91cb-a73f2daea85a_worker_output.md\n' +
  'Status: workflow still running'

test('a multi-line subagent notice keeps its first line as the title', () => {
  const parts = splitNotice(CHILD_NOTICE)
  assert.equal(parts.title, 'Workflow child completed: **coder**')
  assert.ok(parts.body.startsWith('Workflow run: 8cbdce30'))
  // 四五行运行信息直接看全就够，不必再点一次展开
  assert.equal(parts.foldable, false)
})

test('a long workflow receipt is folded by default', () => {
  const receipt = `子代理完成：Workflow receipt\n${'Node instances: id、workflow_process_instance_id、workflow_definition_id\n'.repeat(20)}`
  const parts = splitNotice(receipt)
  assert.equal(parts.title, '子代理完成：Workflow receipt')
  assert.equal(parts.foldable, true)
})

test('a short one-line notice stays a single readable line', () => {
  const parts = splitNotice('已登录 MCP 服务 demo')
  assert.equal(parts.title, '')
  assert.equal(parts.body, '已登录 MCP 服务 demo')
  assert.equal(parts.foldable, false)
})

test('a short body next to a title is not folded', () => {
  const parts = splitNotice('子代理完成：2 个\n成功 2')
  assert.equal(parts.title, '子代理完成：2 个')
  assert.equal(parts.body, '成功 2')
  assert.equal(parts.foldable, false)
})

test('a notice whose first line is itself huge keeps everything in the body', () => {
  const huge = 'Workflow receipt: ' + 'x'.repeat(400)
  const parts = splitNotice(huge)
  assert.equal(parts.title, '')
  assert.equal(parts.body, huge)
  assert.equal(parts.foldable, true)
})

test('leading blank lines do not eat the title', () => {
  const parts = splitNotice('\n\n 子代理完成：1 个\n成功 1')
  assert.equal(parts.title, '子代理完成：1 个')
  assert.equal(parts.body, '成功 1')
})

test('an empty notice degrades to nothing', () => {
  assert.deepEqual(splitNotice(''), { title: '', body: '', foldable: false })
  assert.deepEqual(splitNotice('   \n  '), { title: '', body: '', foldable: false })
})
