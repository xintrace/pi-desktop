import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  getProjectTrustDecision,
  setProjectTrustDecision
} from '../src/agent-host/project-trust.mjs'

function permissionError() {
  return Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
}

test('falls back to a readable trust store when the SDK lock is unavailable', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pi-project-trust-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const agentDir = join(root, 'agent')
  const workspace = join(root, 'workspace')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  writeFileSync(
    join(agentDir, 'trust.json'),
    JSON.stringify({ [workspace]: true }, null, 2)
  )

  class LockedProjectTrustStore {
    constructor() {}

    get() {
      throw permissionError()
    }
  }

  assert.equal(
    getProjectTrustDecision({
      ProjectTrustStore: LockedProjectTrustStore,
      agentDir,
      cwd: workspace
    }),
    true
  )
})

test('falls back to writing trust.json when the SDK lock is unavailable', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pi-project-trust-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const agentDir = join(root, 'agent')
  const workspace = join(root, 'workspace')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(agentDir, 'trust.json'), '{}\n')

  class LockedProjectTrustStore {
    constructor() {}

    set() {
      throw permissionError()
    }
  }

  setProjectTrustDecision({
    ProjectTrustStore: LockedProjectTrustStore,
    agentDir,
    cwd: workspace,
    trusted: true
  })

  assert.deepEqual(JSON.parse(readFileSync(join(agentDir, 'trust.json'), 'utf8')), {
    [realpathSync(workspace)]: true
  })
})

test('does not hide malformed trust stores', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pi-project-trust-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const agentDir = join(root, 'agent')
  const workspace = join(root, 'workspace')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(agentDir, 'trust.json'), '[]\n')

  class BrokenProjectTrustStore {
    constructor() {}

    get() {
      throw permissionError()
    }
  }

  assert.throws(
    () =>
      getProjectTrustDecision({
        ProjectTrustStore: BrokenProjectTrustStore,
        agentDir,
        cwd: workspace
      }),
    /expected an object/
  )
})

test('keeps the decision in memory when the agent dir is not writable', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pi-project-trust-'))
  t.after(() => {
    chmodSync(join(root, 'agent'), 0o755)
    chmodSync(root, 0o755)
    rmSync(root, { recursive: true, force: true })
  })
  const agentDir = join(root, 'agent')
  const workspace = join(root, 'workspace')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(agentDir, 'trust.json'), '{}\n')

  // 目录和文件都只读：SDK 链路和直写链路都会因权限失败，必须退到进程内决定。
  chmodSync(agentDir, 0o500)
  chmodSync(join(agentDir, 'trust.json'), 0o400)

  class SandboxedProjectTrustStore {
    constructor() {}

    set() {
      throw permissionError()
    }

    get() {
      throw permissionError()
    }
  }

  assert.equal(
    setProjectTrustDecision({
      ProjectTrustStore: SandboxedProjectTrustStore,
      agentDir,
      cwd: workspace,
      trusted: true
    }).persisted,
    false
  )

  // 即使磁盘读不到，同一次进程内的后续会话仍然信任这个工作区。
  assert.equal(
    getProjectTrustDecision({
      ProjectTrustStore: SandboxedProjectTrustStore,
      agentDir,
      cwd: join(workspace, 'nested')
    }),
    true
  )

  assert.deepEqual(JSON.parse(readFileSync(join(agentDir, 'trust.json'), 'utf8')), {})
})

test('reports persisted when the write reaches disk', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pi-project-trust-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const agentDir = join(root, 'agent')
  const workspace = join(root, 'workspace')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(agentDir, 'trust.json'), '{}\n')

  assert.equal(
    setProjectTrustDecision({ agentDir, cwd: workspace, trusted: false }).persisted,
    true
  )
  assert.deepEqual(JSON.parse(readFileSync(join(agentDir, 'trust.json'), 'utf8')), {
    [realpathSync(workspace)]: false
  })
})
