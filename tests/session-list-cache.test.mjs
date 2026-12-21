import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSessionListCache, readSessionSummary } from '../src/agent-host/session-list.mjs'

function message(role, text, timestamp) {
  return JSON.stringify({
    type: 'message',
    id: `${role}-${timestamp}`,
    timestamp: new Date(timestamp).toISOString(),
    message: { role, content: [{ type: 'text', text }], timestamp }
  })
}

function writeSession(file, lines) {
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
}

test('lists sessions from disk and reuses cached summaries', () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-session-list-'))
  const project = join(root, '--tmp-project--')
  mkdirSync(project, { recursive: true })
  const first = join(project, 'first.jsonl')
  const second = join(project, 'second.jsonl')
  const headerA = JSON.stringify({
    type: 'session',
    version: 3,
    id: 'a',
    cwd: '/tmp/project',
    timestamp: '2026-12-20T10:00:00.000Z'
  })
  const headerB = JSON.stringify({
    type: 'session',
    version: 3,
    id: 'b',
    cwd: '/tmp/project',
    timestamp: '2026-12-20T09:00:00.000Z',
    parentSession: first
  })
  writeSession(first, [
    headerA,
    JSON.stringify({ type: 'session_info', id: 'i1', name: '  修复登录  ' }),
    message('user', '第一个问题', Date.parse('2026-12-20T10:01:00.000Z')),
    message('assistant', '回答', Date.parse('2026-12-20T10:02:00.000Z')),
    '{not json'
  ])
  writeSession(second, [
    headerB,
    message('user', '分支问题', Date.parse('2026-12-20T09:01:00.000Z'))
  ])
  writeFileSync(join(project, 'broken.jsonl'), '{"type":"not-session"}\n', 'utf8')
  utimesSync(first, new Date('2026-12-20T10:05:00.000Z'), new Date('2026-12-20T10:05:00.000Z'))
  utimesSync(second, new Date('2026-12-20T10:10:00.000Z'), new Date('2026-12-20T10:10:00.000Z'))

  try {
    const cache = createSessionListCache()
    const sessions = cache.list(root)
    assert.equal(sessions.length, 2)
    const a = sessions.find((item) => item.id === 'a')
    const b = sessions.find((item) => item.id === 'b')
    assert.equal(a.name, '修复登录')
    assert.equal(a.firstMessage, '第一个问题')
    assert.equal(a.messageCount, 2)
    assert.equal(a.cwd, '/tmp/project')
    assert.equal(a.created, Date.parse('2026-12-20T10:00:00.000Z'))
    assert.equal(a.modified, Date.parse('2026-12-20T10:02:00.000Z'))
    // 分支会话复制了旧消息，但文件写入时间更晚，排在最前面
    assert.equal(b.modified, Date.parse('2026-12-20T10:10:00.000Z'))
    assert.equal(sessions[0].id, 'b')

    const again = cache.list(root)
    assert.equal(again.find((item) => item.id === 'a'), a)
    // 损坏文件也缓存成「无摘要」，下次列表不再重读
    assert.equal(cache.size, 3)

    // 文件变化后摘要失效并重新解析
    writeSession(first, [
      headerA,
      JSON.stringify({ type: 'session_info', id: 'i1', name: '修复登录' }),
      message('user', '第一个问题', Date.parse('2026-12-20T10:01:00.000Z')),
      message('assistant', '回答', Date.parse('2026-12-20T10:02:00.000Z')),
      message('user', '第二个问题', Date.parse('2026-12-20T10:03:00.000Z'))
    ])
    const updated = cache.list(root).find((item) => item.id === 'a')
    assert.equal(updated.messageCount, 3)
    assert.equal(updated.modified, Date.parse('2026-12-20T10:03:00.000Z'))

    unlinkSync(second)
    const afterDelete = cache.list(root)
    assert.deepEqual(afterDelete.map((item) => item.id), ['a'])
    assert.equal(cache.size, 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readSessionSummary tolerates empty and missing headers', () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-session-summary-'))
  try {
    const empty = join(root, 'empty.jsonl')
    writeFileSync(empty, '', 'utf8')
    const summary = readSessionSummary(empty)
    assert.equal(summary.header, null)
    assert.equal(summary.messageCount, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
