import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import type { BoardStatus, BoardTask, UsageReportRow, WorkbenchAction, WorkbenchMemory, WorkbenchSnapshot } from '../../../shared/protocol'
import { useAppStore, useWorkspace, workspaceName } from '../store/app-store'
import { formatTokens } from '../lib/format'
import { Icon } from './Icon'

const columns: Array<{ id: BoardStatus; label: string }> = [
  { id: 'pending', label: '待开始' }, { id: 'running', label: '执行中' },
  { id: 'blocked', label: '需处理' }, { id: 'review', label: '待确认' }, { id: 'done', label: '已完成' }
]
function useWorkbench() {
  const [data, setData] = useState<WorkbenchSnapshot | null>(null)
  const [error, setError] = useState('')
  const refresh = useCallback(async () => {
    try { setData(await window.pi.workbench()); setError('') }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  const update = async (action: WorkbenchAction): Promise<boolean> => {
    try { setData(await window.pi.updateWorkbench(action)); setError(''); return true }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); return false }
  }
  return { data, error, refresh, update }
}
function PanelHead({ title, detail, children, embedded = false }: { title: string; detail: string; children?: ReactElement | ReactElement[]; embedded?: boolean }): ReactElement {
  const setMainView = useAppStore(s => s.setMainView)
  if (embedded) return <div className="settings-section-head"><div><h2>{title}</h2><p>{detail}</p></div><div className="settings-actions">{children}</div></div>
  return <div className="trace-head"><div className="trace-title">{title}<span className="trace-sub">{detail}</span></div>
    <div className="trace-head-actions">{children}{embedded ? null : <button className="trace-back" type="button" onClick={() => setMainView('chat')}><Icon name="chevron-left" size={12} /> 回到对话</button>}</div>
  </div>
}
function Choices<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void
}): ReactElement {
  return <div className="segmented workbench-choices" role="group" aria-label={label}>
    {options.map(option => <button key={option.value} type="button" className={value === option.value ? 'is-active' : ''}
      aria-pressed={value === option.value} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>
}
function ErrorLine({ error }: { error: string }): ReactElement | null {
  return error ? <p className="workbench-error" role="alert">{error}</p> : null
}
export function BoardPanel(): ReactElement {
  const { data, error, refresh, update } = useWorkbench()
  const active = useAppStore(s => s.active)
  const recent = useAppStore(s => s.recentWorkspaces)
  const switchWorkspace = useAppStore(s => s.switchWorkspace)
  const openSession = useAppStore(s => s.openSession)
  const [editor, setEditor] = useState<{ id?: string; title: string; instruction: string; workspace: string; status: BoardStatus } | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const running = data?.tasks.some(t => t.status === 'running')
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => void refresh(), 2000)
    return () => window.clearInterval(timer)
  }, [running, refresh])
  const save = async (): Promise<void> => {
    if (!editor) return
    setBusy(true)
    if (await update({ type: 'save-task', task: editor })) setEditor(null)
    setBusy(false)
  }
  const open = async (task: BoardTask): Promise<void> => {
    if (!task.sessionFile) return
    if (active !== task.workspace) await switchWorkspace(task.workspace)
    if (useAppStore.getState().active === task.workspace) openSession(task.sessionFile)
  }
  return <div className="scheduled-panel"><PanelHead title="任务中心" detail={`${data?.tasks.length ?? 0} 个任务`}>
    <button className="settings-button" type="button" onClick={() => setEditor({ title: '', instruction: '', workspace: active ?? '', status: 'pending' })}><Icon name="plus" size={14} /> 新建任务</button>
  </PanelHead><div className="workbench-body"><ErrorLine error={error} />
    <div className="workbench-board">{columns.map(column => {
      const tasks = data?.tasks.filter(t => t.status === column.id) ?? []
      return <section className="workbench-column" key={column.id}><h3>{column.label} <span>{tasks.length}</span></h3>
        {tasks.map(task => <article className="workbench-card" key={task.id}><strong>{task.title}</strong>
          <small>{workspaceName(task.workspace)}</small><p>{task.instruction}</p>
          {task.currentStep ? <small>{task.currentStep}</small> : null}
          {task.progress ? <div className="workbench-progress"><small>进度 {task.progress.completed}/{task.progress.total}</small>
            <div className="task-progress"><span style={{ width: `${100 * task.progress.completed / Math.max(1, task.progress.total)}%` }} /></div></div> : null}
          {task.error ? <p className="workbench-error">{task.error}</p> : null}
          <div className="workbench-actions">
            {task.status === 'running' ? <button className="settings-ghost" onClick={() => void update({ type: 'stop-task', id: task.id })}>停止</button> : null}
            {task.status !== 'running' ? <><button className="settings-ghost" onClick={() => setEditor({ ...task })}>编辑</button>
              {(task.status === 'pending' || task.status === 'blocked') ? <button className="settings-ghost" onClick={() => void update({ type: 'start-task', id: task.id })}>运行</button> : null}
              {task.status === 'review' ? <button className="settings-ghost" onClick={() => void update({ type: 'save-task', task: { ...task, status: 'done' } })}>确认完成</button> : null}
              {confirmDelete === task.id ? <><button className="settings-ghost is-danger" onClick={() => { void update({ type: 'delete-task', id: task.id }); setConfirmDelete(null) }}>确认删除</button>
                <button className="settings-ghost" onClick={() => setConfirmDelete(null)}>取消</button></> :
                <button className="settings-ghost is-danger" onClick={() => setConfirmDelete(task.id)}>删除</button>}</> : null}
            {task.sessionFile && task.status !== 'running' ? <button className="settings-ghost" onClick={() => void open(task)}>打开会话</button> : null}
          </div>
        </article>)}{tasks.length === 0 ? <small className="workbench-muted">暂无任务</small> : null}
      </section>
    })}</div>
  </div>{editor ? <div className="modal-overlay"><form className="modal add-modal" onSubmit={e => { e.preventDefault(); void save() }}>
    <div className="modal-head"><span className="modal-title">{editor.id ? '编辑任务' : '新建任务'}</span><button type="button" className="icon-button" onClick={() => setEditor(null)}><Icon name="x" size={14} /></button></div>
    <div className="add-modal-body workbench-form"><label>标题<input required className="settings-input" value={editor.title} onChange={e => setEditor({ ...editor, title: e.target.value })} /></label>
      <label>工作区<input required className="settings-input" value={editor.workspace} onChange={e => setEditor({ ...editor, workspace: e.target.value })} /></label>
      <div className="workbench-workspaces">{[...new Set([active, ...recent].filter((v): v is string => !!v))].map(v => <button key={v} type="button" className={`settings-ghost ${editor.workspace === v ? 'is-active' : ''}`} title={v} onClick={() => setEditor({ ...editor, workspace: v })}>{workspaceName(v)}</button>)}</div>
      <label>任务内容<textarea required className="settings-input" rows={5} value={editor.instruction} onChange={e => setEditor({ ...editor, instruction: e.target.value })} /></label>
      <div className="workbench-field"><span>状态</span><Choices label="任务状态" value={editor.status} options={columns.filter(c => c.id !== 'running').map(c => ({ value: c.id, label: c.label }))} onChange={status => setEditor({ ...editor, status })} /></div><ErrorLine error={error} /></div>
    <div className="modal-foot"><button type="button" className="settings-ghost" onClick={() => setEditor(null)}>取消</button><button className="settings-button" disabled={busy}>保存</button></div>
  </form></div> : null}</div>
}

export function UsagePanel({ embedded = false }: { embedded?: boolean }): ReactElement {
  const [days, setDays] = useState(30)
  const [rows, setRows] = useState<UsageReportRow[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let live = true; setLoading(true)
    window.pi.usageReport(days).then(r => { if (live) { setRows(r); setError('') } })
      .catch(e => { if (live) setError(String(e instanceof Error ? e.message : e)) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [days])
  const summary = useMemo(() => {
    const totals = { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0 }
    const byDay = new Map<string, number>(); const byModel = new Map<string, { provider: string; model: string; requests: number; tokens: number; cost: number }>()
    for (const r of rows) {
      totals.requests += r.requests; totals.input += r.input; totals.output += r.output; totals.cacheRead += r.cacheRead; totals.cacheWrite += r.cacheWrite; totals.totalTokens += r.totalTokens; totals.cost += r.cost
      byDay.set(r.date, (byDay.get(r.date) ?? 0) + r.totalTokens)
      const key = JSON.stringify([r.provider, r.model]); const m = byModel.get(key) ?? { provider: r.provider, model: r.model, requests: 0, tokens: 0, cost: 0 }
      m.requests += r.requests; m.tokens += r.totalTokens; m.cost += r.cost; byModel.set(key, m)
    }
    return { totals, days: [...byDay].sort(([a], [b]) => a.localeCompare(b)), models: [...byModel.values()].sort((a, b) => b.tokens - a.tokens) }
  }, [rows])
  const max = Math.max(1, ...summary.days.map(([, n]) => n))
  return <div className={embedded ? 'workbench-settings-panel' : 'scheduled-panel'}><PanelHead embedded={embedded} title="全局用量" detail="已保存会话">
    <Choices label="统计时间范围" value={String(days)} options={[7, 30, 90, 365].map(n => ({ value: String(n), label: `${n} 天` }))} onChange={value => setDays(Number(value))} />
  </PanelHead><div className="workbench-body"><ErrorLine error={error} />
    {loading ? <p>正在统计用量…</p> : <><div className="workbench-stats">
      {[['请求次数', String(summary.totals.requests)], ['Token', formatTokens(summary.totals.totalTokens)], ['输入', formatTokens(summary.totals.input)], ['输出', formatTokens(summary.totals.output)], ['缓存读取', formatTokens(summary.totals.cacheRead)], ['缓存写入', formatTokens(summary.totals.cacheWrite)], ['记录费用', `$${summary.totals.cost.toFixed(4)}`]].map(([label, value]) => <div className="workbench-card" key={label}><small>{label}</small><strong>{value}</strong></div>)}
    </div><section className="workbench-card"><h3>每日 Token</h3><div className="workbench-chart">
      {summary.days.map(([day, n]) => <div key={day} className="workbench-bar" style={{ height: `${Math.max(2, n / max * 100)}%` }} title={`${day} · ${formatTokens(n)} Token`} />)}
    </div><div className="workbench-table-row workbench-muted"><span>{summary.days[0]?.[0] ?? '暂无记录'}</span><span>{summary.days.at(-1)?.[0] ?? ''}</span></div></section><section className="workbench-card"><h3>按模型统计</h3>
      {summary.models.length ? summary.models.map(m => <div className="workbench-table-row" key={`${m.provider}/${m.model}`}><span>{m.model}<small>{m.provider}</small></span><span>{m.requests} 次 · {formatTokens(m.tokens)} tok · ${m.cost.toFixed(4)}</span></div>) : <p className="workbench-muted">暂无用量记录</p>}
    </section><p className="workbench-muted">统计本机会话文件中已记录的用量，费用以模型返回的记录为准。</p></>}
  </div></div>
}

export function MemoryPanel({ embedded = false }: { embedded?: boolean }): ReactElement {
  const { data, error, update } = useWorkbench()
  const active = useAppStore(s => s.active)
  const openSessionAndRead = useAppStore(s => s.openSessionAndRead)
  const closeSettings = useAppStore(s => s.closeSettings)
  const { session } = useWorkspace()
  const [editor, setEditor] = useState<{ id?: string; scope: 'user' | 'workspace'; workspace?: string; content: string; source?: string; sourceWorkspace?: string } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const edit = (m?: WorkbenchMemory): void => setEditor(m ? { ...m } : { scope: 'user', workspace: active ?? undefined, content: '' })
  const save = async (): Promise<void> => { if (editor && await update({ type: 'save-memory', memory: editor })) setEditor(null) }
  return <div className={embedded ? 'workbench-settings-panel memory-settings' : 'scheduled-panel memory-settings'}><PanelHead embedded={embedded} title="长期记忆" detail="管理个人和工作区记忆，供新会话参考。">
    <button className="settings-button" type="button" onClick={() => edit()}><Icon name="plus" size={14} /> 新建记忆</button>
  </PanelHead><div className="memory-settings-body"><ErrorLine error={error} />
    <div className="settings-list"><div className="settings-row">
      <div className="settings-row-main"><div className="settings-row-title">在新会话中使用记忆</div>
        <div className="settings-row-sub">优先载入工作区记忆，最多 12,000 字符。</div></div>
      <label className="settings-switch"><input aria-label="在新会话中使用记忆" type="checkbox" disabled={!data} checked={data?.useMemories ?? true} onChange={e => void update({ type: 'use-memories', enabled: e.target.checked })} /></label>
    </div></div>
    {(['user', 'workspace'] as const).map(scope => <section className="memory-settings-section" key={scope}>
      <div className="settings-section-head"><div><h2>{scope === 'user' ? '个人记忆' : '工作区记忆'} <span className="settings-count">{data?.memories.filter(m => m.scope === scope).length ?? 0}</span></h2>
        <p>{scope === 'user' ? '在所有工作区的会话中使用。' : '仅在对应工作区的会话中使用。'}</p></div></div>
      <div className="settings-list">{data?.memories.filter(m => m.scope === scope).map(m => <article className="settings-row" key={m.id}>
        <div className="settings-row-main"><div className="settings-row-title memory-content">{m.content}</div>
          <div className="settings-row-sub">{m.workspace ? `${workspaceName(m.workspace)} · ` : ''}{new Date(m.updatedAt).toLocaleString()}</div></div>
        <div className="settings-actions"><button className="settings-ghost" onClick={() => edit(m)}>编辑</button>
          {m.source && m.sourceWorkspace ? <button className="settings-ghost" onClick={() => { if (embedded) closeSettings(); void openSessionAndRead(m.sourceWorkspace!, m.source!) }}>查看来源</button> : null}
          {confirmDelete === m.id ? <><button className="settings-ghost is-danger" onClick={() => { void update({ type: 'delete-memory', id: m.id }); setConfirmDelete(null) }}>确认删除</button>
            <button className="settings-ghost" onClick={() => setConfirmDelete(null)}>取消</button></> :
            <button className="settings-ghost is-danger" onClick={() => setConfirmDelete(m.id)}>删除</button>}</div>
      </article>)}{data && !data.memories.some(m => m.scope === scope) ? <div className="settings-row"><div className="settings-row-sub">暂无{scope === 'user' ? '个人' : '工作区'}记忆</div></div> : null}
      {!data && !error ? <div className="settings-row"><div className="settings-row-sub">正在读取记忆…</div></div> : null}</div>
    </section>)}
  </div>{editor ? <div className="modal-overlay"><form className="modal add-modal" onSubmit={e => { e.preventDefault(); void save() }}>
    <div className="modal-head"><span className="modal-title">{editor.id ? '编辑记忆' : '新建记忆'}</span><button type="button" className="icon-button" onClick={() => setEditor(null)}><Icon name="x" size={14} /></button></div>
    <div className="add-modal-body workbench-form"><div className="workbench-field"><span>范围</span><Choices label="记忆范围" value={editor.scope} options={[{ value: 'user', label: '个人' }, { value: 'workspace', label: '工作区' }]} onChange={scope => setEditor({ ...editor, scope })} /></div>
      {editor.scope === 'workspace' ? <label>工作区<input required className="settings-input" value={editor.workspace ?? ''} onChange={e => setEditor({ ...editor, workspace: e.target.value })} /></label> : null}
      <label>内容<textarea required maxLength={2000} rows={5} className="settings-input" value={editor.content} onChange={e => setEditor({ ...editor, content: e.target.value })} /></label>
      {session?.file ? <label className="settings-switch"><input type="checkbox" checked={editor.source === session.file} onChange={e => setEditor({ ...editor, source: e.target.checked ? session.file! : undefined, sourceWorkspace: e.target.checked ? session.cwd : undefined })} /> 记录当前会话为来源</label> : null}
      <ErrorLine error={error} /></div><div className="modal-foot"><button type="button" className="settings-ghost" onClick={() => setEditor(null)}>取消</button><button className="settings-button">保存</button></div>
  </form></div> : null}</div>
}
