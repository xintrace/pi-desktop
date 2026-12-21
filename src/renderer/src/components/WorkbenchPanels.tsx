import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import type { UsageReportRow, WorkbenchAction, WorkbenchMemory, WorkbenchSnapshot } from '../../../shared/protocol'
import { useAppStore, useWorkspace, workspaceName } from '../store/app-store'
import { formatTokens } from '../lib/format'
import { Icon } from './Icon'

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
/** 本地日期键，和用量记录里的 date 字段保持一致 */
function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, '0')}`
}
/** 纵轴上限取整到 1/2/5×10^n，避免出现 172M 这类刻度 */
function niceCeil(value: number): number {
  if (value <= 0) return 1
  const magnitude = 10 ** Math.floor(Math.log10(value))
  const normalized = value / magnitude
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10
  return step * magnitude
}
/** 纵轴刻度专用：十亿级用 B，避免出现 1000M */
function formatAxisTokens(value: number): string {
  if (value >= 1_000_000_000) {
    const b = value / 1_000_000_000
    return `${b >= 9.95 ? Math.round(b) : b.toFixed(1)}B`
  }
  return formatTokens(value)
}
export function UsagePanel({ embedded = false }: { embedded?: boolean }): ReactElement {
  const [days, setDays] = useState(30)
  const [rows, setRows] = useState<UsageReportRow[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [hoverDay, setHoverDay] = useState<string | null>(null)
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
  /*
   * 没有记录的日期补 0，保证横轴是连续时间轴而不是「有数据的那几天」。
   * 区间变长后逐日柱子会挤成一片，因此按跨度切换聚合粒度。
   */
  const chart = useMemo(() => {
    const recorded = new Map(summary.days)
    const end = new Date()
    const daily = Array.from({ length: days }, (_, index): [string, number] => {
      const date = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (days - 1 - index))
      const day = dayKey(date)
      return [day, recorded.get(day) ?? 0]
    })
    if (days <= 31) {
      return { title: '每日 Token', buckets: daily.map(([day, tokens]) => ({ key: day, label: day, tokens })) }
    }
    if (days <= 120) {
      const buckets = []
      for (let start = 0; start < daily.length; start += 7) {
        const week = daily.slice(start, start + 7)
        buckets.push({ key: week[0][0], label: week[0][0], tokens: week.reduce((sum, [, n]) => sum + n, 0) })
      }
      return { title: '每周 Token', buckets }
    }
    const monthly = new Map<string, number>()
    for (const [day, tokens] of daily) {
      const month = day.slice(0, 7)
      monthly.set(month, (monthly.get(month) ?? 0) + tokens)
    }
    return { title: '每月 Token', buckets: [...monthly].map(([month, tokens]) => ({ key: month, label: month, tokens })) }
  }, [summary.days, days])
  const buckets = chart.buckets
  const peak = Math.max(0, ...buckets.map(bucket => bucket.tokens))
  const max = niceCeil(peak)
  // 整段区间没有记录时，纵轴保持 0，不要出现 1/0.5/0 这种假刻度
  const ticks = peak === 0 ? [0, 0, 0] : [max, max / 2, 0]
  const readout = buckets.find(bucket => bucket.key === hoverDay) ?? buckets.at(-1)
  return <div className={embedded ? 'workbench-settings-panel' : 'scheduled-panel'}><PanelHead embedded={embedded} title="全局用量" detail="已保存会话">
    <Choices label="统计时间范围" value={String(days)} options={[7, 30, 90, 365].map(n => ({ value: String(n), label: `${n} 天` }))} onChange={value => setDays(Number(value))} />
  </PanelHead><div className="workbench-body"><ErrorLine error={error} />
    {loading ? <p>正在统计用量…</p> : <><div className="workbench-stats">
      {[['请求次数', String(summary.totals.requests)], ['Token', formatTokens(summary.totals.totalTokens)], ['输入', formatTokens(summary.totals.input)], ['输出', formatTokens(summary.totals.output)], ['缓存读取', formatTokens(summary.totals.cacheRead)], ['缓存写入', formatTokens(summary.totals.cacheWrite)], ['记录费用', `$${summary.totals.cost.toFixed(4)}`]].map(([label, value]) => <div className="workbench-card" key={label}><small>{label}</small><strong>{value}</strong></div>)}
    </div><section className="workbench-card"><div className="workbench-chart-head"><h3>{chart.title}</h3>
      {readout ? <span className="workbench-chart-readout">{readout.label} · {formatTokens(readout.tokens)} Token</span> : null}</div>
      {buckets.length ? <><div className="workbench-chart-frame">
        <div className="workbench-chart-y" aria-hidden="true">{ticks.map((tick, index) => <span key={index}>{formatAxisTokens(tick)}</span>)}</div>
        <div className="workbench-chart-main">
          <div className="workbench-chart" style={{ gap: buckets.length > 120 ? 1 : buckets.length > 45 ? 2 : 4 }}>
            <div className="workbench-chart-grid" aria-hidden="true"><i /><i /><i /></div>
            {buckets.map(bucket => <div key={bucket.key} className={`workbench-bar-slot${hoverDay === bucket.key ? ' is-active' : ''}${bucket.tokens === 0 ? ' is-empty' : ''}`}
              title={`${bucket.label} · ${formatTokens(bucket.tokens)} Token`} aria-label={`${bucket.label} · ${formatTokens(bucket.tokens)} Token`}
              onMouseEnter={() => setHoverDay(bucket.key)} onMouseLeave={() => setHoverDay(null)}>
              <div className="workbench-bar" style={{ height: `${Math.max(1.5, bucket.tokens / max * 100)}%` }} />
            </div>)}
          </div>
          <div className="workbench-chart-x" aria-hidden="true">
            <span>{buckets[0]?.label}</span>
            {buckets.length > 2 ? <span>{buckets[Math.floor((buckets.length - 1) / 2)]?.label}</span> : null}
            <span>{buckets.at(-1)?.label}</span>
          </div>
        </div>
      </div></> : <p className="workbench-muted">暂无记录</p>}</section><section className="workbench-card"><h3>按模型统计</h3>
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
