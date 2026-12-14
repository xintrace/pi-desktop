import assert from 'node:assert/strict'
import test from 'node:test'
import {
  channelHoldsSession,
  channelSessionKey,
  channelsOf,
  pickRecyclableChannels,
  planSessionChannel,
  resolveActiveChannel
} from '../src/renderer/src/lib/session-channel.ts'

const WS = '/repo/app'

function slice(workspace, file, streaming = false) {
  return { workspace, session: file === null ? null : { file, id: file }, streaming }
}

test('a session already on a channel reuses it instead of opening a new host', () => {
  const file = '/repo/app/a.jsonl'
  const slices = { [WS]: slice(WS, file, true) }
  const plan = planSessionChannel(WS, file, slices, {}, () => {
    throw new Error('must not allocate when the session is already open')
  })
  assert.equal(plan.channel, WS)
  assert.equal(plan.created, false)
  // 复用通道时如实报告它还在跑，调用方据此显示运行态而不是假装结束
  assert.equal(plan.running, true)
})

test('a different session in the same workspace gets its own channel', () => {
  const slices = { [WS]: slice(WS, '/repo/app/a.jsonl', true) }
  const plan = planSessionChannel(WS, '/repo/app/b.jsonl', slices, {}, () => `${WS}\u0000ch1`)
  assert.equal(plan.channel, `${WS}\u0000ch1`)
  assert.equal(plan.created, true)
  assert.equal(plan.running, false)
})

test('the session map wins over scanning slices', () => {
  const file = '/repo/app/b.jsonl'
  const slices = { [WS]: slice(WS, '/repo/app/a.jsonl'), [`${WS}\u0000ch2`]: slice(WS, file) }
  const plan = planSessionChannel(
    WS,
    file,
    slices,
    { [channelSessionKey(WS, file)]: `${WS}\u0000ch2` },
    () => 'nope'
  )
  assert.equal(plan.channel, `${WS}\u0000ch2`)
  assert.equal(plan.created, false)
})

test('a stale mapping falls back to a fresh channel', () => {
  const file = '/repo/app/c.jsonl'
  const plan = planSessionChannel(WS, file, {}, { [channelSessionKey(WS, file)]: 'gone' }, () => 'new')
  assert.equal(plan.channel, 'new')
  assert.equal(plan.created, true)
})

test('a mapping whose channel now holds another session opens a fresh channel', () => {
  // 分支、导入、归档重开都会让同一个 host 换到另一个会话文件上，
  // 映射却还指着它。这时复用就会「点了没反应」，必须重新开一条。
  const wanted = '/repo/app/a.jsonl'
  const slices = { [WS]: slice(WS, '/repo/app/fork.jsonl') }
  const mapping = { [channelSessionKey(WS, wanted)]: WS }
  let allocated = 0
  const plan = planSessionChannel(WS, wanted, slices, mapping, () => {
    allocated += 1
    return `${WS}\u0000ch1`
  })
  assert.equal(plan.created, true)
  assert.equal(plan.channel, `${WS}\u0000ch1`)
  assert.equal(allocated, 1)
})

test('a channel that already claimed the session is reused while it loads', () => {
  // 会话快照还没回来时靠 pendingOpenFile 认领，连点同一个会话不能各开一条 host
  const file = '/repo/app/a.jsonl'
  const slices = { [WS]: { workspace: WS, session: null, streaming: false, pendingOpenFile: file } }
  const plan = planSessionChannel(WS, file, slices, {}, () => {
    throw new Error('must reuse the channel that is already loading this session')
  })
  assert.equal(plan.channel, WS)
  assert.equal(plan.created, false)
})

test('a channel loading a different session is not mistaken for the wanted one', () => {
  const slices = {
    [WS]: { workspace: WS, session: null, streaming: false, pendingOpenFile: '/repo/app/other.jsonl' }
  }
  const plan = planSessionChannel(WS, '/repo/app/a.jsonl', slices, {}, () => `${WS}\u0000ch2`)
  assert.equal(plan.created, true)
  assert.equal(plan.channel, `${WS}\u0000ch2`)
})

test('holding check compares the session file, not just the channel', () => {
  assert.equal(channelHoldsSession(slice(WS, '/repo/app/a.jsonl'), '/repo/app/a.jsonl'), true)
  assert.equal(channelHoldsSession(slice(WS, '/repo/app/fork.jsonl'), '/repo/app/a.jsonl'), false)
  assert.equal(channelHoldsSession(slice(WS, null), '/repo/app/a.jsonl'), false)
  assert.equal(channelHoldsSession(undefined, '/repo/app/a.jsonl'), false)
  // 草稿通道还没有会话文件，认领字段是它唯一的身份
  assert.equal(
    channelHoldsSession({ workspace: WS, session: null, streaming: false, pendingOpenFile: '/repo/app/a.jsonl' }, '/repo/app/a.jsonl'),
    true
  )
})

test('channels are grouped by workspace, not by key', () => {
  const slices = {
    [WS]: slice(WS, '/repo/app/a.jsonl'),
    [`${WS}\u0000ch1`]: slice(WS, '/repo/app/b.jsonl'),
    '/other': slice('/other', '/other/x.jsonl')
  }
  assert.deepEqual(channelsOf(slices, WS), [WS, `${WS}\u0000ch1`])
  assert.deepEqual(channelsOf(slices, '/other'), ['/other'])
})

test('active channel prefers the pinned one and falls back to the first', () => {
  const slices = {
    [WS]: slice(WS, '/repo/app/a.jsonl'),
    [`${WS}\u0000ch1`]: slice(WS, '/repo/app/b.jsonl')
  }
  assert.equal(resolveActiveChannel(slices, {}, WS), WS)
  assert.equal(resolveActiveChannel(slices, { [WS]: `${WS}\u0000ch1` }, WS), `${WS}\u0000ch1`)
  // 指向一条已经不存在的通道时不能把界面留在空白
  assert.equal(resolveActiveChannel(slices, { [WS]: 'gone' }, WS), WS)
  assert.equal(resolveActiveChannel(slices, {}, null), null)
})

test('recycling never touches the current or a running channel', () => {
  const slices = {
    [WS]: slice(WS, '/repo/app/a.jsonl', true),
    [`${WS}\u0000ch1`]: slice(WS, '/repo/app/b.jsonl'),
    [`${WS}\u0000ch2`]: slice(WS, '/repo/app/c.jsonl'),
    [`${WS}\u0000ch3`]: slice(WS, '/repo/app/d.jsonl')
  }
  // 4 条通道、上限 2：当前是 ch1，a 还在跑，这两条必须留下；
  // 剩下的 ch2/ch3 都要回收，按最久未用排序
  const drop = pickRecyclableChannels(
    slices,
    WS,
    `${WS}\u0000ch1`,
    { [`${WS}\u0000ch2`]: 20, [`${WS}\u0000ch3`]: 10 },
    2
  )
  assert.deepEqual(drop, [`${WS}\u0000ch3`, `${WS}\u0000ch2`])
  assert.equal(drop.includes(WS), false, 'a running channel must survive')
  assert.equal(drop.includes(`${WS}\u0000ch1`), false, 'the current channel must survive')

  // 上限 3 时只差一条：回收最久没用的那条，正在跑的和当前的不算
  assert.deepEqual(
    pickRecyclableChannels(slices, WS, `${WS}\u0000ch1`, { [`${WS}\u0000ch2`]: 20, [`${WS}\u0000ch3`]: 10 }, 3),
    [`${WS}\u0000ch3`]
  )
})

test('recycling is a no-op while within the limit', () => {
  const slices = { [WS]: slice(WS, '/repo/app/a.jsonl') }
  assert.deepEqual(pickRecyclableChannels(slices, WS, WS, {}, 6), [])
})
