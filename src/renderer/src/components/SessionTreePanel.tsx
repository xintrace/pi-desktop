import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement
} from 'react'
import { useAppStore, useWorkspace } from '../store/app-store'
import type { SessionTreeEntryInfo } from '../../../shared/protocol'
import { Icon } from './Icon'
import {
  buildTreeRows,
  cleanRowText,
  countForks,
  splitHighlight,
  treePrefix,
  TREE_FILTERS,
  type TreeFilter
} from '../lib/session-tree'

const KIND_LABEL: Record<SessionTreeEntryInfo['kind'], string> = {
  system: '系统',
  user: '你',
  assistant: '助手',
  tool: '工具',
  compaction: '压缩',
  branch_summary: '分支摘要',
  custom: '扩展',
  custom_message: '扩展消息',
  label: '标签',
  session_info: '会话',
  model_change: '模型',
  thinking_level_change: '思考',
  usage: '用量',
  context_edit: '上下文',
  other: '记录'
}

/** 左侧色条用来区分角色，靠色彩而非再塞一个标签 */
const KIND_TONE: Record<SessionTreeEntryInfo['kind'], string> = {
  system: 'muted',
  user: 'user',
  assistant: 'assistant',
  tool: 'tool',
  compaction: 'summary',
  branch_summary: 'summary',
  custom: 'muted',
  custom_message: 'muted',
  label: 'muted',
  session_info: 'muted',
  model_change: 'muted',
  thinking_level_change: 'muted',
  usage: 'muted',
  context_edit: 'muted',
  other: 'muted'
}

/** 每行的「标题」：工具行显示工具名，其余用正文 */
function rowHeadText(node: SessionTreeEntryInfo): string {
  const text = cleanRowText(node.text ?? '')
  if (text) return text
  if (node.kind === 'user') return '（空消息）'
  if (node.kind === 'assistant') {
    if (node.isError) return '（这一轮出错）'
    // 只有工具调用的助手消息：列出工具名，比一句「只有工具调用」有用
    if (node.tools?.length) return node.tools.join(' · ')
    return '（只有工具调用）'
  }
  if (node.kind === 'tool') return node.toolName ? `${node.toolName} 完成` : '工具结果'
  // 类型标签已经在前面显示过一次了，正文空白时不再重复
  return ''
}

/** 时间只做粗粒度提示：同一天看时分，跨天看月日 */
function shortTime(at: number, now: number): string {
  if (!at) return ''
  const date = new Date(at)
  const sameDay = new Date(now).toDateString() === date.toDateString()
  const pad = (value: number): string => String(value).padStart(2, '0')
  if (sameDay) return `${pad(date.getHours())}:${pad(date.getMinutes())}`
  return `${date.getMonth() + 1}/${date.getDate()}`
}

export function SessionTreePanel(): ReactElement {
  const { session, streaming } = useWorkspace()
  const entries = useAppStore((state) => state.sessionTree)
  const loading = useAppStore((state) => state.sessionTreeLoading)
  const load = useAppStore((state) => state.loadSessionTree)
  const navigate = useAppStore((state) => state.navigateTree)

  const [filter, setFilter] = useState<TreeFilter>('conversation')
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const currentRowRef = useRef<HTMLDivElement | null>(null)

  const rows = useMemo(
    () => buildTreeRows(entries, { filter, query, collapsed }),
    [entries, filter, query, collapsed]
  )
  const now = Date.now()
  const currentRow = rows.find((row) => row.node.current)
  const selectedRow = rows.find((row) => row.node.id === selectedId) ?? null
  const total = useMemo(() => {
    let count = 0
    const walk = (nodes: SessionTreeEntryInfo[]): void => {
      for (const node of nodes) {
        count += 1
        walk(node.children)
      }
    }
    walk(entries)
    return count
  }, [entries])

  // 换会话、换过滤条件时，选中项跟着当前位置走，避免停在一个已经看不见的节点上
  useEffect(() => {
    setSelectedId(currentRow?.node.id ?? null)
    // 只在「当前位置」变化时重置选择，用户自己挪动选择不该被打断
  }, [currentRow?.node.id])

  // 打开就滚到当前位置：几百个节点的树从顶上开始看没有意义
  useEffect(() => {
    if (loading || !currentRowRef.current) return
    currentRowRef.current.scrollIntoView({ block: 'center' })
  }, [loading, currentRow?.node.id, filter])

  const toggleFold = useCallback((id: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const jumpToCurrent = (): void => {
    currentRowRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setSelectedId(currentRow?.node.id ?? null)
  }

  /** 选中项上下移动：用可见行列表当导航顺序，折叠起来的子树自动跳过 */
  const moveSelection = (step: number): void => {
    if (rows.length === 0) return
    const index = rows.findIndex((row) => row.node.id === selectedId)
    const nextIndex = Math.max(0, Math.min(rows.length - 1, (index < 0 ? 0 : index + step)))
    const next = rows[nextIndex]
    if (!next) return
    setSelectedId(next.node.id)
    const id = next.node.id
    listRef.current
      ?.querySelector<HTMLElement>(`[data-tree-row="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveSelection(1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveSelection(-1)
    } else if (event.key === 'Enter' && selectedRow && !selectedRow.node.current && !streaming) {
      event.preventDefault()
      navigate(selectedRow.node.id, !event.shiftKey)
    } else if (event.key === 'ArrowRight' && selectedRow?.childCount && selectedRow.folded) {
      event.preventDefault()
      toggleFold(selectedRow.node.id)
    } else if (event.key === 'ArrowLeft' && selectedRow?.childCount && !selectedRow.folded) {
      event.preventDefault()
      toggleFold(selectedRow.node.id)
    }
  }

  const empty = !session
  const anyFoldable = rows.some((row) => row.childCount > 0)

  return (
    <section className="panel-view session-tree-view">
      <header className="panel-head">
        <div className="session-tree-heading">
          <div className="panel-title">会话树</div>
          <div className="panel-sub">
            {empty
              ? '回到任意一条消息继续；旧分支不会被删除。'
              : `${total} 个节点 · 当前视图 ${rows.length} 行${
                  countForks(rows) > 0 ? ` · ${countForks(rows)} 个分叉` : ''
                }`}
          </div>
        </div>
        <div className="session-tree-head-actions">
          {anyFoldable ? (
            <button
              className="settings-ghost"
              type="button"
              onClick={() =>
                setCollapsed((previous) => {
                  if (previous.size > 0) return new Set()
                  // 一键收起：把所有有子节点的行都折起来，只留顶层
                  return new Set(rows.filter((row) => row.childCount > 0).map((row) => row.node.id))
                })
              }
            >
              {collapsed.size > 0 ? '全部展开' : '全部收起'}
            </button>
          ) : null}
          <button
            className="settings-ghost"
            type="button"
            onClick={jumpToCurrent}
            disabled={!currentRow}
            title="滚动到当前位置"
          >
            <Icon name="pin" size={12} />
            当前位置
          </button>
          <button className="settings-ghost" type="button" onClick={load} disabled={loading}>
            <Icon name="refresh" size={13} />
            刷新
          </button>
        </div>
      </header>

      <div className="session-tree-toolbar">
        <div className="segmented session-tree-filters" role="tablist" aria-label="过滤会话树">
          {TREE_FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={filter === item.id}
              className={filter === item.id ? 'is-active' : ''}
              title={item.hint}
              onClick={() => setFilter(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <label className="session-tree-search">
          <Icon name="search" size={12} />
          <input
            value={query}
            placeholder="搜索消息、标签或工具名"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                setQuery('')
              }
            }}
          />
          {query ? (
            <button type="button" title="清除搜索" onClick={() => setQuery('')}>
              <Icon name="x" size={11} />
            </button>
          ) : null}
        </label>
      </div>

      {empty ? (
        <div className="panel-empty">先打开一个会话。</div>
      ) : loading && rows.length === 0 ? (
        <div className="panel-empty">正在读取会话树…</div>
      ) : rows.length === 0 ? (
        <div className="panel-empty">
          {query ? '没有匹配的节点，换个关键词或切到「全部记录」。' : '这个会话还没有可导航的节点。'}
        </div>
      ) : (
        <div
          className="session-tree-list"
          ref={listRef}
          tabIndex={0}
          role="tree"
          aria-label="会话树"
          onKeyDown={onKeyDown}
        >
          {rows.map((row) => {
            const { node } = row
            const selected = node.id === selectedId
            const head = rowHeadText(node)
            const segments = splitHighlight(head, query)
            return (
              <div
                key={node.id}
                ref={node.current ? currentRowRef : undefined}
                data-tree-row={node.id}
                role="treeitem"
                aria-selected={selected}
                aria-level={row.depth + 1}
                aria-expanded={row.childCount > 0 ? !row.folded : undefined}
                className={[
                  'session-tree-row',
                  `tone-${KIND_TONE[node.kind]}`,
                  node.active ? 'is-active' : '',
                  node.current ? 'is-current' : '',
                  selected ? 'is-selected' : '',
                  row.contextOnly ? 'is-context' : '',
                  row.folded ? 'is-folded' : ''
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => setSelectedId(node.id)}
                onDoubleClick={() => {
                  if (!node.current && !streaming) navigate(node.id, true)
                }}
              >
                <span className="session-tree-prefix" aria-hidden="true">
                  {treePrefix(row)}
                </span>
                {row.childCount > 0 ? (
                  <button
                    type="button"
                    className="session-tree-fold"
                    title={row.folded ? `展开 ${row.childCount} 个后续节点` : '收起这段后续'}
                    aria-label={row.folded ? '展开' : '收起'}
                    onClick={(event) => {
                      event.stopPropagation()
                      toggleFold(node.id)
                    }}
                  >
                    <Icon name={row.folded ? 'chevron-right' : 'chevron-down'} size={11} />
                  </button>
                ) : (
                  <span className="session-tree-fold is-empty" aria-hidden="true" />
                )}
                {/* 工具行直接显示工具名，比「工具」标签 + 名字少一个多余的块 */}
                {node.kind === 'tool' && node.toolName ? (
                  <span className="session-tree-kind kind-tool session-tree-tool">{node.toolName}</span>
                ) : (
                  <span className={`session-tree-kind kind-${node.kind}`}>{KIND_LABEL[node.kind]}</span>
                )}
                {node.label ? <span className="session-tree-label">{node.label}</span> : null}
                <span className="session-tree-text" title={head}>
                  {segments.map((segment, index) =>
                    segment.hit ? (
                      <mark key={index}>{segment.text}</mark>
                    ) : (
                      <span key={index}>{segment.text}</span>
                    )
                  )}
                </span>
                {row.folded ? (
                  <span className="session-tree-count" title={`收起 ${row.childCount} 个后续节点`}>
                    +{row.childCount}
                  </span>
                ) : null}
                {node.current ? <span className="session-tree-current">当前位置</span> : null}
                <span className="session-tree-time">{shortTime(node.at, now)}</span>
                {!node.current ? (
                  <span className="session-tree-actions">
                    <button
                      type="button"
                      title="切换到这个节点；旧分支保留，并生成摘要"
                      disabled={streaming}
                      onClick={(event) => {
                        event.stopPropagation()
                        navigate(node.id, true)
                      }}
                    >
                      带摘要跳转
                    </button>
                    <button
                      type="button"
                      title="切换到这个节点；不生成摘要"
                      disabled={streaming}
                      onClick={(event) => {
                        event.stopPropagation()
                        navigate(node.id, false)
                      }}
                    >
                      跳转
                    </button>
                  </span>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
      {entries.length > 0 ? (
        <div className="panel-hint">
          {streaming
            ? '当前正在运行，等这一轮结束再切换分支。'
            : '双击或 Enter 带摘要跳转，Shift+Enter 直接跳转；↑↓ 移动，←→ 折叠。'}
        </div>
      ) : null}
    </section>
  )
}
