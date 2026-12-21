/**
 * Computer Use 扩展入口。
 *
 * 只做三件事：把工具暴露给模型、把参数转成 helper 请求、把结果转成
 * 模型可读的 content。审批由 agent-host 的 beforeToolCall 统一处理，
 * 扩展本身不判断权限，也不读取系统凭据。
 */
import { Type } from 'typebox'
import { ComputerUseClient, ComputerUseError } from './client.mjs'
import { normalizeObservation, observationText, validateAction } from './protocol.mjs'

const SCOPE_ID = 'desktop'

const PointSchema = Type.Object({
  x: Type.Number({ description: 'macOS 全局逻辑坐标 X' }),
  y: Type.Number({ description: 'macOS 全局逻辑坐标 Y' })
})

const ActionSchema = Type.Union([
  Type.Object({ kind: Type.Literal('press'), elementId: Type.Integer({ minimum: 0 }) }),
  Type.Object({
    kind: Type.Literal('perform_action'),
    elementId: Type.Integer({ minimum: 0 }),
    action: Type.String({ minLength: 1, maxLength: 200 })
  }),
  Type.Object({
    kind: Type.Literal('set_value'),
    elementId: Type.Integer({ minimum: 0 }),
    value: Type.String({ maxLength: 20_000 })
  }),
  Type.Object({
    kind: Type.Literal('click'),
    point: PointSchema,
    button: Type.Optional(Type.Union([Type.Literal('left'), Type.Literal('right')]))
  }),
  Type.Object({
    kind: Type.Literal('drag'),
    from: PointSchema,
    to: PointSchema,
    durationMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 5_000 }))
  }),
  Type.Object({
    kind: Type.Literal('scroll'),
    point: PointSchema,
    deltaX: Type.Integer({ minimum: -10_000, maximum: 10_000 }),
    deltaY: Type.Integer({ minimum: -10_000, maximum: 10_000 })
  }),
  Type.Object({
    kind: Type.Literal('press_key'),
    key: Type.String({ minLength: 1, maxLength: 32 }),
    modifiers: Type.Optional(Type.Array(Type.Union([
      Type.Literal('command'),
      Type.Literal('control'),
      Type.Literal('option'),
      Type.Literal('shift')
    ]), { maxItems: 4 }))
  }),
  Type.Object({ kind: Type.Literal('type_text'), text: Type.String({ maxLength: 20_000 }) })
])

const listAppsParameters = Type.Object({})

const observeParameters = Type.Object({
  app: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 500,
    description: '目标应用的 bundle ID；省略时观察当前前台应用'
  })),
  includeScreenshot: Type.Optional(Type.Boolean({ description: '是否返回窗口截图，默认 true' }))
})

const actParameters = Type.Object({
  app: Type.String({ minLength: 1, maxLength: 500, description: '观察结果里的准确 bundle ID' }),
  observationId: Type.String({ minLength: 1, maxLength: 200, description: '最近一次观察返回的 observationId' }),
  action: ActionSchema
})

function textResult(text, details = {}) {
  return { content: [{ type: 'text', text }], details }
}

function errorResult(error) {
  const code = error instanceof ComputerUseError ? error.code : 'COMPUTER_USE_FAILED'
  const message = error instanceof Error ? error.message : String(error)
  return {
    content: [{ type: 'text', text: `[${code}] ${message}` }],
    details: { code },
    isError: true
  }
}

function observationContent(observation) {
  const content = []
  if (observation.screenshot) {
    content.push({ type: 'image', data: observation.screenshot.data, mimeType: observation.screenshot.mimeType || 'image/png' })
  }
  content.push({ type: 'text', text: observationText(observation) })
  return {
    content,
    details: {
      accessibilityTree: observation.accessibilityTree,
      application: observation.application,
      hasScreenshot: observation.screenshot !== null,
      observationId: observation.observationId,
      screenshotFrame: observation.screenshotFrame,
      truncated: observation.truncated,
      windowId: observation.windowId,
      windowTitle: observation.windowTitle
    }
  }
}

export function createComputerUseTools({ client }) {
  return [
    {
      name: 'computer_list_apps',
      label: '列出可控制应用',
      description: '列出当前运行、可被电脑控制的目标 macOS 应用（bundle ID 与名称）。终端与 Pi Desktop 已被排除。',
      parameters: listAppsParameters,
      executionMode: 'sequential',
      async execute(_toolCallId, _params, signal) {
        try {
          const result = await client.request('list_apps', {}, signal)
          return textResult(JSON.stringify(result?.applications ?? [], null, 2))
        } catch (error) {
          return errorResult(error)
        }
      }
    },
    {
      name: 'computer_observe',
      label: '观察应用窗口',
      description:
        '观察目标 macOS 应用：返回一张窗口截图和带稳定编号的 Accessibility Tree。元素编号只对本次观察有效，任何动作后都要重新观察。',
      parameters: observeParameters,
      executionMode: 'sequential',
      async execute(_toolCallId, params, signal) {
        try {
          const result = await client.request(
            'observe',
            {
              ...(params.app ? { app: params.app } : {}),
              includeScreenshot: params.includeScreenshot !== false,
              maxDepth: 20,
              maxNodes: 1000,
              scopeId: SCOPE_ID
            },
            signal
          )
          const observation = normalizeObservation(result)
          if (!observation) throw new ComputerUseError('INVALID_HELPER_RESPONSE', 'helper 返回了无效观察结果')
          return observationContent(observation)
        } catch (error) {
          return errorResult(error)
        }
      }
    },
    {
      name: 'computer_act',
      label: '操作应用窗口',
      description:
        '对最近一次观察的目标应用执行一个动作。优先使用 press、set_value 或元素声明的 perform_action；只有缺少可访问性语义时才用坐标动作。',
      parameters: actParameters,
      executionMode: 'sequential',
      async execute(_toolCallId, params, signal) {
        const invalid = validateAction(params.action)
        if (invalid) return errorResult(new ComputerUseError('INVALID_REQUEST', invalid))
        try {
          const result = await client.request(
            'act',
            { action: params.action, app: params.app, observationId: params.observationId, scopeId: SCOPE_ID },
            signal
          )
          return textResult(JSON.stringify(result, null, 2))
        } catch (error) {
          return errorResult(error)
        }
      }
    }
  ]
}

/** pi 扩展工厂：helper 不可用时返回空，不影响会话启动。 */
export default function computerUseExtension(pi, options = {}) {
  const helperPath = options.helperPath
  if (!helperPath) return
  if (process.platform !== 'darwin') return

  // 设置页的权限查询与工具调用共用一个 helper 进程：刷新权限时只重启这一份，
  // 工具侧也能立刻读到新的 TCC 状态，不用重载会话。
  const ownsClient = !options.client
  const client = options.client ?? new ComputerUseClient({ helperPath })
  for (const tool of createComputerUseTools({ client })) pi.registerTool(tool)
  // 共享的 helper 归 agent-host 管理，会话关闭不能顺手把它杀掉
  if (ownsClient) pi.on?.('session_shutdown', () => client.close())
}
