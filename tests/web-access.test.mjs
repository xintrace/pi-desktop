import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isLocalRequest,
  isLoopbackHostHeader,
  isOwnAddressRequest,
  isTrustedLocalRequest
} from '../src/web/local-access.ts'

function requestWith(host, remoteAddress) {
  return { headers: host === undefined ? {} : { host }, socket: { remoteAddress } }
}

test('treats loopback peers as local', () => {
  for (const address of ['127.0.0.1', '127.0.0.2', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isLocalRequest(requestWith('127.0.0.1:30141', address)), true, address)
  }
})

test('treats remote peers as remote', () => {
  const remote = [
    '192.168.0.199',
    '2409:8a55:d06c:e631:1457:8622:3373:935b',
    '::ffff:192.168.0.199',
    undefined
  ]
  for (const address of remote) {
    assert.equal(isLocalRequest(requestWith('127.0.0.1:30141', address)), false, String(address))
  }
})

test('accepts loopback host headers', () => {
  const hosts = [
    '127.0.0.1:30141',
    'localhost:30141',
    'LOCALHOST:30141',
    'app.localhost:30141',
    '[::1]:30141'
  ]
  for (const host of hosts) {
    assert.equal(isLoopbackHostHeader(requestWith(host, '127.0.0.1')), true, host)
  }
})

test('rejects rebound hosts so DNS rebinding cannot skip the token', () => {
  const hosts = [
    'evil.example',
    'evil.example:30141',
    'foo.localtest.me:30141',
    '127.0.0.1.nip.io:30141'
  ]
  for (const host of hosts) {
    assert.equal(isLoopbackHostHeader(requestWith(host, '127.0.0.1')), false, host)
  }
  assert.equal(isLoopbackHostHeader(requestWith(undefined, '127.0.0.1')), false)
})

test('trusts only loopback peers with a loopback Host', () => {
  assert.equal(isTrustedLocalRequest(requestWith('127.0.0.1:30141', '127.0.0.1')), true)
  assert.equal(isTrustedLocalRequest(requestWith('localhost:30141', '::1')), true)
  // 本机来源但 Host 被换成了外部域名：DNS rebinding，必须继续要求令牌
  assert.equal(isTrustedLocalRequest(requestWith('evil.example', '127.0.0.1')), false)
  // 回环 Host 但请求来自局域网：仍然要求令牌
  assert.equal(isTrustedLocalRequest(requestWith('127.0.0.1:30141', '192.168.0.199')), false)
})

test('recognizes requests coming from one of this machine own addresses', () => {
  const own = ['10.10.39.212', '2409:8a55:d06c:e631::1']
  assert.equal(isOwnAddressRequest(requestWith('10.10.39.212:30141', '10.10.39.212'), own), true)
  // 走 IPv4 映射到 IPv6 的套接字时也要认
  assert.equal(
    isOwnAddressRequest(requestWith('10.10.39.212:30141', '::ffff:10.10.39.212'), own),
    true
  )
  assert.equal(
    isOwnAddressRequest(requestWith('[2409:8a55::1]:30141', '2409:8a55:d06c:e631::1'), own),
    true
  )
  // 另一台设备在同一网段：仍然算远程
  assert.equal(isOwnAddressRequest(requestWith('10.10.39.212:30141', '10.10.39.213'), own), false)
  assert.equal(isOwnAddressRequest(requestWith('10.10.39.212:30141', undefined), own), false)
})
