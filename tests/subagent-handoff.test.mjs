import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  findRunningSubagents,
  formatHandoffNotice,
  watchSubagentsUntilSettled
} from '../src/agent-host/subagent-handoff.mjs'

const SESSION_FILE = '/tmp/sessions/project/session-1.jsonl'
const SESSION_ID = 'session-1'

function fixture(t, statuses = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pi-handoff-test-'))
  const tempRoot = join(root, 'temproot')
  const runsRoot = join(tempRoot, 'async-subagent-runs')
  mkdirSync(runsRoot, { recursive: true })
  const previous = process.env.PI_SUBAGENTS_TEMP_ROOT
  process.env.PI_SUBAGENTS_TEMP_ROOT = tempRoot
  t.after(() => {
    process.env.PI_SUBAGENTS_TEMP_ROOT = previous
    rmSync(root, { recursive: true, force: true })
  })
  const write = (runId, status) => {
    const dir = join(runsRoot, runId)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'status.json'), JSON.stringify(status))
    return dir
  }
  for (const [runId, status] of Object.entries(statuses)) write(runId, status)
  return { root, tempRoot, runsRoot, write }
}

const ref = { file: SESSION_FILE, id: SESSION_ID }

function runningStatus(patch = {}) {
  return {
    runId: 'run-1',
    sessionId: SESSION_FILE,
    cwd: '/tmp/workspace',
    state: 'running',
    steps: [{ agent: 'explore', description: 'do it', status: 'running' }],
    ...patch
  }
}

test('finds running subagents that belong to the session', (t) => {
  fixture(t, {
    'run-1': runningStatus(),
    'run-2': runningStatus({ runId: 'run-2', sessionId: 'someone-else' }),
    'run-3': runningStatus({ runId: 'run-3', state: 'complete' })
  })

  const runs = findRunningSubagents(ref)
  assert.equal(runs.length, 1)
  assert.equal(runs[0].runId, 'run-1')
  assert.equal(runs[0].agent, 'explore')
})

test('matches status files written with a session id instead of a file path', (t) => {
  fixture(t, { 'run-1': runningStatus({ sessionId: SESSION_ID }) })
  assert.equal(findRunningSubagents(ref).length, 1)
})

test('settles once every tracked run reaches a terminal state', async (t) => {
  const f = fixture(t, { 'run-1': runningStatus() })

  const settled = new Promise((resolve) => {
    watchSubagentsUntilSettled({
      sessionRef: ref,
      onSettled: resolve
    })
  })

  // 让 watcher 先跑一轮，再把它标成完成
  await new Promise((resolve) => setTimeout(resolve, 100))
  f.write(
    'run-1',
    runningStatus({
      state: 'complete',
      steps: [{ agent: 'explore', status: 'complete', output: 'the answer' }]
    })
  )

  const result = await settled
  assert.equal(result.aborted, false)
  assert.equal(result.runs.length, 1)
  assert.equal(result.runs[0].ok, true)
  assert.equal(result.runs[0].output, 'the answer')
})

test('does nothing when the session has no runs at all', async (t) => {
  fixture(t, {})
  let called = false
  const cancel = watchSubagentsUntilSettled({ sessionRef: ref, onSettled: () => (called = true) })
  await new Promise((resolve) => setTimeout(resolve, 200))
  cancel()
  assert.equal(called, false)
})

test('reports a run that already finished before we started watching', async (t) => {
  // 用户切走之后子代理才跑完，切回来时它已经是终态——这正是漏唤醒的现场
  fixture(t, {
    'run-1': runningStatus({
      state: 'complete',
      steps: [{ agent: 'explore', status: 'complete', output: 'late result' }]
    })
  })
  const result = await new Promise((resolve) => watchSubagentsUntilSettled({ sessionRef: ref, onSettled: resolve }))
  assert.equal(result.aborted, false)
  assert.equal(result.runs.length, 1)
  assert.equal(result.runs[0].output, 'late result')
})

test('notice names the runs and asks the session to continue', () => {
  const text = formatHandoffNotice([
    { runId: 'run-1', agent: 'explore', state: 'complete', ok: true, output: 'line a\nline b', error: '' },
    { runId: 'run-2', agent: 'worker', state: 'failed', ok: false, output: '', error: 'boom' }
  ])
  assert.match(text, /2 个/)
  assert.match(text, /explore/)
  assert.match(text, /line a/)
  assert.match(text, /boom/)
  assert.match(text, /接着把用户原来的任务做完/)
})

test('a timeout reports the runs that are still going', async (t) => {
  fixture(t, { 'run-1': runningStatus() })
  const result = await new Promise((resolve) => {
    const cancel = watchSubagentsUntilSettled({
      sessionRef: ref,
      onSettled: resolve,
      now: (() => {
        let tick = 0
        return () => {
          tick += 60 * 60 * 1000
          return tick
        }
      })()
    })
    t.after(() => cancel())
  })
  assert.equal(result.aborted, true)
  assert.equal(result.runs.length, 1)
})

test('prefers the artifact conclusion over the raw run log', async (t) => {
  const f = fixture(t, {})
  const artifactsDir = join(f.root, 'artifacts')
  mkdirSync(artifactsDir, { recursive: true })
  const logFile = join(f.root, 'output-0.log')
  writeFileSync(logFile, 'noisy log line\n')
  writeFileSync(join(artifactsDir, 'run-1_explore_output.md'), 'the real conclusion\n')

  f.write(
    'run-1',
    runningStatus({
      state: 'complete',
      artifactsDir,
      outputFile: logFile,
      steps: [{ agent: 'explore', status: 'complete' }]
    })
  )

  const result = await new Promise((resolve) => watchSubagentsUntilSettled({ sessionRef: ref, onSettled: resolve }))
  assert.equal(result.runs.length, 1)
  assert.match(result.runs[0].output, /the real conclusion/)
})
