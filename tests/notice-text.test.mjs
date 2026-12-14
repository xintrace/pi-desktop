import assert from 'node:assert/strict'
import test from 'node:test'
import { cleanCustomNotice } from '../src/agent-host/notice-text.mjs'

const zh = (value) => value

test('markdown emphasis is dropped so the notice reads as plain text', () => {
  const text = cleanCustomNotice(
    'Workflow child completed: **coder**\nWorkflow run: 8cbdce30\nStatus: workflow still running',
    zh
  )
  assert.ok(!text.includes('**'), text)
  assert.equal(text.split('\n')[0], '子代理完成：coder')
})

test('internal instructions stop the notice instead of being shown to the user', () => {
  const text = cleanCustomNotice(
    'Background task completed: **workflow**\nWorkflow completed with 2 child run(s).\n\n' +
      'Retention-managed async directory: /var/folders/vy/tmp\n' +
      'Session file: /Users/me/session.jsonl\n' +
      'Parent action: resume the task.',
    zh
  )
  assert.ok(text.includes('工作流已完成，共 2 个子运行。'), text)
  assert.ok(!text.includes('var/folders'), text)
  assert.ok(!text.includes('Session file'), text)
  assert.ok(!text.includes('Parent action'), text)
})

test('long temp paths are shortened but keep enough tail to identify the file', () => {
  const path =
    '/var/folders/vy/mff69pvx7bx8b7w8chphybgc0000gn/T/pi-subagents-uid-501/async-subagent-runs/8cbdce30/workflow-receipt.json'
  const text = cleanCustomNotice(`Workflow receipt: ${path}`, zh)
  assert.equal(text, '回执：…/8cbdce30/workflow-receipt.json')
})

test('short paths are left untouched', () => {
  const text = cleanCustomNotice('Output: /tmp/run/output.md', zh)
  assert.equal(text, '产物：/tmp/run/output.md')
})

test('english locale gets english labels', () => {
  const en = (_, english) => english
  const text = cleanCustomNotice('Workflow child completed: **tests**\nStatus: workflow still running', en)
  assert.equal(text.split('\n')[0], 'Subagent finished: tests')
  assert.ok(text.includes('workflow still running'), text)
})

test('backticks and URLs are not mangled', () => {
  const text = cleanCustomNotice(
    'Workflow run: 123e4567\n\n结论：`McpToolSchemaConfig.php:205` 见 https://example.com/a_b',
    zh
  )
  assert.ok(text.includes('`McpToolSchemaConfig.php:205`'), text)
  assert.ok(text.includes('https://example.com/a_b'), text)
})

test('empty input stays empty', () => {
  assert.equal(cleanCustomNotice('', zh), '')
  assert.equal(cleanCustomNotice('   \n\n  ', zh), '')
})
