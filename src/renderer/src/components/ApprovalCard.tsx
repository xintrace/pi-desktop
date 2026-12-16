import { useState, type ReactElement } from 'react'
import type { ApprovalRequest } from '../../../shared/protocol'
import { useAppStore } from '../store/app-store'
import { Icon } from './Icon'

function summarize(toolName: string, args: unknown): string {
  if (!args || typeof args !== 'object') return ''
  const record = args as Record<string, unknown>
  const value =
    record.command ??
    record.path ??
    record.file_path ??
    record.pattern ??
    record.query ??
    record.url ??
    record.name
  if (typeof value === 'string') return value
  return JSON.stringify(args).slice(0, 120)
}

export function ApprovalCard({
  request,
  compact = false
}: {
  request: ApprovalRequest
  /** 停靠区空间有限：参数默认收起、按钮收成一行 */
  compact?: boolean
}): ReactElement {
  const decide = useAppStore((state) => state.decide)
  const active = useAppStore((state) => state.active)
  const [expanded, setExpanded] = useState(false)
  const argsText = JSON.stringify(request.args, null, 2) ?? ''
  const preview = summarize(request.toolName, request.args)

  return (
    <div className={`approval-card ${compact ? 'is-compact' : ''}`}>
      <div className="approval-head">
        <span className="approval-badge">
          <span className="approval-badge-icon">
            <Icon name="shield-check" size={13} />
          </span>
          需要确认
        </span>
        <span className="approval-tool">{request.toolName}</span>
        <button className="approval-toggle" type="button" onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起参数' : '查看参数'}
        </button>
      </div>
      <div className="approval-summary">
        <code>{preview || '（无参数摘要）'}</code>
      </div>
      {expanded ? (
        <pre className="approval-args">
          <code>{argsText.length > 6000 ? `${argsText.slice(0, 6000)}\n…` : argsText}</code>
        </pre>
      ) : null}
      <div className="approval-actions">
        <button className="btn btn-ghost" type="button" onClick={() => decide(request.requestId, 'deny', active ?? undefined)}>
          拒绝
        </button>
        {request.canAlwaysAllow ? (
          <button className="btn btn-ghost" type="button" onClick={() => decide(request.requestId, 'always', active ?? undefined)}>
            {request.alwaysLabel ?? '本会话内始终允许'}
          </button>
        ) : null}
        {request.canAllowTool ? (
          <button
            className="btn btn-ghost"
            type="button"
            title="本会话内这个工具的后续调用都不再询问；硬拦截仍然生效"
            onClick={() => decide(request.requestId, 'always-tool', active ?? undefined)}
          >
            {request.toolAllowLabel ?? '后续都允许'}
          </button>
        ) : null}
        {request.canAllowWrite ? (
          <button
            className="btn btn-ghost"
            type="button"
            title="本会话内 write / edit 不再逐个文件确认；写入仍限定在当前工作区内，工作区外与受保护配置目录照旧拒绝"
            onClick={() => decide(request.requestId, 'always-write', active ?? undefined)}
          >
            {request.writeAllowLabel ?? '本会话允许写入工作区'}
          </button>
        ) : null}
        <button className="btn btn-primary" type="button" onClick={() => decide(request.requestId, 'once', active ?? undefined)}>
          允许一次
        </button>
      </div>
    </div>
  )
}
