import { resolve } from 'node:path'
import type { CommandEnvelope } from '../shared/protocol'

/**
 * 三个宿主（Electron 主进程、独立 web 服务、手机访问服务）都要把渲染层
 * 发来的命令落到某条通道上。这些规则必须完全一致，否则就会出现
 * 「桌面能新建会话、手机点不动」这种只在某一端复现的问题
 * ——手机端曾经就是这样把 channel 丢掉的。
 *
 * 这里只放纯函数，草稿目录与目录存在性由调用方注入：
 * 一来免去各宿主重复实现，二来单测不必拉起整个主进程依赖树。
 */

export interface RoutingContext {
  /** 内置草稿目录的绝对路径 */
  scratchPath: string
  /** 判断路径是否是真实存在的目录 */
  exists: (path: string) => boolean
}

/** 内置草稿目录是虚拟工作区，不是项目 */
export function isScratchWorkspace(path: string, context: RoutingContext): boolean {
  if (!path) return false
  return resolve(path) === resolve(context.scratchPath)
}

/**
 * 命令的落点是不是可用。
 * 草稿目录永远放行：用户可以在它被删掉之后重新开会话，
 * 真正的创建发生在 agent host 建会话时（它会把目录建回来）。
 * 其余路径必须是真实存在的目录。
 */
export function acceptsCommands(workspace: string, context: RoutingContext): boolean {
  if (!workspace) return false
  if (isScratchWorkspace(workspace, context)) return true
  return context.exists(workspace)
}

/** 客户端显式给出的通道：空串、纯空白、非字符串都视为「没给」 */
export function channelFrom(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

/**
 * 通道缺省时就是工作区本身：单会话客户端与旧脚本不知道通道的存在。
 */
export function resolveChannel(workspace: string, channel: unknown): string {
  return channelFrom(channel) ?? workspace
}

export interface RoutedCommand {
  workspace: string
  channel: string
  command: CommandEnvelope['command']
}

export type RouteResult =
  | { ok: true; routed: RoutedCommand }
  | { ok: false; reason: 'invalid' | 'missing-workspace' }

/**
 * 校验并把命令整理成「工作区 + 通道 + 命令」。
 * `invalid` 表示 envelope 本身残缺；`missing-workspace` 表示目录真的不见了，
 * 调用方据此在对应通道上回一条错误，而不是静默丢弃。
 */
export function routeCommand(
  envelope: CommandEnvelope | null | undefined,
  context: RoutingContext
): RouteResult {
  if (!envelope || typeof envelope.workspace !== 'string' || !envelope.command) {
    return { ok: false, reason: 'invalid' }
  }
  if (!acceptsCommands(envelope.workspace, context)) {
    return { ok: false, reason: 'missing-workspace' }
  }
  return {
    ok: true,
    routed: {
      workspace: envelope.workspace,
      channel: resolveChannel(envelope.workspace, envelope.channel),
      command: envelope.command
    }
  }
}
