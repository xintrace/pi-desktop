import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ComputerUseClient } from '../src/agent-host/computer-use/client.mjs'
import {
  isBundleId,
  normalizeObservation,
  validateAction
} from '../src/agent-host/computer-use/protocol.mjs'

test('accepts well-formed bundle ids and rejects loose targets', () => {
  assert.equal(isBundleId('com.apple.Safari'), true)
  assert.equal(isBundleId('dev.pidesktop.app'), true)
  assert.equal(isBundleId('Safari'), false)
  assert.equal(isBundleId(''), false)
})

test('validates each action kind', () => {
  assert.equal(validateAction({ kind: 'press', elementId: 3 }), null)
  assert.equal(validateAction({ kind: 'press' }), 'press 需要合法的 elementId')
  assert.equal(validateAction({ kind: 'set_value', elementId: 1, value: 'x' }), null)
  assert.equal(validateAction({ kind: 'set_value', elementId: 1, value: 'x'.repeat(20_001) })?.includes('20000'), true)
  assert.equal(validateAction({ kind: 'click', point: { x: 1, y: 2 } }), null)
  assert.equal(validateAction({ kind: 'click', point: { x: 1 } })?.includes('point'), true)
  assert.equal(validateAction({ kind: 'press_key', key: 'enter', modifiers: ['command'] }), null)
  assert.equal(validateAction({ kind: 'press_key', key: 'enter', modifiers: ['hyper'] })?.includes('modifiers'), true)
  assert.equal(validateAction({ kind: 'drag', from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, durationMs: 5_001 })?.includes('durationMs'), true)
  assert.equal(validateAction({ kind: 'scroll', point: { x: 0, y: 0 }, deltaX: 0, deltaY: 10 }), null)
  assert.equal(validateAction({ kind: 'teleport' }), '未知的 action.kind')
})

test('normalizes helper observations and drops malformed ones', () => {
  const normalized = normalizeObservation({
    accessibilityTree: '0 window',
    application: { bundleId: 'com.apple.Safari', name: 'Safari', pid: 42 },
    observationId: 'obs-1',
    observedAt: 100,
    screenshot: { type: 'image', mimeType: 'image/png', data: 'AAA' },
    screenshotFrame: { x: 1, y: 2, width: 3, height: 4, scale: 2 },
    truncated: false,
    windowId: 9,
    windowTitle: 'Example'
  })
  assert.equal(normalized.application.bundleId, 'com.apple.Safari')
  assert.equal(normalized.screenshot.data, 'AAA')
  assert.equal(normalized.screenshotFrame.scale, 2)
  assert.equal(normalized.windowId, 9)

  assert.equal(normalizeObservation({ application: { bundleId: 'x' } }), null)
  assert.equal(normalizeObservation(null), null)
})

test('rejects a helper path that is not absolute', () => {
  assert.throws(() => new ComputerUseClient({ helperPath: 'relative/path.app' }), /绝对路径/)
})
