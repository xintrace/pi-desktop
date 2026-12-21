import assert from 'node:assert/strict'
import test from 'node:test'
import {
  channelHoldsSession,
  channelSessionKey,
  channelsOf,
  createOpenIntents,
  findLiveChannelForSession,
  findSessionChannel,
  pickRecyclableChannels,
  planChannelAdoption,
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

// ---------------------------------------------------------------- 刷新后接管通道

function live(channel, workspace, sessionFile, streaming = false) {
  return { channel, workspace, sessionFile, streaming }
}

test('a refresh adopts the channel that still holds the last session', () => {
  // 刷新只丢了页面的内存状态，服务器上的 host 还在跑这个会话。
  // 不接回它就会在主通道再开一个 host，同一份会话文件被两个进程各开一遍。
  const file = '/repo/app/a.jsonl'
  const plan = planChannelAdoption(WS, file, [
    live(`${WS}\u0000ch1`, WS, file, true),
    live(`${WS}\u0000ch2`, WS, '/repo/app/b.jsonl')
  ])
  assert.equal(plan.channel, `${WS}\u0000ch1`)
  assert.equal(plan.alive, true)
})

test('a session whose round already ended is still adopted', () => {
  // 刷新时刚好这一轮跑完：会话仍然要接回原通道，
  // 而不是只看「正在跑」另开一个 host 把上下文重读一遍。
  const file = '/repo/app/a.jsonl'
  const plan = planChannelAdoption(WS, file, [live(`${WS}\u0000ch1`, WS, file, false)])
  assert.equal(plan.channel, `${WS}\u0000ch1`)
  assert.equal(plan.alive, true)
})

test('without a matching file a running draft channel still wins', () => {
  // 草稿会话还没落盘：lastSessionFile 指不到任何通道，但那一轮正在生成，
  // 接错通道就会让用户以为回复停了。
  const plan = planChannelAdoption(WS, '/repo/app/gone.jsonl', [
    live(`${WS}\u0000ch1`, WS, '/repo/app/old.jsonl'),
    live(`${WS}\u0000ch2`, WS, null, true)
  ])
  assert.equal(plan.channel, `${WS}\u0000ch2`)
  assert.equal(plan.alive, true)
})

test('a channel running someone else session is not hijacked', () => {
  // 那条通道在跑另一个已落盘的会话，多半是别的标签页或手机端在用；
  // 本条页面切过去就是把别人的视图抢了，应当老实新开一个。
  const plan = planChannelAdoption(WS, '/repo/app/mine.jsonl', [
    live(`${WS}\u0000ch1`, WS, '/repo/app/theirs.jsonl', true)
  ])
  assert.equal(plan.channel, WS)
  assert.equal(plan.alive, false)
})

test('another workspace channels are never adopted', () => {
  const plan = planChannelAdoption(WS, '/repo/app/a.jsonl', [
    live('/other', '/other', '/other/a.jsonl', true)
  ])
  assert.equal(plan.channel, WS)
  assert.equal(plan.alive, false, 'must fall back to opening the primary channel')
})

test('an empty live list falls back to the primary channel', () => {
  const plan = planChannelAdoption(WS, '/repo/app/a.jsonl', [])
  assert.equal(plan.channel, WS)
  assert.equal(plan.alive, false)
})

test('a lone idle channel holding the last session is adopted', () => {
  // 最常见的情形：刷新时这一轮早就跑完了（没有 streaming），
  // 靠 lastSessionFile 仍能认出原来那条通道。
  const file = '/repo/app/a.jsonl'
  const plan = planChannelAdoption(WS, file, [live(`${WS}\u0000ch1`, WS, file)])
  assert.equal(plan.channel, `${WS}\u0000ch1`)
  assert.equal(plan.alive, true)
})

test('a lone channel with no session at all is not adopted', () => {
  // 空通道里没有任何会话，接它等于让用户看到一片空白，应当正常新开
  const plan = planChannelAdoption(WS, null, [live(`${WS}\u0000ch1`, WS, null)])
  assert.equal(plan.channel, WS)
  assert.equal(plan.alive, false)
})

test('two running drafts are ambiguous and fall back to the primary channel', () => {
  // 两条草稿都在跑：分不清哪条是本页面的，宁可新开也不要猜错
  const plan = planChannelAdoption(WS, null, [
    live(`${WS}\u0000ch1`, WS, null, true),
    live(`${WS}\u0000ch2`, WS, null, true)
  ])
  assert.equal(plan.channel, WS)
  assert.equal(plan.alive, false)
})

// ---------------------------------------------------------------- 切换项目/点会话前认领宿主通道

test('without a known last file, channels all holding one session are adopted', () => {
  // 刷新后 settings 还没给出上次文件，但宿主上多条通道都装着同一个会话：
  // 不接回就会为同一会话再开一份 host。
  const file = '/repo/app/a.jsonl'
  const plan = planChannelAdoption(WS, null, [
    live(`${WS}\u0000ch2`, WS, file),
    live(`${WS}\u0000ch5`, WS, file, true)
  ])
  assert.equal(plan.channel, `${WS}\u0000ch5`)
  assert.equal(plan.alive, true)
})

test('without a known last file, diffusion of idle sessions is ambiguous', () => {
  // 多条空闲通道装着不同会话，分不清用户要看哪条：不劫持，正常新开
  const plan = planChannelAdoption(WS, null, [
    live(`${WS}\u0000ch1`, WS, '/repo/app/a.jsonl'),
    live(`${WS}\u0000ch2`, WS, '/repo/app/b.jsonl')
  ])
  assert.equal(plan.channel, WS)
  assert.equal(plan.alive, false)
})

test('without a known last file, a single running session channel is adopted', () => {
  // 切回一个之前没在本页面加载过的项目：只有一条通道在跑，接回它就不会抢错
  const plan = planChannelAdoption(WS, null, [
    live(`${WS}\u0000ch1`, WS, '/repo/app/a.jsonl'),
    live(`${WS}\u0000ch2`, WS, '/repo/app/b.jsonl', true)
  ])
  assert.equal(plan.channel, `${WS}\u0000ch2`)
  assert.equal(plan.alive, true)
})

test('findLiveChannelForSession prefers the running channel holding the file', () => {
  const file = '/repo/app/a.jsonl'
  const live1 = live(`${WS}\u0000ch2`, WS, file, false)
  const live2 = live(`${WS}\u0000ch3`, WS, file, true)
  assert.equal(findLiveChannelForSession(WS, file, [live1, live2]), live2)
  assert.equal(findLiveChannelForSession(WS, file, [live1]), live1)
  assert.equal(findLiveChannelForSession(WS, '/repo/app/b.jsonl', [live1]), null)
  assert.equal(findLiveChannelForSession('/other', file, [live1]), null)
})

test('findSessionChannel only looks at local slices without allocating', () => {
  const file = '/repo/app/a.jsonl'
  const slices = { [WS]: slice(WS, '/repo/app/other.jsonl') }
  assert.equal(findSessionChannel(WS, file, slices, {}), null)
  // 映射命中但通道已经换到别的会话：不能认
  assert.equal(
    findSessionChannel(WS, file, slices, { [channelSessionKey(WS, file)]: WS }),
    null
  )
  // 切片里带着 pendingOpenFile 占位：认领中，不新开
  const loading = {
    [`${WS}\u0000ch1`]: { workspace: WS, session: null, streaming: false, pendingOpenFile: file }
  }
  assert.equal(findSessionChannel(WS, file, loading, {}), `${WS}\u0000ch1`)
})

test('only the latest click in a workspace may finish opening', () => {
  // 两次点击都要等宿主通道清单：先点的那次回来时不能把后点的顶掉，
  // 后点的那次也不能因为「当前通道已经变了」而放弃——否则最后一次点击没反应。
  const intents = createOpenIntents()
  const first = intents.begin(WS)
  const second = intents.begin(WS)
  assert.equal(intents.isLatest(WS, first), false)
  assert.equal(intents.isLatest(WS, second), true)
  // 别的项目不受影响
  const other = intents.begin('/repo/other')
  assert.equal(intents.isLatest('/repo/other', other), true)
  assert.equal(intents.isLatest(WS, second), true)
})
