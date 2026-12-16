import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  AUTO_ALLOW,
  PolicyError,
  argsFingerprint,
  buildAlwaysGrant,
  buildToolScopeGrant,
  canGrantToolScope,
  commandPrefixForAlways,
  isCommandCoveredByPrefix,
  matchesAlwaysGrant,
  parseSimpleCommand,
  resolveWorkspacePath,
  writePrivateFileAtomic
} from '../src/agent-host/policy.mjs'

function workspaceFixture() {
  const root = mkdtempSync(join(tmpdir(), 'pi-policy-'))
  const workspace = join(root, 'workspace')
  const outside = join(root, 'outside')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(outside, { recursive: true })
  return { root, workspace, outside }
}

test('AUTO_ALLOW excludes dangerous side effects and memory deletion', () => {
  assert.equal(AUTO_ALLOW.has('read'), true)
  assert.equal(AUTO_ALLOW.has('memory_read'), true)
  assert.equal(AUTO_ALLOW.has('memory_write'), false)
  assert.equal(AUTO_ALLOW.has('memory_forget'), false)
  assert.equal(AUTO_ALLOW.has('fetch_content'), false)
})

test('simple command parsing rejects shell composition and quoting', () => {
  assert.deepEqual(parseSimpleCommand('git status --short'), ['git', 'status', '--short'])
  assert.equal(parseSimpleCommand('git status && rm -rf /'), null)
  assert.equal(parseSimpleCommand("cat 'secret file'"), null)
  assert.equal(parseSimpleCommand('echo $HOME'), null)
})

test('command grants are narrow argv prefixes', () => {
  assert.deepEqual(commandPrefixForAlways('git status --short'), ['git', 'status'])
  assert.deepEqual(commandPrefixForAlways('npm run typecheck -- --watch'), [
    'npm',
    'run',
    'typecheck'
  ])
  assert.deepEqual(commandPrefixForAlways('ls -la'), ['ls', '-la'])
  assert.equal(commandPrefixForAlways('git push origin main'), null)
  assert.equal(commandPrefixForAlways('rm -rf /'), null)
  assert.equal(commandPrefixForAlways('bash -lc "echo hi"'), null)
  assert.equal(commandPrefixForAlways('node scripts/build.mjs'), null)
  assert.equal(isCommandCoveredByPrefix('git status -sb', ['git', 'status']), true)
  assert.equal(isCommandCoveredByPrefix('git status; rm -rf /', ['git', 'status']), false)
})

test('workspace path checks resolve symlinks and protected paths', async (t) => {
  const { root, workspace, outside } = workspaceFixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  await writeFile(join(workspace, 'inside.txt'), 'inside')
  await writeFile(join(outside, 'secret.txt'), 'secret')
  await symlink(outside, join(workspace, 'escape'), 'dir')

  const inside = await resolveWorkspacePath({
    workspaceRoot: workspace,
    path: 'inside.txt'
  })
  assert.equal(inside, await realpath(join(workspace, 'inside.txt')))

  await assert.rejects(
    resolveWorkspacePath({ workspaceRoot: workspace, path: '../outside/secret.txt' }),
    (error) => error instanceof PolicyError && error.code === 'OUTSIDE_WORKSPACE'
  )
  await assert.rejects(
    resolveWorkspacePath({ workspaceRoot: workspace, path: 'escape/secret.txt' }),
    (error) => error instanceof PolicyError && error.code === 'OUTSIDE_WORKSPACE'
  )
  await assert.rejects(
    resolveWorkspacePath({
      workspaceRoot: workspace,
      path: 'inside.txt',
      protectedPaths: [join(workspace, 'inside.txt')]
    }),
    (error) => error instanceof PolicyError && error.code === 'PROTECTED'
  )
})

test('file grants stop matching after the target changes', async (t) => {
  const { root, workspace } = workspaceFixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  await writeFile(join(workspace, 'note.txt'), 'one')

  const grant = await buildAlwaysGrant({
    toolName: 'write',
    args: { path: 'note.txt', content: 'two' },
    cwd: workspace
  })
  assert.equal(grant?.kind, 'file')
  assert.equal(
    await matchesAlwaysGrant(grant, {
      toolName: 'write',
      args: { path: 'note.txt', content: 'two' },
      cwd: workspace
    }),
    true
  )

  await writeFile(join(workspace, 'note.txt'), 'changed by someone else')
  assert.equal(
    await matchesAlwaysGrant(grant, {
      toolName: 'write',
      args: { path: 'note.txt', content: 'two' },
      cwd: workspace
    }),
    false
  )
})

test('dangerous tools never become session grants', async (t) => {
  const { root, workspace } = workspaceFixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))

  assert.equal(
    await buildAlwaysGrant({
      toolName: 'memory_forget',
      args: { id: 'x' },
      cwd: workspace
    }),
    null
  )
  assert.equal(
    await buildAlwaysGrant({
      toolName: 'bash',
      args: { command: 'rm -rf /' },
      cwd: workspace
    }),
    null
  )
})

test('shell tools can be granted for the whole session', async (t) => {
  const { root, workspace } = workspaceFixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))

  // 收窄失败的复合命令：仍然可以整类放行 bash
  assert.equal(
    await buildAlwaysGrant({
      toolName: 'bash',
      args: { command: 'npm run build && npm test' },
      cwd: workspace
    }),
    null
  )
  assert.equal(canGrantToolScope('bash'), true)
  assert.equal(canGrantToolScope('powershell'), true)
  assert.equal(canGrantToolScope('write'), false)
  assert.equal(canGrantToolScope('memory_forget'), false)

  const grant = buildToolScopeGrant('bash')
  assert.equal(grant?.kind, 'tool-scope')
  assert.equal(grant?.key, 'tool-scope:bash')
  // 不看参数：换一条命令、换一个工作目录都仍然命中
  assert.equal(
    await matchesAlwaysGrant(grant, {
      toolName: 'bash',
      args: { command: 'node scripts/build.mjs' },
      cwd: workspace
    }),
    true
  )
  assert.equal(
    await matchesAlwaysGrant(grant, {
      toolName: 'powershell',
      args: { command: 'Get-ChildItem' },
      cwd: workspace
    }),
    false
  )
  assert.equal(buildToolScopeGrant('write'), null)
})

test('argument fingerprints are stable across key order', () => {
  assert.equal(argsFingerprint({ a: 1, b: 2 }), argsFingerprint({ b: 2, a: 1 }))
  assert.notEqual(argsFingerprint({ a: 1 }), argsFingerprint({ a: 2 }))
})

test('private config writes use owner-only permissions and replace atomically', (t) => {
  const { root } = workspaceFixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'models.json')

  writePrivateFileAtomic(file, '{"ok":true}\n')

  assert.equal(readFileSync(file, 'utf8'), '{"ok":true}\n')
  assert.equal(statSync(file).mode & 0o777, 0o600)
})
