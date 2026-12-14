import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  controlSubagentRun,
  listSubagentRuns,
  readSubagentRun,
  startSubagentWatcher
} from '../src/main/subagents.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pi-subagents-test-'))
  const agentDir = join(root, 'agent')
  const workspace = join(root, 'workspace')
  const sessionDir = join(agentDir, 'sessions', 'project')
  const sessionFile = join(sessionDir, 'session-1.jsonl')
  const tempRoot = join(root, 'temp-root')
  mkdirSync(sessionDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  const asyncDir = join(tempRoot, 'async-subagent-runs', 'run-1')
  mkdirSync(asyncDir, { recursive: true })
  return { root, agentDir, workspace, sessionFile, tempRoot, asyncDir }
}

function writeStatus(asyncDir, patch = {}) {
  writeFileSync(
    join(asyncDir, 'status.json'),
    JSON.stringify({
      runId: 'run-1',
      sessionId: 'session-file',
      cwd: '/tmp/workspace',
      state: 'running',
      startedAt: 1000,
      lastUpdate: 2000,
      currentStep: 0,
      steps: [{ agent: 'worker', description: 'do the thing', status: 'running' }],
      totalTokens: 123,
      totalCost: 0.01,
      turnCount: 2,
      ...patch
    })
  )
}

test('live pi-subagents status is merged with final artifacts', async (t) => {
  const f = fixture()
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR
  const previousTempRoot = process.env.PI_SUBAGENTS_TEMP_ROOT
  process.env.PI_CODING_AGENT_DIR = f.agentDir
  process.env.PI_SUBAGENTS_TEMP_ROOT = f.tempRoot
  t.after(() => {
    process.env.PI_CODING_AGENT_DIR = previousAgentDir
    process.env.PI_SUBAGENTS_TEMP_ROOT = previousTempRoot
    rmSync(f.root, { recursive: true, force: true })
  })

  writeStatus(f.asyncDir, {
    sessionId: f.sessionFile,
    cwd: f.workspace
  })
  writeFileSync(join(f.asyncDir, 'output-1.log'), 'live output\n')

  const running = listSubagentRuns({
    sessionFile: f.sessionFile,
    sessionId: 'session-1'
  })
  assert.equal(running.length, 1)
  assert.equal(running[0].runId, 'run-1')
  assert.equal(running[0].status, 'running')
  assert.equal(running[0].live, true)
  assert.equal(running[0].agent, 'worker')
  assert.equal(running[0].task, 'do the thing')
  assert.equal(running[0].totalTokens, 123)
  assert.equal(running[0].currentStep, 0)
  assert.equal(running[0].stepCount, 1)

  const liveDetail = readSubagentRun({
    sessionFile: f.sessionFile,
    sessionId: 'session-1',
    runId: 'run-1',
    agent: 'worker'
  })
  assert.equal(liveDetail?.output, 'live output\n')
})

test('watcher emits when status.json changes', async (t) => {
  const f = fixture()
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR
  const previousTempRoot = process.env.PI_SUBAGENTS_TEMP_ROOT
  process.env.PI_CODING_AGENT_DIR = f.agentDir
  process.env.PI_SUBAGENTS_TEMP_ROOT = f.tempRoot
  t.after(() => {
    process.env.PI_CODING_AGENT_DIR = previousAgentDir
    process.env.PI_SUBAGENTS_TEMP_ROOT = previousTempRoot
    rmSync(f.root, { recursive: true, force: true })
  })

  const updates = []
  const stop = startSubagentWatcher((update) => updates.push(update))
  t.after(() => stop())

  writeStatus(f.asyncDir, { sessionId: f.sessionFile, cwd: f.workspace, state: 'running' })
  const deadline = Date.now() + 5000
  while (updates.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.ok(updates.length > 0, 'expected a subagent status update')
  assert.equal(updates[0].runId, 'run-1')
  assert.equal(updates[0].cwd, f.workspace)
})

test('control writes scoped stop and steer requests', async (t) => {
  const f = fixture()
  const previousTempRoot = process.env.PI_SUBAGENTS_TEMP_ROOT
  process.env.PI_SUBAGENTS_TEMP_ROOT = f.tempRoot
  t.after(() => {
    process.env.PI_SUBAGENTS_TEMP_ROOT = previousTempRoot
    rmSync(f.root, { recursive: true, force: true })
  })

  writeStatus(f.asyncDir, {
    sessionId: f.sessionFile,
    cwd: f.workspace,
    state: 'running'
  })

  const stop = controlSubagentRun({
    sessionFile: f.sessionFile,
    sessionId: 'session-1',
    runId: 'run-1',
    action: 'stop'
  })
  assert.equal(stop.ok, true)
  const stopDir = join(f.asyncDir, 'control', 'stop-requests')
  const stopFiles = readdirSync(stopDir)
  assert.equal(stopFiles.length, 1)
  const stopRequest = JSON.parse(readFileSync(join(stopDir, stopFiles[0]), 'utf8'))
  assert.equal(stopRequest.type, 'stop')
  assert.ok(stopRequest.ts > 0)

  const steer = controlSubagentRun({
    sessionFile: f.sessionFile,
    sessionId: 'session-1',
    runId: 'run-1',
    action: 'steer',
    message: 'focus on tests'
  })
  assert.equal(steer.ok, true)
  const steerDir = join(f.asyncDir, 'control', 'steer-requests')
  const steerFiles = readdirSync(steerDir)
  assert.equal(steerFiles.length, 1)
  const steerRequest = JSON.parse(readFileSync(join(steerDir, steerFiles[0]), 'utf8'))
  assert.equal(steerRequest.type, 'steer')
  assert.equal(steerRequest.message, 'focus on tests')
  assert.equal(steerRequest.mode, 'steer')

  const wrongSession = controlSubagentRun({
    sessionFile: join(f.root, 'other-session.jsonl'),
    sessionId: 'other-session',
    runId: 'run-1',
    action: 'stop'
  })
  assert.equal(wrongSession.ok, false)

  writeStatus(f.asyncDir, {
    sessionId: f.sessionFile,
    cwd: f.workspace,
    state: 'complete'
  })
  const finished = controlSubagentRun({
    sessionFile: f.sessionFile,
    sessionId: 'session-1',
    runId: 'run-1',
    action: 'stop'
  })
  assert.equal(finished.ok, false)
})

test('watcher throttles a burst of status writes per run', async (t) => {
  const f = fixture()
  const previousTempRoot = process.env.PI_SUBAGENTS_TEMP_ROOT
  process.env.PI_SUBAGENTS_TEMP_ROOT = f.tempRoot
  t.after(() => {
    process.env.PI_SUBAGENTS_TEMP_ROOT = previousTempRoot
    rmSync(f.root, { recursive: true, force: true })
  })

  const updates = []
  const stop = startSubagentWatcher((update) => updates.push(update))
  t.after(() => stop())

  // 让 watcher 先完成首轮基线扫描，后续变化才算“新事件”
  await new Promise((resolve) => setTimeout(resolve, 100))
  const baseline = updates.length

  // runner 的 status.json 是持续流的，这里模拟 1.5 秒内 15 次写入
  for (let index = 0; index < 15; index += 1) {
    writeStatus(f.asyncDir, {
      sessionId: f.sessionFile,
      cwd: f.workspace,
      state: 'running',
      turnCount: index
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  const throttled = updates.length - baseline
  assert.ok(throttled > 0, 'expected at least one notification')
  assert.ok(throttled <= 5, `expected throttled notifications, got ${throttled}`)
  assert.equal(updates[updates.length - 1].state, 'running')
})

test('watcher reports a terminal state without waiting for the throttle window', async (t) => {
  const f = fixture()
  const previousTempRoot = process.env.PI_SUBAGENTS_TEMP_ROOT
  process.env.PI_SUBAGENTS_TEMP_ROOT = f.tempRoot
  t.after(() => {
    process.env.PI_SUBAGENTS_TEMP_ROOT = previousTempRoot
    rmSync(f.root, { recursive: true, force: true })
  })

  const updates = []
  const stop = startSubagentWatcher((update) => updates.push(update))
  t.after(() => stop())

  writeStatus(f.asyncDir, { sessionId: f.sessionFile, cwd: f.workspace, state: 'running', turnCount: 1 })
  const deadline = Date.now() + 5000
  while (!updates.some((item) => item.state === 'running') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }

  const startedAt = Date.now()
  writeStatus(f.asyncDir, { sessionId: f.sessionFile, cwd: f.workspace, state: 'complete', turnCount: 2 })
  while (!updates.some((item) => item.state === 'complete') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const elapsed = Date.now() - startedAt

  assert.ok(
    updates.some((item) => item.state === 'complete'),
    'expected the terminal state to be delivered'
  )
  assert.ok(elapsed < 900, `terminal state should not wait for the throttle window (took ${elapsed}ms)`)
})

test('run detail is reused while its artifacts are unchanged', async (t) => {
  const f = fixture()
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR
  process.env.PI_CODING_AGENT_DIR = f.agentDir
  t.after(() => {
    process.env.PI_CODING_AGENT_DIR = previousAgentDir
    rmSync(f.root, { recursive: true, force: true })
  })

  const artifactDir = join(f.agentDir, 'sessions', 'project', 'subagent-artifacts')
  mkdirSync(artifactDir, { recursive: true })
  const base = join(artifactDir, 'run-2_worker')
  writeFileSync(
    `${base}_meta.json`,
    JSON.stringify({
      runId: 'run-2',
      agent: 'worker',
      parentSessionId: 'session-1',
      exitCode: 0,
      task: 'cached detail',
      timestamp: 3000
    })
  )
  writeFileSync(
    `${base}_transcript.jsonl`,
    `${JSON.stringify({ role: 'assistant', ts: 1000, message: { content: [{ type: 'text', text: 'first' }] } })}\n`
  )
  writeFileSync(`${base}_output.md`, 'first output\n')

  const first = readSubagentRun({
    sessionFile: f.sessionFile,
    sessionId: 'session-1',
    runId: 'run-2',
    agent: 'worker'
  })
  const second = readSubagentRun({
    sessionFile: f.sessionFile,
    sessionId: 'session-1',
    runId: 'run-2',
    agent: 'worker'
  })
  assert.equal(first?.output, 'first output\n')
  assert.equal(second, first, 'unchanged artifacts should return the cached object')

  writeFileSync(`${base}_output.md`, 'second output\n')
  const third = readSubagentRun({
    sessionFile: f.sessionFile,
    sessionId: 'session-1',
    runId: 'run-2',
    agent: 'worker'
  })
  assert.equal(third?.output, 'second output\n')
  assert.notEqual(third, first)
})
