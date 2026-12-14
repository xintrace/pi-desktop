import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { SubagentRun, TraceEvent, ToolDiff, ToolItem } from '../../../shared/protocol'
import { useAppStore, useWorkspace } from '../store/app-store'
import { Icon } from './Icon'
import { SubagentRunSummary, useSessionSubagentRuns, useSubagentRun } from './SubagentSummary'
import { formatDuration } from '../lib/duration'
import { dateLocale, formatTokens } from '../lib/format'

/** 轨迹里一条事件归到哪一类，决定颜色和图标 */
const KIND_META: Record<TraceEvent['kind'], { label: string; icon: string; tone: string }> = {
  user: { label: '用户', icon: 'message', tone: 'user' },
  // 「模型」会被设置页的词典条目翻成 Models，这里用「助手」避开，语义也清楚
  assistant: { label: '助手', icon: 'sparkle', tone: 'assistant' },
  thinking: { label: '思考', icon: 'thought', tone: 'thinking' },
  tool: { label: '工具', icon: 'terminal', tone: 'tool' },
  subagent: { label: '子代理', icon: 'users', tone: 'subagent' },
  context: { label: '上下文', icon: 'database', tone: 'context' },
  notice: { label: '提示', icon: 'alert', tone: 'notice' }
}

type Filter = 'all' | 'error' | 'file' | 'subagent' | 'approval'

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: '全部事件' },
  { id: 'error', label: '错误' },
  { id: 'file', label: '文件' },
  { id: 'subagent', label: '子代理' },
  { id: 'approval', label: '审批' }
]

function iconOf(event: TraceEvent): string {
  if (event.kind === 'tool') {
    if (isApproval(event)) return 'shield-check'
    const name = event.label.toLowerCase()
    if (name.includes('bash') || name.includes('shell')) return 'terminal'
    if (name.includes('edit') || name.includes('write')) return 'file'
    if (name.includes('read') || name.includes('grep') || name.includes('find')) return 'search'
    if (name.includes('web') || name.includes('fetch')) return 'external'
    if (name.includes('memory')) return 'sparkle'
  }
  return KIND_META[event.kind].icon
}

function isSubagent(event: TraceEvent): boolean {
  return event.kind === 'subagent'
}

function isFileEvent(event: TraceEvent): boolean {
  if (event.kind !== 'tool') return false
  return /edit|write|patch|ast_grep_replace|apply/i.test(event.label)
}

function isApproval(event: TraceEvent): boolean {
  return /approval|approve|授权|审批/i.test(`${event.label} ${event.detail ?? ''}`)
}

/** 框架内部工具：不是用户关心的实际动作，单独折叠，避免淹没真正的步骤 */
const META_TOOLS = new Set(['find_tools', 'use_tools'])

function isMetaTool(event: TraceEvent): boolean {
  return event.kind === 'tool' && META_TOOLS.has(event.label.trim().toLowerCase())
}

function matchesFilter(event: TraceEvent, filter: Filter): boolean {
  if (filter === 'all') return true
  if (filter === 'error') return !!event.isError
  if (filter === 'file') return isFileEvent(event)
  if (filter === 'subagent') return isSubagent(event)
  return isApproval(event)
}

function flat(text: string | undefined, limit: number): string {
  const value = (text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

interface TurnGroup {
  turn: number
  events: TraceEvent[]
  startedAt: number
  durationMs: number
  running: boolean
  tokens: number
  errors: number
  goal: string
  goalItemId?: string
  /** 这一轮最后一条模型回复：最能说明「做成了什么」 */
  outcome?: TraceEvent
  subagents: TraceEvent[]
  tools: TraceEvent[]
  metaTools: TraceEvent[]
  /** 思考与中间过程，默认收起 */
  process: TraceEvent[]
  changedFiles: string[]
}

function groupTurns(events: TraceEvent[], now: number, diffs: Map<string, ToolDiff>): TurnGroup[] {
  const map = new Map<number, TraceEvent[]>()
  for (const event of events) {
    const list = map.get(event.turn) ?? []
    list.push(event)
    map.set(event.turn, list)
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([turn, list]) => {
      const startedAt = Math.min(...list.map((item) => item.at))
      const running = list.some((item) => item.running)
      const endedAt = Math.max(...list.map((item) => item.at + (item.durationMs ?? 0)), running ? now : 0)
      const user = list.find((item) => item.kind === 'user')
      const assistants = list.filter((item) => item.kind === 'assistant' && item.detail?.trim())
      const changedFiles = [
        ...new Set(
          list
            // 命中 .gitignore 的文件不算这一轮改了什么
            .map((item) => {
              const diff = item.toolCallId ? diffs.get(item.toolCallId) : undefined
              return diff?.ignored ? undefined : diff?.path
            })
            .filter((path): path is string => !!path)
        )
      ]
      return {
        turn,
        events: list,
        startedAt,
        durationMs: Math.max(0, endedAt - startedAt),
        running,
        tokens: list.reduce((sum, item) => sum + (item.kind === 'assistant' ? item.tokens ?? 0 : 0), 0),
        errors: list.filter((item) => item.isError).length,
        goal: user?.label || '（未记录用户目标）',
        goalItemId: user?.itemId,
        outcome: assistants[assistants.length - 1],
        subagents: list.filter(isSubagent),
        tools: list.filter((item) => item.kind === 'tool' && !isMetaTool(item)),
        metaTools: list.filter(isMetaTool),
        process: list.filter(
          (item) =>
            item.kind === 'thinking' ||
            (item.kind === 'assistant' && item !== assistants[assistants.length - 1])
        ),
        changedFiles
      }
    })
}

/** 甘特图：保留按轮时间轴，作为可切换视图 */
function Timeline({
  groups,
  now,
  selectedId,
  onSelect
}: {
  groups: TurnGroup[]
  now: number
  selectedId: string | null
  onSelect: (event: TraceEvent) => void
}): ReactElement {
  return (
    <div className="trace-timeline">
      {groups.map(({ turn, events, startedAt, running }) => {
        const end = Math.max(
          ...events.map((item) => item.at + (item.durationMs ?? 0)),
          running ? now : 0
        )
        const total = Math.max(1, end - startedAt)
        return (
          <div key={turn} className="trace-lane">
            <span className="trace-lane-label">{`第 ${turn} 轮`}</span>
            <div className="trace-lane-track">
              {events.map((event) => {
                const left = ((event.at - startedAt) / total) * 100
                // 瞬时事件（用户消息、回复）时长为 0，给个最小宽度才看得见
                const width = Math.max(((event.durationMs ?? 0) / total) * 100, 0.8)
                // 贴着右边界的事件把左端往回挪一个条宽，避免整根条被裁到轨道外
                const clampedLeft = Math.min(Math.max(0, left), 100 - width)
                return (
                  <button
                    key={event.id}
                    type="button"
                    className={[
                      'trace-bar',
                      `is-${KIND_META[event.kind].tone}`,
                      event.isError ? 'is-error' : '',
                      selectedId === event.id ? 'is-selected' : ''
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    style={{ left: `${clampedLeft}%`, width: `${width}%` }}
                    title={`${event.label}${event.detail ? ` · ${event.detail}` : ''}`}
                    onClick={() => onSelect(event)}
                  />
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** 一步工具调用：默认一行，失败会顶到前面并标红 */
function StepRow({
  event,
  selected,
  onSelect
}: {
  event: TraceEvent
  selected: boolean
  onSelect: () => void
}): ReactElement {
  return (
    <button
      type="button"
      className={`trace-step ${selected ? 'is-selected' : ''} ${event.isError ? 'is-error' : ''}`}
      onClick={onSelect}
      title={`${event.label}${event.detail ? ` · ${event.detail}` : ''}`}
    >
      <span
        className={`trace-step-icon ${isApproval(event) ? 'is-approval' : event.kind === 'tool' ? 'is-tool' : ''}`}
      >
        <Icon name={iconOf(event)} size={11} />
      </span>
      <span className="trace-step-name">{event.label}</span>
      <span className="trace-step-detail">{event.detail ? flat(event.detail, 120) : ''}</span>
      {event.running ? (
        <span className="trace-step-time is-running">进行中</span>
      ) : event.durationMs !== undefined ? (
        <span className="trace-step-time">{formatDuration(event.durationMs)}</span>
      ) : null}
      {event.isError ? <span className="trace-step-bad">失败</span> : null}
    </button>
  )
}

function SubagentRow({
  event,
  run,
  task,
  onOpen
}: {
  event: TraceEvent
  run: SubagentRun | null
  task: string
  onOpen: () => void
}): ReactElement {
  const status = run?.status ?? (event.running ? 'running' : event.isError ? 'failed' : 'unknown')
  const label = run?.agent || event.subagentAgent || event.label
  return (
    <button type="button" className="trace-agent" onClick={onOpen}>
      <span className={`trace-agent-dot is-${status}`} />
      <span className="trace-agent-name">{label}</span>
      <span className="trace-agent-task">{flat(task, 90)}</span>
      <span className="trace-agent-meta">
        {status === 'running' ? '进行中' : status === 'ok' ? '完成' : status === 'failed' ? '失败' : ''}
        {run?.durationMs ? ` · ${formatDuration(run.durationMs)}` : ''}
        {run?.usage ? ` · ${formatTokens(run.usage.input + run.usage.output)} tok` : ''}
      </span>
      <Icon name="arrow-right" size={10} />
    </button>
  )
}

function TurnCard({
  group,
  selectedId,
  filter,
  workspace,
  runsById,
  tasksById,
  onSelect,
  onLocate,
  onOpenSubagent
}: {
  group: TurnGroup
  selectedId: string | null
  filter: Filter
  workspace: string | null
  runsById: Map<string, SubagentRun>
  tasksById: Map<string, string>
  onSelect: (event: TraceEvent) => void
  onLocate: (itemId: string) => void
  onOpenSubagent: (runId: string) => void
}): ReactElement {
  const [open, setOpen] = useState(true)
  const [showSteps, setShowSteps] = useState(false)
  const [showMeta, setShowMeta] = useState(false)
  const [showProcess, setShowProcess] = useState(false)
  const matching = group.events.filter((item) => matchesFilter(item, filter))
  const filtered = filter !== 'all'
  const steps = filtered
    ? matching.filter((item) => item.kind === 'tool')
    : group.events.filter((item) => item.kind === 'tool')
  const metaSteps = steps.filter(isMetaTool)
  // 筛错/筛文件时不做折叠，避免命中的内部工具被藏掉
  const realSteps = filtered ? steps : steps.filter((item) => !isMetaTool(item))
  const agents = filtered ? matching.filter(isSubagent) : group.subagents
  const outcome = group.outcome && (!filtered || matching.includes(group.outcome)) ? group.outcome : null
  // 失败步骤永远优先露出，其余按时间顺序
  const sortedSteps = [...realSteps].sort(
    (a, b) => Number(!!b.isError) - Number(!!a.isError) || a.at - b.at
  )
  const visibleSteps = showSteps ? sortedSteps : sortedSteps.slice(0, 6)
  // 轨迹里只展示工作区内的相对路径，避免整屏绝对路径
  const relative = (path: string): string =>
    workspace && path.startsWith(`${workspace}/`) ? path.slice(workspace.length + 1) : path

  return (
    <section className={`trace-turn ${open ? 'is-open' : ''} ${group.running ? 'is-running' : ''}`}>
      <button type="button" className="trace-turn-head" onClick={() => setOpen((value) => !value)}>
        <span className={`trace-turn-chevron ${open ? 'is-open' : ''}`}>
          <Icon name="chevron-right" size={11} />
        </span>
        <span className="trace-turn-index">{`第 ${group.turn} 轮`}</span>
        {/* 展开时目标在正文里完整显示，头部不再重复同一句话 */}
        {!open ? (
          <span className="trace-turn-goal" title={group.goal}>
            {group.goal}
          </span>
        ) : (
          <span className="trace-turn-goal is-empty" />
        )}
        <span className="trace-turn-meta">
          {group.running ? <span className="trace-turn-live">进行中</span> : null}
          {group.errors > 0 ? <span className="trace-turn-bad">{`${group.errors} 失败`}</span> : null}
          {group.subagents.length > 0 ? (
            <span className="trace-turn-agent">{`${group.subagents.length} 子代理`}</span>
          ) : null}
          {group.tools.length + group.metaTools.length > 0 ? (
            <span>{`${group.tools.length + group.metaTools.length} 工具`}</span>
          ) : null}
          {group.changedFiles.length > 0 ? <span>{`${group.changedFiles.length} 文件`}</span> : null}
          {group.tokens > 0 ? <span>{formatTokens(group.tokens)} tok</span> : null}
          <span>{formatDuration(group.durationMs)}</span>
        </span>
      </button>
      {open ? (
        <div className="trace-turn-body">
          <div className="trace-turn-section">
            <span className="trace-turn-label">目标</span>
            <button
              type="button"
              className="trace-turn-goal-row"
              onClick={() => group.goalItemId && onLocate(group.goalItemId)}
              title="在对话中定位这条消息"
            >
              <Icon name="message" size={11} />
              <span>{group.goal}</span>
            </button>
          </div>

          {outcome ? (
            <div className="trace-turn-section">
              <span className="trace-turn-label">结果</span>
              <button type="button" className="trace-turn-outcome" onClick={() => onSelect(outcome)}>
                <span className="trace-turn-outcome-text">{flat(outcome.detail, 220)}</span>
                <Icon name="chevron-right" size={10} />
              </button>
            </div>
          ) : null}

          {agents.length > 0 ? (
            <div className="trace-turn-section">
              <span className="trace-turn-label">子代理</span>
              <div className="trace-agents">
                {agents.map((event) => {
                  const run = event.subagentRunId ? runsById.get(event.subagentRunId) ?? null : null
                  return (
                    <SubagentRow
                      key={event.id}
                      event={event}
                      run={run}
                      task={
                        (event.subagentRunId ? tasksById.get(event.subagentRunId) : '') ||
                        (run?.task && run.task !== '[prompt redacted]' ? run.task : '') ||
                        event.detail ||
                        ''
                      }
                      onOpen={() =>
                        event.subagentRunId
                          ? onOpenSubagent(event.subagentRunId)
                          : onSelect(event)
                      }
                    />
                  )
                })}
              </div>
            </div>
          ) : null}

          {group.changedFiles.length > 0 ? (
            <div className="trace-turn-section">
              <span className="trace-turn-label">改动文件</span>
              <div className="trace-turn-files">
                {group.changedFiles.slice(0, 6).map((file) => (
                  <span className="trace-turn-file" key={file} title={relative(file)}>
                    {relative(file)}
                  </span>
                ))}
                {group.changedFiles.length > 6 ? (
                  <span className="trace-turn-file is-more">{`+${group.changedFiles.length - 6}`}</span>
                ) : null}
              </div>
            </div>
          ) : null}

          {visibleSteps.length > 0 ? (
            <div className="trace-turn-section">
              <span className="trace-turn-label">{`步骤 · ${sortedSteps.length}`}</span>
              <div className="trace-steps">
                {visibleSteps.map((event) => (
                  <StepRow
                    key={event.id}
                    event={event}
                    selected={selectedId === event.id}
                    onSelect={() => onSelect(event)}
                  />
                ))}
              </div>
              {sortedSteps.length > 6 ? (
                <button type="button" className="trace-turn-more" onClick={() => setShowSteps((v) => !v)}>
                  {showSteps ? '收起步骤' : `展开其余 ${sortedSteps.length - 6} 步`}
                </button>
              ) : null}
            </div>
          ) : null}

          {!filtered && metaSteps.length > 0 ? (
            <div className="trace-turn-section is-full">
              <button
                type="button"
                className="trace-turn-process-toggle"
                onClick={() => setShowMeta((value) => !value)}
              >
                <Icon name={showMeta ? 'chevron-down' : 'chevron-right'} size={10} />
                {`内部工具 · ${metaSteps.length}`}
              </button>
              {showMeta ? (
                <div className="trace-steps">
                  {metaSteps.map((event) => (
                    <StepRow
                      key={event.id}
                      event={event}
                      selected={selectedId === event.id}
                      onSelect={() => onSelect(event)}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {!filtered && group.process.length > 0 ? (
            <div className="trace-turn-section is-full">
              <button
                type="button"
                className="trace-turn-process-toggle"
                onClick={() => setShowProcess((value) => !value)}
              >
                <Icon name={showProcess ? 'chevron-down' : 'chevron-right'} size={10} />
                {`过程 · ${group.process.length} 条思考与中间回复`}
              </button>
              {showProcess ? (
                <div className="trace-process">
                  {group.process.map((event) => (
                    <button
                      type="button"
                      className="trace-process-item"
                      key={event.id}
                      onClick={() => onSelect(event)}
                    >
                      <span className={`trace-process-kind is-${KIND_META[event.kind].tone}`}>
                        {KIND_META[event.kind].label}
                      </span>
                      <span>{flat(event.detail, 160)}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {filtered && matching.length === 0 ? (
            <p className="trace-turn-empty">没有符合当前筛选的事件</p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

/** 右侧详情抽屉：点开才出现，避免长期挤占列表宽度 */
function EventDetail({
  event,
  tool,
  onClose,
  onLocate,
  onOpenSubagent
}: {
  event: TraceEvent
  tool: ToolItem | null
  onClose: () => void
  onLocate: () => void
  onOpenSubagent: (runId: string) => void
}): ReactElement {
  const [showOutput, setShowOutput] = useState(false)
  const locale = useAppStore((state) => state.locale)
  const output = tool?.output ?? ''
  const subagentRun = useSubagentRun(event.subagentRunId, event.subagentAgent)
  return (
    <aside className="trace-detail">
      <div className="trace-detail-head">
        <span className={`trace-kind is-${KIND_META[event.kind].tone}`}>
          <Icon name={iconOf(event)} size={11} />
          {KIND_META[event.kind].label}
        </span>
        <span className="trace-detail-status">{event.isError ? '失败' : event.running ? '进行中' : '已完成'}</span>
        <button type="button" className="trace-detail-close" title="关闭" onClick={onClose}>
          <Icon name="x" size={12} />
        </button>
      </div>
      <div className="trace-detail-actions">
        {event.itemId ? (
          <button className="trace-locate" type="button" onClick={onLocate}>
            <Icon name="message" size={11} />
            在对话中定位
          </button>
        ) : null}
        {event.kind === 'subagent' && event.subagentRunId ? (
          <button
            className="trace-locate"
            type="button"
            onClick={() => onOpenSubagent(event.subagentRunId!)}
          >
            <Icon name="users" size={11} />
            打开子代理详情
          </button>
        ) : null}
      </div>
      {event.kind === 'subagent' ? (
        <SubagentRunSummary
          run={subagentRun}
          agentLabel={event.subagentAgent || event.label}
          onOpen={() => event.subagentRunId && onOpenSubagent(event.subagentRunId)}
        />
      ) : null}
      <div className="trace-detail-rows">
        <span>标签</span>
        <span>{event.label}</span>
        <span>轮次</span>
        <span>{`第 ${event.turn} 轮`}</span>
        <span>开始时间</span>
        <span>{new Date(event.at).toLocaleTimeString(dateLocale(locale))}</span>
        <span>耗时</span>
        <span>
          {event.running
            ? '进行中'
            : event.durationMs !== undefined
              ? formatDuration(event.durationMs)
              : '—'}
        </span>
        {event.tokens ? (
          <>
            <span>输出 token</span>
            <span>{formatTokens(event.tokens)}</span>
          </>
        ) : null}
      </div>
      {event.detail ? (
        <div className="trace-detail-block">
          <span className="trace-detail-label">摘要</span>
          <pre className="trace-pre">{event.detail}</pre>
        </div>
      ) : null}
      {tool ? (
        <>
          <div className="trace-detail-block">
            <span className="trace-detail-label">参数</span>
            <pre className="trace-pre">{JSON.stringify(tool.args, null, 2)?.slice(0, 4000) ?? '—'}</pre>
          </div>
          <div className="trace-detail-block">
            <div className="trace-detail-block-head">
              <span className="trace-detail-label">结果</span>
              {output.length > 2000 ? (
                <button type="button" className="trace-link" onClick={() => setShowOutput((value) => !value)}>
                  {showOutput ? '收起' : '查看完整输出'}
                </button>
              ) : null}
            </div>
            <pre className="trace-pre">
              {showOutput
                ? output.slice(0, 40000)
                : output.slice(0, 2000) || (tool.status === 'running' ? '执行中…' : '没有输出')}
            </pre>
          </div>
        </>
      ) : null}
    </aside>
  )
}

export function TracePanel(): ReactElement {
  const { trace, messages, sessionLoading, usage, sessionTokens, session } = useWorkspace()
  const setMainView = useAppStore((state) => state.setMainView)
  const openSubagentRun = useAppStore((state) => state.openSubagentRun)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [view, setView] = useState<'turns' | 'timeline'>('turns')
  const [now, setNow] = useState(() => Date.now())
  const listRef = useRef<HTMLDivElement | null>(null)
  const runs = useSessionSubagentRuns()

  const running = trace.some((item) => item.running)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [running])

  const diffs = useMemo(() => {
    const map = new Map<string, ToolDiff>()
    for (const item of messages) {
      if (item.kind === 'tool' && item.diff) map.set(item.toolCallId, item.diff)
    }
    return map
  }, [messages])
  const runsById = useMemo(() => {
    const map = new Map<string, SubagentRun>()
    for (const run of runs) map.set(run.runId, run)
    return map
  }, [runs])
  /** 产物里的 task 可能被脱敏，用会话里 subagent 工具参数补回来 */
  const tasksById = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of messages) {
      if (item.kind !== 'tool' || !item.subagentRunId) continue
      const args = item.args as Record<string, unknown> | undefined
      const task = typeof args?.task === 'string' ? args.task : ''
      if (task) map.set(item.subagentRunId, task)
    }
    return map
  }, [messages])
  const groups = useMemo(() => groupTurns(trace, now, diffs), [trace, now, diffs])
  // 详情只在用户点开时出现；选中项被新会话清空后自动回落到无
  const selected = useMemo(
    () => (selectedId ? trace.find((item) => item.id === selectedId) ?? null : null),
    [trace, selectedId]
  )
  const selectedTool = useMemo(() => {
    if (!selected?.toolCallId) return null
    return (
      messages.find(
        (item): item is ToolItem => item.kind === 'tool' && item.toolCallId === selected.toolCallId
      ) ?? null
    )
  }, [messages, selected])

  const stats = useMemo(() => {
    const tools = trace.filter((item) => item.kind === 'tool').length
    const errors = trace.filter((item) => item.isError).length
    const subagents = trace.filter(isSubagent).length
    // 被 .gitignore 排除的文件不计入「改动文件」统计
    const files = new Set(
      [...diffs.values()].filter((diff) => !diff.ignored).map((diff) => diff.path).filter(Boolean)
    ).size
    const tokens = usage?.totalTokens ?? sessionTokens
    const cost = usage?.cost ?? 0
    const startedAt = trace.length > 0 ? Math.min(...trace.map((item) => item.at)) : 0
    const endedAt = Math.max(...trace.map((item) => item.at + (item.durationMs ?? 0)), running ? now : 0)
    return {
      turns: groups.length,
      tools,
      errors,
      subagents,
      files,
      tokens,
      cost,
      elapsed: startedAt > 0 ? Math.max(0, endedAt - startedAt) : 0
    }
  }, [trace, diffs, groups.length, usage, sessionTokens, running, now])

  if (sessionLoading) {
    return (
      <div className="trace-empty">
        <span className="spinner" />
        加载中…
      </div>
    )
  }

  if (trace.length === 0) {
    return (
      <div className="trace-empty">
        <Icon name="clock" size={20} />
        <p>这个会话还没有执行记录</p>
        <button type="button" className="trace-back" onClick={() => setMainView('chat')}>
          回到对话
        </button>
      </div>
    )
  }

  /** 回到对话并滚到对应那条消息 */
  const locate = (itemId: string): void => {
    setMainView('chat')
    // 等对话渲染完再滚，否则节点还没挂上
    window.setTimeout(() => {
      const el = document.querySelector(`[data-item-id="${itemId}"]`)
      if (!el) return
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      el.classList.add('is-located')
      window.setTimeout(() => el.classList.remove('is-located'), 1600)
    }, 120)
  }

  return (
    <div className="trace-panel">
      <div className="trace-head">
        <div className="trace-title">
          执行轨迹
          <span className="trace-sub">{`${stats.turns} 轮 · ${trace.length} 个事件`}</span>
        </div>
        <div className="trace-head-actions">
          <div className="trace-view-switch">
            <button
              type="button"
              className={view === 'turns' ? 'is-active' : ''}
              onClick={() => setView('turns')}
            >
              按轮
            </button>
            <button
              type="button"
              className={view === 'timeline' ? 'is-active' : ''}
              onClick={() => setView('timeline')}
            >
              时间线
            </button>
          </div>
          <button type="button" className="trace-back" onClick={() => setMainView('chat')}>
            <Icon name="chevron-left" size={12} />
            回到对话
          </button>
        </div>
      </div>

      <div className="trace-overview">
        <div className="trace-stat">
          <span className="trace-stat-value">{stats.turns}</span>
          <span className="trace-stat-label">轮次</span>
        </div>
        <div className="trace-stat">
          <span className="trace-stat-value">{stats.tools}</span>
          <span className="trace-stat-label">工具调用</span>
        </div>
        <div className={`trace-stat ${stats.errors > 0 ? 'is-bad' : ''}`}>
          <span className="trace-stat-value">{stats.errors}</span>
          <span className="trace-stat-label">失败</span>
        </div>
        <div className="trace-stat">
          <span className="trace-stat-value">{stats.subagents}</span>
          <span className="trace-stat-label">子代理</span>
        </div>
        <div className="trace-stat">
          <span className="trace-stat-value">{stats.files}</span>
          <span className="trace-stat-label">文件改动</span>
        </div>
        <div className="trace-stat">
          <span className="trace-stat-value">{formatTokens(stats.tokens)}</span>
          <span className="trace-stat-label">Token</span>
        </div>
        {stats.cost > 0 ? (
          <div className="trace-stat">
            <span className="trace-stat-value">{`$${stats.cost.toFixed(3)}`}</span>
            <span className="trace-stat-label">成本</span>
          </div>
        ) : null}
        <div className="trace-stat">
          <span className="trace-stat-value">{formatDuration(stats.elapsed)}</span>
          <span className="trace-stat-label">总耗时</span>
        </div>
      </div>

      <div className="trace-filters">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`trace-filter ${filter === item.id ? 'is-active' : ''}`}
            onClick={() => setFilter(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {view === 'timeline' ? (
        <Timeline
          groups={groups}
          now={now}
          selectedId={selected?.id ?? null}
          onSelect={(item) => setSelectedId(item.id)}
        />
      ) : null}

      <div className={`trace-body ${view === 'timeline' ? 'is-timeline' : ''}`}>
        <div className="trace-list-wrap" ref={listRef}>
          {groups.map((group) => (
            <TurnCard
              key={group.turn}
              group={group}
              selectedId={selected?.id ?? null}
              filter={filter}
              workspace={session?.cwd ?? null}
              runsById={runsById}
              tasksById={tasksById}
              onSelect={(item) => setSelectedId(item.id)}
              onLocate={locate}
              onOpenSubagent={openSubagentRun}
            />
          ))}
        </div>
        {selected ? (
          <EventDetail
            key={selected.id}
            event={selected}
            tool={selectedTool}
            onClose={() => setSelectedId(null)}
            onLocate={() => selected.itemId && locate(selected.itemId)}
            onOpenSubagent={openSubagentRun}
          />
        ) : null}
      </div>
    </div>
  )
}
