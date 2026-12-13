import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  acceptsCommands,
  channelFrom,
  isScratchWorkspace,
  resolveChannel,
  routeCommand
} from '../src/main/command-routing.ts'

const SCRATCH = join(tmpdir(), 'pi-routing-spec', '.pi', 'desktop-workspace')
const REAL_WORKSPACE = '/repo/app'

/** 真实目录用一张固定表模拟，测试就不必依赖磁盘 */
function context() {
  return {
    scratchPath: SCRATCH,
    exists: (path) => path === REAL_WORKSPACE
  }
}

test('resolves the default channel to the workspace itself', () => {
  assert.equal(resolveChannel(REAL_WORKSPACE, undefined), REAL_WORKSPACE)
  assert.equal(resolveChannel(REAL_WORKSPACE, null), REAL_WORKSPACE)
  assert.equal(resolveChannel(REAL_WORKSPACE, ''), REAL_WORKSPACE)
  // 纯空白不能算一条独立通道，否则会凭空多出一个 host
  assert.equal(resolveChannel(REAL_WORKSPACE, '   '), REAL_WORKSPACE)
  assert.equal(resolveChannel(REAL_WORKSPACE, 42), REAL_WORKSPACE)
  assert.equal(resolveChannel(REAL_WORKSPACE, `${REAL_WORKSPACE}\u0000ch1`), `${REAL_WORKSPACE}\u0000ch1`)
})

test('channelFrom rejects blanks but keeps real channel keys', () => {
  assert.equal(channelFrom(undefined), null)
  assert.equal(channelFrom(''), null)
  assert.equal(channelFrom('  '), null)
  assert.equal(channelFrom(7), null)
  assert.equal(channelFrom(`${REAL_WORKSPACE}\u0000ch2`), `${REAL_WORKSPACE}\u0000ch2`)
})

test('the built-in scratch workspace is not a project', () => {
  assert.equal(isScratchWorkspace('', context()), false)
  assert.equal(isScratchWorkspace(REAL_WORKSPACE, context()), false)
  assert.equal(isScratchWorkspace(SCRATCH, context()), true)
  // 带尾斜杠也要认出来，客户端拼路径时未必规整
  assert.equal(isScratchWorkspace(`${SCRATCH}/`, context()), true)
})

test('commands are accepted for the scratch workspace even before it exists', () => {
  // 草稿目录不在 exists 里：用户刚删掉它时仍然要能重新开会话
  assert.equal(acceptsCommands(SCRATCH, context()), true)
  assert.equal(acceptsCommands(REAL_WORKSPACE, context()), true)
  assert.equal(acceptsCommands('/definitely/not/a/directory/here', context()), false)
  assert.equal(acceptsCommands('', context()), false)
})

test('routing keeps the channel that selects a session', () => {
  const result = routeCommand(
    {
      workspace: REAL_WORKSPACE,
      channel: `${REAL_WORKSPACE}\u0000ch1`,
      command: { type: 'new-session', cwd: REAL_WORKSPACE }
    },
    context()
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.routed.channel, `${REAL_WORKSPACE}\u0000ch1`)
  assert.equal(result.routed.workspace, REAL_WORKSPACE)
})

test('routing falls back to the primary channel only when none is given', () => {
  const result = routeCommand({ workspace: REAL_WORKSPACE, command: { type: 'list-sessions' } }, context())
  assert.equal(result.ok, true)
  if (!result.ok) return
  // 丢掉 channel 会让命令落到主通道，新通道就永远收不到事件
  assert.equal(result.routed.channel, REAL_WORKSPACE)
})

test('routing separates malformed envelopes from missing workspaces', () => {
  const ctx = context()
  assert.deepEqual(routeCommand(null, ctx), { ok: false, reason: 'invalid' })
  assert.deepEqual(routeCommand({}, ctx), { ok: false, reason: 'invalid' })
  assert.deepEqual(routeCommand({ workspace: REAL_WORKSPACE }, ctx), { ok: false, reason: 'invalid' })
  assert.deepEqual(
    routeCommand({ workspace: '/definitely/not/a/directory/here', command: { type: 'list-sessions' } }, ctx),
    { ok: false, reason: 'missing-workspace' }
  )
  // 草稿目录属于合法落点，绝不能报成「工作区不存在」
  assert.equal(
    routeCommand({ workspace: SCRATCH, command: { type: 'new-session', cwd: SCRATCH } }, ctx).ok,
    true
  )
})
