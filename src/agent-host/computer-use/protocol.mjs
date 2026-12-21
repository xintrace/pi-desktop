/** Computer Use 的参数与结果结构校验；不做宽松转换，避免把坏参数发给原生层。 */

const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+$/
const MAX_TEXT = 20_000

export function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function isBundleId(value) {
  return typeof value === 'string' && BUNDLE_ID.test(value.trim())
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isPoint(value) {
  return isPlainObject(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y)
}

/** 校验动作；返回 null 表示合法，否则返回中文原因。 */
export function validateAction(action) {
  if (!isPlainObject(action)) return 'action 必须是对象'
  const kind = action.kind
  const element = action.elementId
  const hasElement = Number.isInteger(element) && element >= 0
  switch (kind) {
    case 'press':
      return hasElement ? null : 'press 需要合法的 elementId'
    case 'perform_action':
      if (!hasElement) return 'perform_action 需要合法的 elementId'
      return typeof action.action === 'string' && action.action.length > 0 && action.action.length <= 200
        ? null
        : 'perform_action 需要 1-200 字符的 action'
    case 'set_value':
      if (!hasElement) return 'set_value 需要合法的 elementId'
      return typeof action.value === 'string' && action.value.length <= MAX_TEXT ? null : 'set_value 的 value 必须是字符串且不超过 20000 字符'
    case 'click':
      if (!isPoint(action.point)) return 'click 需要 point'
      return action.button === undefined || action.button === 'left' || action.button === 'right'
        ? null
        : 'click 的 button 只能是 left 或 right'
    case 'drag':
      if (!isPoint(action.from) || !isPoint(action.to)) return 'drag 需要 from 和 to'
      return action.durationMs === undefined || (Number.isInteger(action.durationMs) && action.durationMs >= 0 && action.durationMs <= 5000)
        ? null
        : 'drag 的 durationMs 必须在 0-5000'
    case 'scroll':
      if (!isPoint(action.point)) return 'scroll 需要 point'
      return Number.isInteger(action.deltaX) && Number.isInteger(action.deltaY)
        ? null
        : 'scroll 需要整数 deltaX 和 deltaY'
    case 'press_key':
      if (typeof action.key !== 'string' || action.key.length === 0 || action.key.length > 32) return 'press_key 需要 1-32 字符的 key'
      if (action.modifiers === undefined) return null
      if (!Array.isArray(action.modifiers) || action.modifiers.length > 4) return 'press_key 的 modifiers 最多 4 个'
      return action.modifiers.every((item) => ['command', 'control', 'option', 'shift'].includes(item))
        ? null
        : 'press_key 的 modifiers 只能是 command/control/option/shift'
    case 'type_text':
      return typeof action.text === 'string' && action.text.length <= MAX_TEXT ? null : 'type_text 的 text 必须是字符串且不超过 20000 字符'
    default:
      return '未知的 action.kind'
  }
}

export function normalizeObservation(value) {
  if (!isPlainObject(value)) return null
  const application = isPlainObject(value.application) ? value.application : null
  if (!application || typeof application.bundleId !== 'string' || typeof value.observationId !== 'string') return null
  const frame = isPlainObject(value.screenshotFrame) ? value.screenshotFrame : null
  const screenshot = isPlainObject(value.screenshot) && typeof value.screenshot.data === 'string'
    ? value.screenshot
    : null
  return {
    accessibilityTree: typeof value.accessibilityTree === 'string' ? value.accessibilityTree : '',
    application: {
      bundleId: application.bundleId,
      name: typeof application.name === 'string' ? application.name : application.bundleId,
      pid: Number.isInteger(application.pid) ? application.pid : 0
    },
    observationId: value.observationId,
    observedAt: Number.isFinite(value.observedAt) ? value.observedAt : Date.now(),
    screenshot,
    screenshotFrame: frame
      ? { x: Number(frame.x) || 0, y: Number(frame.y) || 0, width: Number(frame.width) || 0, height: Number(frame.height) || 0, scale: Number(frame.scale) || 1 }
      : null,
    truncated: value.truncated === true,
    windowId: Number.isInteger(value.windowId) ? value.windowId : null,
    windowTitle: typeof value.windowTitle === 'string' ? value.windowTitle : ''
  }
}

/** 给模型的文字观察结果：不带截图 base64，只说明是否附带图片。 */
export function observationText(observation) {
  const { screenshot, ...rest } = observation
  return JSON.stringify({ ...rest, hasScreenshot: screenshot !== null }, null, 2)
}
