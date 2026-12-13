import { useEffect, useState, type ReactElement } from 'react'
import { getConnectionState, subscribeConnectionState, type ConnectionState } from '../lib/connection-status'
import { Icon } from './Icon'

/**
 * 事件流断开时的提示条。只在 Web 运行时出现：桌面端的 agent 进程
 * 自带「进程已退出，正在自动重连」的状态消息，不需要这层。
 */
export function ConnectionBanner(): ReactElement | null {
  const [state, setState] = useState<ConnectionState>(getConnectionState)

  useEffect(() => subscribeConnectionState(setState), [])

  if (window.pi?.runtime !== 'web') return null
  if (state === 'open') return null

  const connecting = state === 'connecting'
  return (
    <div className={`connection-banner ${connecting ? 'is-connecting' : 'is-lost'}`} role="status">
      <Icon name={connecting ? 'refresh' : 'alert'} size={14} />
      <span className="connection-banner-copy">
        {connecting
          ? '正在连接本地服务…'
          : '与服务的连接已断开，正在自动重连；期间的输入可能不会立即生效。'}
      </span>
    </div>
  )
}
