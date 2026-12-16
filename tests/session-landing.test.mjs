import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isScratchLanding,
  normalizeLanding,
  resolveLanding,
  SCRATCH_WORKSPACE
} from '../src/shared/session-landing.ts'

const SCRATCH = '/Users/someone/.pi/desktop-workspace'
const PROJECT_A = '/repo/a'
const PROJECT_B = '/repo/b'

test('with no saved landing a new chat opens in the current project', () => {
  assert.equal(resolveLanding(null, SCRATCH, PROJECT_B), PROJECT_B)
  assert.equal(resolveLanding(undefined, SCRATCH, PROJECT_B), PROJECT_B)
  assert.equal(resolveLanding('', SCRATCH, PROJECT_B), PROJECT_B)
})

test('the sentinel opens a new chat in the built-in default workspace', () => {
  assert.equal(resolveLanding(SCRATCH_WORKSPACE, SCRATCH, PROJECT_B), SCRATCH)
  // 主进程还没回草稿目录路径时退回当前项目，而不是把会话开到空目录
  assert.equal(resolveLanding(SCRATCH_WORKSPACE, null, PROJECT_B), PROJECT_B)
})

test('a saved project path no longer overrides the project that is open', () => {
  // 历史设置里的落点可能钉在 A 上；用户已经在 B 里，就不该再跳回 A。
  // 读取时的收敛由 normalizeLanding 负责，这里确认它会把这个值丢掉。
  assert.equal(normalizeLanding(PROJECT_A, SCRATCH), null)
  assert.equal(normalizeLanding(SCRATCH_WORKSPACE, SCRATCH), SCRATCH_WORKSPACE)
  assert.equal(normalizeLanding(null, SCRATCH), null)
})

test('the scratch folder is recognized both as sentinel and as its real path', () => {
  assert.equal(isScratchLanding(SCRATCH_WORKSPACE, SCRATCH), true)
  assert.equal(isScratchLanding(SCRATCH, SCRATCH), true)
  assert.equal(isScratchLanding(PROJECT_A, SCRATCH), false)
  assert.equal(isScratchLanding(null, SCRATCH), false)
  assert.equal(isScratchLanding(SCRATCH_WORKSPACE, null), true)
})

test('switching to another project lands new chats there, not in the old pin', () => {
  // 场景复现：先停在默认工作区，再切到 B 并新建会话。
  let pin = normalizeLanding(SCRATCH_WORKSPACE, SCRATCH)
  assert.equal(resolveLanding(pin, SCRATCH, SCRATCH), SCRATCH)

  // 切到 B：落点随之回到「跟随当前项目」
  pin = normalizeLanding(PROJECT_B, SCRATCH)
  assert.equal(resolveLanding(pin, SCRATCH, PROJECT_B), PROJECT_B)

  // 再切到 A，依旧跟着当前项目，而不是回到 B
  pin = normalizeLanding(PROJECT_A, SCRATCH)
  assert.equal(resolveLanding(pin, SCRATCH, PROJECT_A), PROJECT_A)
})
