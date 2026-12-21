import { memo, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { useAppStore } from '../store/app-store'
import type {
  AssistantItem,
  BashItem,
  NoticeItem,
  TurnItem,
  UiItem,
  UserItem
} from '../../../shared/protocol'
import { Icon } from './Icon'
import { Markdown } from './Markdown'
import { DiffView } from './DiffView'
import { ToolCard } from './ToolCard'
import { formatDuration } from '../lib/duration'
import { dateLocale, formatTokens } from '../lib/format'
import { splitNotice } from '../lib/notice'
import { hasArtifactEvidence } from '../lib/artifacts'

function UserMessage({ item }: { item: UserItem }): ReactElement {
  const editUserMessage = useAppStore((state) => state.editUserMessage)
  const openFilePanel = useAppStore((state) => state.openFilePanel)
  const [copied, setCopied] = useState(false)
  const [preview, setPreview] = useState<{ src: string; label: string } | null>(null)
  const closePreview = useRef<HTMLButtonElement>(null)
  const refs = item.refs ?? []

  useEffect(() => {
    if (!preview) return
    const previous = document.activeElement as HTMLElement | null
    closePreview.current?.focus()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setPreview(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      previous?.focus()
    }
  }, [preview])

  const copy = (): void => {
    void navigator.clipboard
      ?.writeText(item.text)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1200)
      })
      .catch(() => undefined)
  }

  return (
    <div className="msg user">
      {refs.length > 0 ? (
        <div className="user-refs">
          {refs.map((ref) => (
            <button
              key={ref.id}
              className={`user-ref ref-${ref.kind}`}
              type="button"
              title={ref.path || ref.relPath || ref.quote || ref.label}
              onClick={() => {
                if (ref.kind === 'image' && ref.dataUrl) setPreview({ src: ref.dataUrl, label: ref.label })
                else if (ref.relPath) openFilePanel(ref.relPath)
              }}
            >
              {ref.kind === 'image' && ref.dataUrl ? (
                <img className="user-ref-thumb" src={ref.dataUrl} alt={ref.label} />
              ) : (
                <Icon name={ref.kind === 'quote' ? 'quote' : 'file'} size={11} />
              )}
              <span>{ref.label}</span>
            </button>
          ))}
        </div>
      ) : null}
      {item.text.trim() ? <div className="user-bubble">{item.text}</div> : null}
      <div className="user-actions">
        <button type="button" title="复制" onClick={copy}>
          <Icon name={copied ? 'check' : 'copy'} size={12} />
          {copied ? '已复制' : '复制'}
        </button>
        <button type="button" title="编辑" onClick={() => editUserMessage(item.id)}>
          <Icon name="pencil" size={12} />
          编辑
        </button>
      </div>
      {preview ? createPortal(
        <div className="image-preview-backdrop" onClick={() => setPreview(null)}>
          <div
            className="image-preview-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={preview.label}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="image-preview-header">
              <span>{preview.label}</span>
              <button ref={closePreview} type="button" title="关闭图片" onClick={() => setPreview(null)}>
                <Icon name="x" size={16} />
              </button>
            </div>
            <img src={preview.src} alt={preview.label} />
          </div>
        </div>,
        document.body
      ) : null}
    </div>
  )
}

function ThinkingBlock({ text }: { text: string }): ReactElement {
  const [open, setOpen] = useState(false)
  const bodyRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [text, open])

  return (
    <div className={`thinking ${open ? 'is-open' : ''}`}>
      <button className="thinking-row" type="button" onClick={() => setOpen(!open)}>
        <Icon name="thought" size={14} />
        <span>思考过程</span>
        <span className="thinking-dot" />
        <span className="thinking-live-line">{text.replace(/\s+/g, ' ').trim().slice(-120)}</span>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
      </button>
      <div className="thinking-body" ref={bodyRef} hidden={!open}>
        {text}
      </div>
    </div>
  )
}

function AssistantMessage({ item, streaming }: { item: AssistantItem; streaming?: boolean }): ReactElement {
  const quoteText = useAppStore((state) => state.quoteText)
  const setMainView = useAppStore((state) => state.setMainView)
  const [copied, setCopied] = useState(false)

  const copy = (): void => {
    void navigator.clipboard
      ?.writeText(item.text)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1200)
      })
      .catch(() => undefined)
  }

  return (
    <div className="msg assistant">
      <div className="assistant-body">
        {item.thinking.trim() ? <ThinkingBlock text={item.thinking} /> : null}
        {item.text.trim() ? <Markdown text={item.text} /> : null}
        {streaming ? <span className="caret" /> : null}
      </div>
      {item.text.trim() && !streaming ? (
        <div className="assistant-actions">
          <button type="button" title="复制回答" onClick={copy}>
            <Icon name={copied ? 'check' : 'copy'} size={12} />
            {copied ? '已复制' : '复制'}
          </button>
          <button type="button" title="引用到输入框" onClick={() => quoteText(item.text)}>
            <Icon name="quote" size={12} />
            引用
          </button>
          <button type="button" title="在轨迹中定位" onClick={() => setMainView('trace')}>
            <Icon name="thought" size={12} />
            轨迹
          </button>
        </div>
      ) : null}
    </div>
  )
}

function BashMessage({ item }: { item: BashItem }): ReactElement {
  const [copied, setCopied] = useState(false)
  const copy = (): void => {
    void navigator.clipboard
      ?.writeText(item.command)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1200)
      })
      .catch(() => undefined)
  }
  return (
    <div className={`msg bash-msg ${item.excludeFromContext ? 'is-private' : ''}`}>
      <div className="bash-head">
        <Icon name="terminal" size={13} />
        <span className="bash-prefix">{item.excludeFromContext ? '!!' : '!'}</span>
        <code className="bash-command">{item.command}</code>
        {item.streaming ? <span className="spinner" /> : null}
        {typeof item.exitCode === 'number' ? (
          <span className={`bash-exit ${item.exitCode === 0 ? 'is-ok' : 'is-error'}`}>
            exit {item.exitCode}
          </span>
        ) : null}
        <button type="button" className="bash-copy" title="复制命令" onClick={copy}>
          <Icon name={copied ? 'check' : 'copy'} size={11} />
        </button>
      </div>
      {item.output.trim() ? <pre className="bash-output">{item.output}</pre> : null}
      {item.truncated ? <div className="bash-note">输出已截断</div> : null}
      {item.excludeFromContext ? <div className="bash-note">未加入会话上下文</div> : null}
    </div>
  )
}

function TurnFiles({ item }: { item: TurnItem }): ReactElement | null {
  const workspace = useAppStore((state) => state.active)
  const openFilePanel = useAppStore((state) => state.openFilePanel)
  const referenceFiles = useAppStore((state) => state.referenceFiles)
  const showToast = useAppStore((state) => state.showToast)
  const [openPath, setOpenPath] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!menu) return
    const close = (event: Event): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      setMenu(null)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(null)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
    }
  }, [menu])

  // 被 .gitignore 排除的产物在「产物」面板里，这里只算仓库里的改动；
  // 没有 patch、也没有字节数的条目是旧版本按 mtime 判出的误报，直接丢掉
  const files = (item.files ?? []).filter((file) => !file.ignored && hasArtifactEvidence(file))
  if (files.length === 0) return null

  const relative = (path: string): string => {
    if (workspace && path.startsWith(workspace)) return path.slice(workspace.length).replace(/^[/\\]/, '')
    const parts = path.split(/[/\\]/)
    return parts.slice(-2).join('/')
  }

  const absolute = (path: string): string => {
    if (path.startsWith('/')) return path
    return workspace ? `${workspace.replace(/\/$/, '')}/${path}` : path
  }

  return (
    <div className="turn-files">
      <div className="turn-files-head">
        <span>{`变更文件 · ${files.length}`}</span>
      </div>
      {files.map((file) => (
        <div className="turn-file" key={file.path}>
          <div
            className="turn-file-row"
            role="button"
            tabIndex={0}
            onClick={() => openFilePanel(file.path)}
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
              setMenu({ x: event.clientX, y: event.clientY, path: file.path })
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                openFilePanel(file.path)
              }
            }}
          >
            <Icon name="file" size={12} />
            <span className="turn-file-path mono">{relative(file.path)}</span>
            <span className={`tag ${file.status === 'added' ? 'is-accent' : ''}`}>
              {file.status === 'added' ? '新增' : '修改'}
            </span>
            <span className="diff-add">+{file.additions}</span>
            <span className="diff-del">−{file.deletions}</span>
            <button
              className="turn-file-toggle"
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                setOpenPath(openPath === file.path ? null : file.path)
              }}
            >
              {openPath === file.path ? '收起' : 'Diff'}
            </button>
          </div>
          {openPath === file.path && file.patch ? (
            <DiffView
              diff={{
                path: file.path,
                patch: file.patch,
                additions: file.additions,
                deletions: file.deletions
              }}
              cwd={workspace}
            />
          ) : null}
        </div>
      ))}

      {menu ? (
        <div
          ref={menuRef}
          className="session-menu turn-file-menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 200)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 164))
          }}
        >
          <button
            type="button"
            onClick={() => {
              referenceFiles([relative(menu.path)])
              setMenu(null)
            }}
          >
            <Icon name="file" size={13} />
            引用到对话
          </button>
          <button
            type="button"
            onClick={() => {
              openFilePanel(menu.path)
              setMenu(null)
            }}
          >
            <Icon name="panel" size={13} />
            在文件面板打开
          </button>
          <button
            type="button"
            onClick={() => {
              void window.pi.openPath(absolute(menu.path)).then((error) => {
                if (error) showToast(error, 'error')
              })
              setMenu(null)
            }}
          >
            <Icon name="external" size={13} />
            在默认应用打开
          </button>
          <button
            type="button"
            onClick={() => {
              void window.pi.showInFolder(absolute(menu.path)).then((error) => {
                if (error) showToast(error, 'error')
              })
              setMenu(null)
            }}
          >
            <Icon name="folder" size={13} />
            在 Finder 中显示
          </button>
          <button
            type="button"
            onClick={() => {
              setOpenPath(openPath === menu.path ? null : menu.path)
              setMenu(null)
            }}
          >
            <Icon name="file" size={13} />
            {openPath === menu.path ? '收起 Diff' : '展开 Diff'}
          </button>
        </div>
      ) : null}
    </div>
  )
}

function TurnSummary({ item }: { item: TurnItem }): ReactElement {
  const tokens = formatTokens(item.tokens)
  const seconds = item.durationMs > 0 ? formatDuration(item.durationMs) : '—'
  const locale = useAppStore((state) => state.locale)
  const time = new Date(item.at).toLocaleTimeString(dateLocale(locale), {
    hour: '2-digit',
    minute: '2-digit'
  })
  const branchSession = useAppStore((state) => state.branchSession)
  return (
    <div className="turn-summary">
      <Icon name="clock" size={12} />
      <span>{tokens} tokens</span>
      <span className="turn-dot" />
      <span>{seconds}</span>
      <span className="turn-dot" />
      <span>{time}</span>
      <button
        className="turn-branch"
        type="button"
        title="从这一轮创建分支"
        onClick={() => branchSession(item.entryId)}
      >
        <Icon name="git-branch" size={12} />
        分支
      </button>
      <TurnFiles item={item} />
    </div>
  )
}

function Notice({ item }: { item: NoticeItem }): ReactElement {
  const icon = item.level === 'error' ? 'alert' : item.level === 'warn' ? 'alert' : 'sparkle'
  // 子代理回执动辄几十行：首行当标题，其余默认折叠，别让一条通知占满整屏
  const parts = useMemo(() => splitNotice(item.text), [item.text])
  const [open, setOpen] = useState(false)
  const folded = parts.foldable && !open
  return (
    <div className={`notice is-${item.level}${folded ? ' is-folded' : ''}`}>
      <Icon name={icon} size={13} />
      <div className="notice-main">
        {parts.title ? <span className="notice-title">{parts.title}</span> : null}
        {parts.body ? <span className="notice-body">{parts.body}</span> : null}
        {parts.foldable ? (
          <button className="notice-toggle" type="button" onClick={() => setOpen((value) => !value)}>
            {open ? '收起' : '展开全文'}
          </button>
        ) : null}
      </div>
    </div>
  )
}

const CONTEXT_GROUP_LABELS: Record<string, string> = {
  instructions: '提示词',
  skills: '技能',
  prompts: '提示模板',
  extensions: '扩展',
  tools: '工具'
}

const CONTEXT_GROUP_ICONS: Record<string, string> = {
  instructions: 'book',
  skills: 'sparkle',
  prompts: 'message',
  extensions: 'box',
  tools: 'wrench'
}

export const MessageView = memo(function MessageView({ item }: { item: UiItem }): ReactElement {
  // data-item-id 供轨迹面板「在对话中定位」用，包一层不影响原样式
  return (
    <div className="msg-anchor" data-item-id={item.id}>
      <MessageBody item={item} />
    </div>
  )
})

function processPreview(item: UiItem): string {
  if (item.kind === 'assistant') return item.text.trim() || item.thinking.replace(/\s+/g, ' ').trim()
  if (item.kind !== 'tool') return ''
  const args = item.args as Record<string, unknown> | undefined
  if (args && typeof args === 'object') {
    const value = args.command ?? args.path ?? args.file_path ?? args.pattern ?? args.query ?? args.url ?? args.name
    if (typeof value === 'string') return value.replace(/\s+/g, ' ').trim()
  }
  return item.toolName
}

export const ProcessGroup = memo(function ProcessGroup({ items }: { items: UiItem[] }): ReactElement {
  const [expanded, setExpanded] = useState(false)
  const last = items[items.length - 1]
  const preview = processPreview(last)

  return (
    <div className={`process-group ${expanded ? 'is-open' : ''}`}>
      <button
        className="process-group-head"
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span className="process-preview">{preview}</span>
        <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} />
      </button>
      {expanded ? (
        <div className="process-group-body">
          {items.map((item) => (
            <MessageView key={item.id} item={item} />
          ))}
        </div>
      ) : null}
    </div>
  )
})

function MessageBody({ item }: { item: UiItem }): ReactElement {
  switch (item.kind) {
    case 'user':
      return <UserMessage item={item} />
    case 'assistant':
      return <AssistantMessage item={item} />
    case 'tool':
      return (
        <div className="msg tool-msg">
          <ToolCard item={item} />
        </div>
      )
    case 'turn':
      return <TurnSummary item={item} />
    case 'notice':
      return <Notice item={item} />
    case 'bash':
      return <BashMessage item={item} />
    default:
      return <></>
  }
}
