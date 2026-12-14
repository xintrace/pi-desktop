import assert from 'node:assert/strict'
import test from 'node:test'
import { augmentPath, augmentProcessPath, commonToolDirs } from '../src/agent-host/tool-path.mjs'

const HOME = '/Users/tester'

function fakeReaddir(entries) {
  return (dir) => {
    const found = entries[dir]
    if (!found) {
      const error = new Error(`ENOENT: ${dir}`)
      error.code = 'ENOENT'
      throw error
    }
    return found
  }
}

test('commonToolDirs includes the login-shell tool directories', () => {
  const dirs = commonToolDirs({
    home: HOME,
    env: { HOME, NVM_BIN: '/nvm/current/bin' },
    platform: 'darwin',
    readdir: fakeReaddir({})
  })
  assert.equal(dirs[0], '/nvm/current/bin')
  assert.ok(dirs.includes('/Users/tester/.local/bin'))
  assert.ok(dirs.includes('/Users/tester/.bun/bin'))
  assert.ok(dirs.includes('/opt/homebrew/bin'))
  assert.ok(dirs.includes('/usr/bin'))
})

test('commonToolDirs discovers node version manager directories newest first', () => {
  const dirs = commonToolDirs({
    home: HOME,
    env: { HOME },
    platform: 'darwin',
    readdir: fakeReaddir({
      [`${HOME}/.nvm/versions/node`]: ['v20.10.0', 'v22.4.1'],
      '/opt/homebrew/opt': ['node@22', 'openssl@3', 'node']
    })
  })
  const nvm = dirs.filter((dir) => dir.startsWith(`${HOME}/.nvm/versions/node`))
  assert.deepEqual(nvm, [`${HOME}/.nvm/versions/node/v22.4.1/bin`, `${HOME}/.nvm/versions/node/v20.10.0/bin`])
  assert.ok(dirs.includes('/opt/homebrew/opt/node@22/bin'))
  assert.ok(dirs.includes('/opt/homebrew/opt/node/bin'))
  assert.ok(!dirs.some((dir) => dir.includes('openssl')))
})

test('augmentPath prepends missing directories and keeps the existing ones', () => {
  const path = augmentPath('/usr/bin:/bin', {
    platform: 'darwin',
    exists: (dir) => dir === '/Users/tester/.local/bin' || dir === '/opt/homebrew/bin',
    dirs: ['/Users/tester/.local/bin', '/missing/bin', '/opt/homebrew/bin']
  })
  assert.equal(path, `/Users/tester/.local/bin:/opt/homebrew/bin:/usr/bin:/bin`)
})

test('augmentPath does not duplicate directories already on PATH', () => {
  const path = augmentPath('/opt/homebrew/bin:/usr/bin', {
    platform: 'darwin',
    exists: () => true,
    dirs: ['/opt/homebrew/bin', '/usr/bin', '/Users/tester/.bun/bin']
  })
  assert.equal(path, `/Users/tester/.bun/bin:/opt/homebrew/bin:/usr/bin`)
})

test('augmentPath keeps an empty PATH from turning into a leading separator', () => {
  const path = augmentPath('', {
    platform: 'darwin',
    exists: (dir) => dir === '/opt/homebrew/bin',
    dirs: ['/opt/homebrew/bin']
  })
  assert.equal(path, '/opt/homebrew/bin')
})

test('augmentProcessPath mutates env.PATH and reports whether it changed', () => {
  const env = { PATH: '/usr/bin:/bin' }
  const changed = augmentProcessPath(env, {
    platform: 'darwin',
    exists: (dir) => dir === '/Users/tester/.local/bin',
    dirs: ['/Users/tester/.local/bin']
  })
  assert.equal(changed, true)
  assert.equal(env.PATH, '/Users/tester/.local/bin:/usr/bin:/bin')

  const again = augmentProcessPath(env, {
    platform: 'darwin',
    exists: () => true,
    dirs: ['/Users/tester/.local/bin']
  })
  assert.equal(again, false)
  assert.equal(env.PATH, '/Users/tester/.local/bin:/usr/bin:/bin')
})

test('augmentProcessPath uses the platform separator', () => {
  const env = { PATH: 'C:\\Windows' }
  augmentProcessPath(env, {
    platform: 'win32',
    exists: () => true,
    dirs: ['C:\\Users\\tester\\AppData\\Roaming\\npm']
  })
  assert.equal(env.PATH, 'C:\\Users\\tester\\AppData\\Roaming\\npm;C:\\Windows')
})
