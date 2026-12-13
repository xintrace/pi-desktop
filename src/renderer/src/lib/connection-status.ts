/**
 * Web 版与后端事件流的连接状态。
 *
 * 之前 WebSocket 断线只会静默退避重连，界面没有任何反馈：局域网断开、
 * 隧道重启、服务端重启时，用户看到的是「点了没反应」，会以为 agent 卡死。
 * 这里用一个极小的订阅器把状态暴露给顶栏横幅，不引入额外的全局 store。
 */

export type ConnectionState = 'connecting' | 'open' | 'reconnecting'

let state: ConnectionState = 'connecting'
const listeners = new Set<(next: ConnectionState) => void>()

export function getConnectionState(): ConnectionState {
  return state
}

export function setConnectionState(next: ConnectionState): void {
  if (state === next) return
  state = next
  for (const listener of listeners) listener(next)
}

export function subscribeConnectionState(listener: (next: ConnectionState) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
