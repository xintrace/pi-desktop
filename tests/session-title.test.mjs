import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildTitleRequest,
  normalizeSessionTitle,
  pickTitleMessages,
  readSessionTitleMessages,
  titleFromResponse
} from '../src/agent-host/session-title.mjs'

const entry = (role, text) =>
  JSON.stringify({
    type: 'message',
    id: 'x',
    timestamp: '2026-12-16T02:00:00.000Z',
    message: { role, content: [{ type: 'text', text }] }
  })

test('only user and assistant text is treated as conversation', () => {
  const lines = [
    JSON.stringify({ type: 'session', version: 3, id: 's1', cwd: '/tmp' }),
    JSON.stringify({ type: 'model_change', id: 'm1', provider: 'magpie', modelId: 'auto' }),
    entry('system', 'You are a coding assistant.'),
    entry('user', '增加智能重命名功能'),
    JSON.stringify({
      type: 'message',
      id: 'a1',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: '先看 Sidebar。' },
          { type: 'toolCall', id: 't1', name: 'read', arguments: { path: '/tmp/secret.ts' } }
        ]
      }
    }),
    '{"type":"message","id":"broken"'
  ]
  const messages = readSessionTitleMessages(lines)
  assert.deepEqual(
    messages.map((item) => item.role),
    ['user', 'assistant']
  )
  assert.equal(messages[0].text, '增加智能重命名功能')
  // 工具调用参数不能进标题请求，否则路径会被模型复述成标题
  assert.ok(!messages[1].text.includes('/tmp/secret.ts'))
  assert.equal(messages[1].text, '先看 Sidebar。')
})

test('multiline and whitespace-heavy messages collapse into one line each', () => {
  const messages = readSessionTitleMessages([entry('user', '第一行\n\n  第二行   带空格  ')])
  assert.deepEqual(messages, [{ role: 'user', text: '第一行 第二行 带空格' }])
})

test('long conversations keep the opening goal and the latest state', () => {
  const list = Array.from({ length: 10 }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    text: `message-${index}`
  }))
  const picked = pickTitleMessages(list, { maxMessages: 4, maxChars: 100 })
  assert.deepEqual(
    picked.map((item) => item.text),
    ['message-0', 'message-1', 'message-8', 'message-9']
  )
})

test('each excerpt is clipped so the request stays small', () => {
  const picked = pickTitleMessages([{ role: 'user', text: 'x'.repeat(500) }], { maxChars: 20 })
  assert.equal(picked[0].text.length, 21)
  assert.ok(picked[0].text.endsWith('…'))
})

test('title request carries the rules and the excerpt', () => {
  const { systemPrompt, userPrompt } = buildTitleRequest([{ role: 'user', text: '修复登录报错' }])
  assert.ok(systemPrompt.includes('one short session title'))
  assert.ok(userPrompt.includes('修复登录报错'))
  assert.ok(userPrompt.includes('<conversation>'))
})

test('normalization strips markdown, prefixes, quotes and trailing punctuation', () => {
  assert.equal(normalizeSessionTitle('**标题：智能重命名会话**'), '智能重命名会话')
  assert.equal(normalizeSessionTitle('1. 「修复登录失败」'), '修复登录失败')
  assert.equal(normalizeSessionTitle('## Fix login bug.'), 'Fix login bug')
  assert.equal(normalizeSessionTitle('`session-title` 模块'), 'session-title 模块')
})

test('only the first meaningful line becomes the title', () => {
  assert.equal(normalizeSessionTitle('\n\n会话标题：归档恢复\n多余解释'), '归档恢复')
})

test('generic titles are rejected instead of written to the sidebar', () => {
  for (const value of ['新会话', '未命名会话', 'Title', 'chat', '   ', '。']) {
    assert.equal(normalizeSessionTitle(value), '', value)
  }
})

test('over-long titles are truncated by script, not by bytes', () => {
  const cjk = normalizeSessionTitle('一'.repeat(40))
  assert.equal(cjk.length, 24)
  const latin = normalizeSessionTitle(Array.from({ length: 30 }, (_, i) => `word${i}`).join(' '))
  assert.ok(latin.length <= 64, latin)
  assert.ok(!latin.endsWith(' '), latin)
})

test('failed or empty responses yield no title', () => {
  assert.equal(titleFromResponse(null), null)
  assert.equal(titleFromResponse({ stopReason: 'error', content: [] }), null)
  assert.equal(titleFromResponse({ stopReason: 'aborted', content: [] }), null)
  assert.equal(titleFromResponse({ stopReason: 'done', content: [] }), null)
  assert.equal(
    titleFromResponse({ stopReason: 'done', content: [{ type: 'text', text: '重构审批队列' }] }),
    '重构审批队列'
  )
})
