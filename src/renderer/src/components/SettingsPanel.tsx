import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import type {
  ArchivedSession,
  CompactStrategy,
  DiscoveredModelInfo,
  HostCommand,
  McpServerInfo,
  ModelInfo,
  ProviderInfo,
  SettingsSnapshot,
  UpdateState
} from '../../../shared/protocol'
import { mergeMarketPackages, PACKAGE_MARKET, type MarketPackage } from '../lib/marketplace'
import { useAppStore, workspaceName } from '../store/app-store'
import { COMPACT_STRATEGIES } from '../lib/compact-strategies'
import { Icon } from './Icon'
import { ProviderIcon } from './ProviderIcon'
import { AppearanceSettings } from './settings/AppearanceSettings'
import { RemoteAccessSettings } from './settings/RemoteAccessSettings'
import { PiLogo } from './PiLogo'
import { UpdateNotesDialog } from './UpdateNotesDialog'
import { MemoryPanel, UsagePanel } from './WorkbenchPanels'
import { IS_APPLE_PLATFORM, shortcutKeys } from '../lib/shortcut-labels'

type Tab =
  | 'general'
  | 'appearance'
  | 'remote'
  | 'shortcuts'
  | 'models'
  | 'usage'
  | 'memory'
  | 'skills'
  | 'subagents'
  | 'computer-use'
  | 'plugin-manage'
  | 'plugin-market'
  | 'mcp'
  | 'context'
  | 'archive'
  | 'about'

const TABS: Array<{ id: Tab; label: string; icon: string }> = [
  { id: 'general', label: '通用', icon: 'gear' },
  { id: 'appearance', label: '外观', icon: 'sun' },
  { id: 'remote', label: '远程访问', icon: 'globe' },
  { id: 'shortcuts', label: '快捷键', icon: 'command' },
  { id: 'models', label: '模型', icon: 'cpu' },
  { id: 'usage', label: '全局用量', icon: 'chart' },
  { id: 'memory', label: '长期记忆', icon: 'sparkle' },
  { id: 'skills', label: '技能', icon: 'book' },
  { id: 'subagents', label: '子代理', icon: 'users' },
  { id: 'computer-use', label: '电脑操控', icon: 'monitor' },
  { id: 'mcp', label: 'MCP', icon: 'plug' },
  { id: 'context', label: '上下文', icon: 'database' },
  { id: 'archive', label: '归档', icon: 'archive' },
  { id: 'about', label: '关于', icon: 'info' }
]

/** 插件页不显示在设置导航里，但仍是合法页签 */
const PLUGIN_TABS: Tab[] = ['plugin-manage', 'plugin-market']

const SUBAGENT_TOOL_OPTIONS = ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls']

const SUBAGENT_THINKING_OPTIONS = [
  { value: '', label: '跟随父会话' },
  { value: 'off', label: '不启用' },
  { value: 'minimal', label: '极简' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'xhigh', label: '极高' },
  { value: 'max', label: '最高' }
]

function openPath(path?: string): void {
  if (path) void window.pi.openPath(path)
}

function shortPath(path: string): string {
  const parts = path.split(/[/\\]/).filter(Boolean)
  return parts.length <= 3 ? path : `…/${parts.slice(-2).join('/')}`
}

/** 新建与编辑供应商共用：地址缺失或没有协议头时当场说清楚，而不是写进配置后才失败 */
function baseUrlIssue(value: string): string | null {
  const baseUrl = value.trim()
  if (!baseUrl) return '请填写 baseUrl'
  if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) return 'baseUrl 需要以 http:// 或 https:// 开头'
  return null
}

function modelLimitsIssue(context: string, output: string): string | null {
  const c = Number(context), o = Number(output)
  if (context.trim() && (!Number.isInteger(c) || c < 1024 || c > 10_000_000)) return '上下文窗口须为 1,024 至 10,000,000 的整数'
  if (output.trim() && (!Number.isInteger(o) || o < 1)) return '最大输出须为正整数'
  if (context.trim() && output.trim() && o > c) return '最大输出不能超过上下文窗口'
  return null
}

/** 各协议的地址习惯不同：提示跟着协议走，免得对 Anthropic 也说「以 /v1 结尾」 */
function baseUrlHint(api: string): string {
  if (api === 'anthropic-messages') return 'Anthropic 兼容地址通常不带 /v1，SDK 会自行拼接'
  if (api === 'google-generative-ai') return 'Google 兼容地址通常以 /v1beta 结尾'
  return 'OpenAI 兼容地址通常以 /v1 结尾'
}

function SectionHead({ title, hint, action }: { title: string; hint?: string; action?: ReactElement }): ReactElement {
  return (
    <div className="settings-section-head">
      <div>
        <h2>{title}</h2>
        {hint ? <p>{hint}</p> : null}
      </div>
      {action}
    </div>
  )
}

function Empty({ icon, title, text }: { icon: string; title: string; text: string }): ReactElement {
  return (
    <div className="settings-empty">
      <Icon name={icon} size={18} />
      <div>
        <div className="settings-empty-title">{title}</div>
        <div className="settings-empty-text">{text}</div>
      </div>
    </div>
  )
}

function ContextTab(): ReactElement {
  const compactSession = useAppStore((state) => state.compactSession)
  const [strategy, setStrategy] = useState<CompactStrategy>('balanced')
  const [redactSecrets, setRedactSecrets] = useState(true)
  const [pinned, setPinned] = useState<Array<{ id: string; label: string; text: string }>>([])
  const [label, setLabel] = useState('')
  const [text, setText] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editLabel, setEditLabel] = useState('')
  const [editText, setEditText] = useState('')

  useEffect(() => {
    void window.pi.getSettings().then((settings) => {
      setRedactSecrets(settings.compactRedactSecrets ?? true)
      setPinned(settings.pinnedContext ?? [])
    })
  }, [])

  const save = async (patch: {
    pinnedContext?: Array<{ id: string; label: string; text: string }>
    compactRedactSecrets?: boolean
  }): Promise<void> => {
    const settings = await window.pi.updateSettings(patch)
    setRedactSecrets(settings.compactRedactSecrets ?? true)
    setPinned(settings.pinnedContext ?? [])
  }

  const addPinned = async (): Promise<void> => {
    const trimmedLabel = label.trim()
    const trimmedText = text.trim()
    if (!trimmedLabel || !trimmedText) return
    await save({
      pinnedContext: [
        ...pinned,
        { id: `pin-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, label: trimmedLabel, text: trimmedText }
      ].slice(0, 12)
    })
    setLabel('')
    setText('')
  }

  const startEdit = (item: { id: string; label: string; text: string }): void => {
    setEditingId(item.id)
    setEditLabel(item.label)
    setEditText(item.text)
  }

  const cancelEdit = (): void => {
    setEditingId(null)
    setEditLabel('')
    setEditText('')
  }

  const saveEdit = async (): Promise<void> => {
    const trimmedLabel = editLabel.trim()
    const trimmedText = editText.trim()
    if (!editingId || !trimmedLabel || !trimmedText) return
    await save({
      pinnedContext: pinned.map((entry) =>
        entry.id === editingId ? { ...entry, label: trimmedLabel, text: trimmedText } : entry
      )
    })
    cancelEdit()
  }

  return (
    <>
      <SectionHead title="上下文管理" hint="压缩策略、固定上下文与敏感信息过滤" />
      <div className="settings-list">
        <div className="settings-row is-column">
          <div className="settings-row-main">
            <div className="settings-row-title">压缩策略</div>
            <div className="settings-row-sub">手动压缩时按所选策略生成摘要</div>
          </div>
          <div className="context-strategy-grid">
            {COMPACT_STRATEGIES.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`context-strategy ${strategy === item.id ? 'is-active' : ''}`}
                onClick={() => setStrategy(item.id)}
              >
                <i className="context-strategy-dot" />
                <strong>{item.label}</strong>
                <span>{item.hint}</span>
              </button>
            ))}
          </div>
          <div className="context-actions">
            <label className="settings-switch">
              <input
                type="checkbox"
                checked={redactSecrets}
                onChange={(event) => {
                  const checked = event.target.checked
                  setRedactSecrets(checked)
                  void save({ compactRedactSecrets: checked })
                }}
              />
              <span>摘要中过滤疑似密钥（apiKey、token、密码、私钥）</span>
            </label>
          </div>
          <div className="context-compact-row">
            <span className="context-hint">压缩会清除较早对话并写入摘要，当前会话立即可用</span>
            <button
              className="settings-button"
              type="button"
              onClick={() => compactSession({ strategy, redactSecrets })}
            >
              压缩当前会话
            </button>
          </div>
        </div>
        <div className="settings-row is-column">
          <div className="settings-row-main">
            <div className="settings-row-title">
              固定上下文
              <span className="settings-count">{pinned.length}/12</span>
            </div>
            <div className="settings-row-sub">每次压缩后重新附加到摘要要求中，适合放项目约束、接口约定等</div>
          </div>
          <div className="context-pin-list">
            {pinned.length === 0 ? (
              <div className="context-pin-empty">还没有固定上下文</div>
            ) : null}
            {pinned.map((item) => (
              <div className="context-pin" key={item.id}>
                {editingId === item.id ? (
                  <>
                    <div className="context-pin-edit">
                      <input
                        value={editLabel}
                        placeholder="名称，例如：项目约束"
                        autoFocus
                        onChange={(event) => setEditLabel(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void saveEdit()
                          if (event.key === 'Escape') cancelEdit()
                        }}
                      />
                      <textarea
                        value={editText}
                        placeholder="需要固定保留的内容"
                        rows={3}
                        onChange={(event) => setEditText(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') cancelEdit()
                        }}
                      />
                      <div className="context-pin-edit-foot">
                        <span className="context-hint">保存后立即生效，下次压缩会使用新内容</span>
                        <div className="context-pin-edit-actions">
                          <button className="settings-ghost" type="button" onClick={cancelEdit}>
                            取消
                          </button>
                          <button
                            className={`settings-button ${editLabel.trim() && editText.trim() ? '' : 'is-disabled'}`}
                            type="button"
                            disabled={!editLabel.trim() || !editText.trim()}
                            onClick={() => void saveEdit()}
                          >
                            保存
                          </button>
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <strong>{item.label}</strong>
                      <span>{item.text}</span>
                    </div>
                    <div className="context-pin-actions">
                      <button className="settings-ghost" type="button" onClick={() => startEdit(item)}>
                        编辑
                      </button>
                      <button
                        className="settings-ghost"
                        type="button"
                        onClick={() => void save({ pinnedContext: pinned.filter((entry) => entry.id !== item.id) })}
                      >
                        删除
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
          <div className="context-pin-form">
            <div className="context-pin-fields">
              <input
                value={label}
                placeholder="名称，例如：项目约束"
                onChange={(event) => setLabel(event.target.value)}
              />
              <textarea
                value={text}
                placeholder="需要固定保留的内容"
                rows={3}
                onChange={(event) => setText(event.target.value)}
              />
            </div>
            <div className="context-pin-foot">
              <span className="context-hint">名称用于识别，内容会写进摘要要求</span>
              <button
                className={`settings-button ${label.trim() && text.trim() ? '' : 'is-disabled'}`}
                type="button"
                disabled={!label.trim() || !text.trim() || pinned.length >= 12}
                onClick={() => void addPinned()}
              >
                添加上下文
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

function GeneralTab(): ReactElement {
  const locale = useAppStore((state) => state.locale)
  const setLocale = useAppStore((state) => state.setLocale)
  const notificationsEnabled = useAppStore((state) => state.notificationsEnabled)
  const setNotificationsEnabled = useAppStore((state) => state.setNotificationsEnabled)
  const notificationPreferences = useAppStore((state) => state.notificationPreferences)
  const setNotificationPreferences = useAppStore((state) => state.setNotificationPreferences)
  const fileOpener = useAppStore((state) => state.fileOpener)
  const setFileOpener = useAppStore((state) => state.setFileOpener)
  const [openers, setOpeners] = useState<Array<{ id: string; label: string; icon?: string }>>([])
  const [openerOpen, setOpenerOpen] = useState(false)
  const openerRef = useRef<HTMLDivElement | null>(null)

  // 编辑器列表由主进程按本机安装情况给出，只列真的能用的
  useEffect(() => {
    void window.pi.listOpeners().then(setOpeners).catch(() => setOpeners([]))
  }, [])

  // 点外面收起编辑器下拉
  useEffect(() => {
    if (!openerOpen) return
    const onDown = (event: MouseEvent): void => {
      if (openerRef.current?.contains(event.target as Node)) return
      setOpenerOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [openerOpen])

  return (
    <>
      <SectionHead title="通用" hint="语言、默认打开方式和消息通知" />
      <div className="settings-list">
        <div className="settings-row">
          <div className="settings-row-main">
            <div className="settings-row-title">默认打开方式</div>
            <div className="settings-row-sub">在文件变更、文件面板里双击打开文件时用哪个应用</div>
          </div>
          <div className="opener-picker" ref={openerRef}>
            <button
              className={`opener-trigger ${openerOpen ? 'is-open' : ''}`}
              type="button"
              onClick={() => setOpenerOpen(!openerOpen)}
            >
              {(() => {
                const current = openers.find((item) => item.id === fileOpener)
                return (
                  <>
                    {current?.icon ? (
                      <img className="opener-icon" src={current.icon} alt="" />
                    ) : (
                      <span className="opener-icon is-fallback">
                        <Icon name="monitor" size={12} />
                      </span>
                    )}
                    <span className="opener-label">{current?.label ?? '系统默认'}</span>
                  </>
                )
              })()}
              <Icon name="chevron-down" size={11} />
            </button>
            {openerOpen ? (
              <div className="opener-menu">
                {openers.map((option) => (
                  <button
                    key={option.id}
                    className={`opener-item ${option.id === fileOpener ? 'is-active' : ''}`}
                    type="button"
                    onClick={() => {
                      setFileOpener(option.id)
                      setOpenerOpen(false)
                    }}
                  >
                    {option.icon ? (
                      <img className="opener-icon" src={option.icon} alt="" />
                    ) : (
                      <span className="opener-icon is-fallback">
                        <Icon name="monitor" size={12} />
                      </span>
                    )}
                    <span className="opener-label">{option.label}</span>
                    {option.id === fileOpener ? <Icon name="check" size={12} /> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-main">
            <div className="settings-row-title">语言</div>
            <div className="settings-row-sub">界面语言，默认英文</div>
          </div>
          <div className="segmented">
            <button
              className={locale === 'en' ? 'is-active' : ''}
              type="button"
              onClick={() => setLocale('en')}
            >
              English
            </button>
            <button
              className={locale === 'zh' ? 'is-active' : ''}
              type="button"
              onClick={() => setLocale('zh')}
            >
              中文
            </button>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-main">
            <div className="settings-row-title">消息通知</div>
            <div className="settings-row-sub">会话结束或等待审批时发送系统通知</div>
          </div>
          <button
            className={`switch ${notificationsEnabled ? 'is-on' : ''}`}
            type="button"
            aria-pressed={notificationsEnabled}
            onClick={() => setNotificationsEnabled(!notificationsEnabled)}
          >
            <span />
          </button>
        </div>
        <div className="settings-row is-column">
          <div className="settings-row-main">
            <div className="settings-row-title">通知类型</div>
            <div className="settings-row-sub">总开关关闭时全部静默；这里分别控制三类提醒</div>
          </div>
          <div className="settings-list is-nested">
            {(
              [
                { key: 'completion', title: '会话完成', hint: '一轮回复结束且你不在该会话时提醒' },
                { key: 'approval', title: '等待授权', hint: '工具调用需要你确认时提醒' },
                { key: 'failure', title: '运行失败', hint: '出错或异常中断时提醒' }
              ] as const
            ).map((item) => (
              <div className="settings-row" key={item.key}>
                <div className="settings-row-main">
                  <div className="settings-row-title">{item.title}</div>
                  <div className="settings-row-sub">{item.hint}</div>
                </div>
                <button
                  className={`switch ${notificationPreferences[item.key] ? 'is-on' : ''}`}
                  type="button"
                  aria-pressed={notificationPreferences[item.key]}
                  disabled={!notificationsEnabled}
                  onClick={() =>
                    setNotificationPreferences({ [item.key]: !notificationPreferences[item.key] })
                  }
                >
                  <span />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

    </>
  )
}

function DefaultModelPicker({ models, selected, disabled, onSelect }: {
  models: ModelInfo[]
  selected?: ModelInfo
  disabled: boolean
  onSelect: (model: ModelInfo) => void
}): ReactElement {
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [position, setPosition] = useState({ top: 0, left: 0, width: 360, maxHeight: 360, transform: '' })

  const place = (): void => {
    const rect = trigger.current?.getBoundingClientRect()
    if (!rect) return
    const width = Math.min(360, window.innerWidth - 16)
    const below = window.innerHeight - rect.bottom - 12
    const above = rect.top - 12
    const useAbove = below < 240 && above > below
    const maxHeight = Math.max(80, Math.min(380, useAbove ? above : below))
    setPosition({
      width,
      left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
      top: useAbove ? rect.top - 4 : rect.bottom + 4,
      maxHeight,
      transform: useAbove ? 'translateY(-100%)' : ''
    })
  }
  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent): void => {
      if (!trigger.current?.contains(event.target as Node) && !popup.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  const groups = new Map<string, ModelInfo[]>()
  for (const model of models) {
    if (!`${model.provider} ${model.name} ${model.id}`.toLowerCase().includes(query.toLowerCase().trim())) continue
    groups.set(model.provider, [...(groups.get(model.provider) ?? []), model])
  }
  return <>
    <button ref={trigger} className="model-default-trigger" type="button" disabled={disabled}
      aria-label="选择默认模型" aria-haspopup="dialog" aria-expanded={open}
      onClick={() => { if (!open) { setQuery(''); place() }; setOpen(!open) }}>
      {selected ? <ProviderIcon provider={selected.provider} modelId={selected.id} modelName={selected.name} size={16} /> : <Icon name="cpu" size={15} />}
      <span>{selected?.name || selected?.id || (models.length ? '选择默认模型' : '暂无可用模型')}</span>
      <Icon name="chevron-down" size={12} />
    </button>
    {open ? createPortal(
      <div ref={popup} className="popover model-default-popup" role="dialog" aria-label="选择默认模型" style={position}>
        <input className="popover-search" placeholder="搜索模型" value={query} autoFocus onChange={(event) => setQuery(event.target.value)} />
        <div className="popover-list">
          {[...groups].map(([provider, items]) => <div key={provider}>
            <div className="popover-group">{provider}</div>
            {items.map((model) => {
              const active = selected?.provider === model.provider && selected.id === model.id
              return <button className={`popover-item ${active ? 'is-active' : ''}`} type="button" key={model.id}
                onClick={() => { onSelect(model); setOpen(false); trigger.current?.focus() }}>
                <span className="popover-item-main"><ProviderIcon provider={model.provider} modelId={model.id} modelName={model.name} size={15} />
                  <span className="popover-item-name">{model.name || model.id}</span></span>
                {active ? <Icon name="check" size={14} /> : null}
              </button>
            })}
          </div>)}
          {groups.size === 0 ? <div className="popover-empty">没有匹配的模型</div> : null}
        </div>
      </div>, document.body
    ) : null}
  </>
}

function ModelsTab({ snapshot }: { snapshot: SettingsSnapshot }): ReactElement {
  const setDefaultModel = useAppStore((state) => state.setDefaultModel)
  const setModelEnabled = useAppStore((state) => state.setModelEnabled)
  const setProviderEnabled = useAppStore((state) => state.setProviderEnabled)
  const addModel = useAppStore((state) => state.addModel)
  const addProvider = useAppStore((state) => state.addProvider)
  const updateModel = useAppStore((state) => state.updateModel)
  const removeModel = useAppStore((state) => state.removeModel)
  const testModel = useAppStore((state) => state.testModel)
  const modelTests = useAppStore((state) => state.modelTests)
  const updateProvider = useAppStore((state) => state.updateProvider)
  const removeProvider = useAppStore((state) => state.removeProvider)
  const startLogin = useAppStore((state) => state.startLogin)
  const logoutProvider = useAppStore((state) => state.logoutProvider)
  const busy = useAppStore((state) => state.settingsBusy)
  const defaultModel = snapshot.defaultModel
  const [query, setQuery] = useState('')
  const [expandedProviders, setExpandedProviders] = useState<Record<string, boolean>>({})
  const [managedProvider, setManagedProvider] = useState<{ id: string; view: 'models' | 'config' } | null>(null)
  const [deleteModelKey, setDeleteModelKey] = useState<string | null>(null)
  const discoverModels = useAppStore((state) => state.discoverModels)
  const discovery = useAppStore((state) => state.modelDiscovery)

  /** 勾选/取消一个自动发现的模型：直接同步到下面的模型表单 */
  const toggleDiscovered = (model: DiscoveredModelInfo): void => {
    setNewProviderModels((items) => {
      const exists = items.some((item) => item.id === model.id)
      if (exists) {
        const next = items.filter((item) => item.id !== model.id)
        // 允许删空；提交校验会提示「至少添加一个模型」
        return next.length > 0 ? next : [emptyModelForm()]
      }
      // 表单里还全是空行时，直接replace掉，避免留下空白行
      const filled = items.filter((item) => item.id.trim())
      return [
        ...filled,
        {
          id: model.id,
          name: model.name ?? '',
          contextWindow: model.contextWindow ? String(model.contextWindow) : '',
          maxTokens: model.maxTokens ? String(model.maxTokens) : '',
          reasoning: false
        }
      ]
    })
  }

  const selectAllDiscovered = (): void => {
    const found = discovery.models ?? []
    setNewProviderModels(
      found.map((model) => ({
        id: model.id,
        name: model.name ?? '',
        contextWindow: model.contextWindow ? String(model.contextWindow) : '',
        maxTokens: model.maxTokens ? String(model.maxTokens) : '',
        reasoning: false
      }))
    )
  }

  const clearDiscovery = (): void => {
    setNewProviderModels([emptyModelForm()])
  }

  const pickerScrollRef = useRef<HTMLDivElement | null>(null)
  /** 把分组标题滚到可见区顶部，45 个卡片不用一路滚到底 */
  const scrollToSection = (section: string): void => {
    const root = pickerScrollRef.current
    const target = root?.querySelector(`[data-section="${section}"]`)
    if (!root || !target) return
    root.scrollTo({ top: (target as HTMLElement).offsetTop - root.offsetTop - 8, behavior: 'smooth' })
  }

  /** 当前展开「更多」菜单的供应商 id */
  const [menuFor, setMenuFor] = useState<string | null>(null)
  /** 更多菜单的屏幕坐标：.session-menu 是 fixed 定位 */
  const [menuAt, setMenuAt] = useState<{ top: number; left: number } | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [editingProvider, setEditingProvider] = useState<string | null>(null)
  const [providerForm, setProviderForm] = useState({ api: 'openai-completions', baseUrl: '', apiKey: '' })
  const [addingTo, setAddingTo] = useState<string | null>(null)
  const [modelForm, setModelForm] = useState({ id: '', name: '', contextWindow: '128000', maxTokens: '32000', reasoning: false })
  const [editModel, setEditModel] = useState<{
    provider: string
    id: string
    name: string
    contextWindow: string
    maxTokens: string
    reasoning: boolean
  } | null>(null)
  const [showNewProvider, setShowNewProvider] = useState(false)
  const [newProvider, setNewProvider] = useState({ id: '', api: 'openai-completions', baseUrl: '', apiKey: '' })
  const [addProviderMode, setAddProviderMode] = useState<'login' | 'custom'>('login')
  const [authProviderId, setAuthProviderId] = useState('')
  const [providerQuery, setProviderQuery] = useState('')
  const [newProviderModels, setNewProviderModels] = useState([
    { id: '', name: '', contextWindow: '128000', maxTokens: '32000', reasoning: false }
  ])

  useEffect(() => {
    if (!menuFor) return
    const onDown = (event: MouseEvent): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      setMenuFor(null)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenuFor(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuFor])

  const emptyModelForm = (): { id: string; name: string; contextWindow: string; maxTokens: string; reasoning: boolean } => ({
    id: '',
    name: '',
    contextWindow: '128000',
    maxTokens: '32000',
    reasoning: false
  })

  const providerModels = (providerId: string): ModelInfo[] =>
    snapshot.models.filter(
      (model) =>
        model.provider === providerId &&
        (!query.trim() ||
          `${model.name} ${model.id}`.toLowerCase().includes(query.trim().toLowerCase()))
    )

  const configuredAuthProviders = snapshot.authProviders.filter(
    (provider) => provider.configured || provider.unresolved
  )
  const providerAuthById = new Map(
    snapshot.authProviders.map((provider) => [provider.id, provider])
  )
  const extraAuthProviders = configuredAuthProviders.filter(
    (provider) => !snapshot.providers.some((item) => item.id === provider.id)
  )
  const selectedAuthProvider = snapshot.authProviders.find(
    (provider) => provider.id === authProviderId
  )
  const filteredAuthProviders = useMemo(() => {
    const needle = providerQuery.trim().toLowerCase()
    if (!needle) return snapshot.authProviders
    return snapshot.authProviders.filter((provider) =>
      `${provider.name} ${provider.id}`.toLowerCase().includes(needle)
    )
  }, [snapshot.authProviders, providerQuery])
  const subscriptionProviders = filteredAuthProviders.filter((provider) =>
    provider.methods.some((method) => method.type === 'oauth')
  )
  const apiKeyProviders = filteredAuthProviders.filter((provider) =>
    provider.methods.some((method) => method.type === 'api_key') &&
    !provider.methods.some((method) => method.type === 'oauth')
  )
  const customProviderMatches =
    !providerQuery.trim() ||
    'custom 自定义 endpoint 兼容'.toLowerCase().includes(providerQuery.trim().toLowerCase())
  const providerModelCount = (providerId: string): number =>
    snapshot.models.filter((model) => model.provider === providerId).length

  const availableModels = snapshot.models.filter((model) => model.enabled !== false && model.auth !== false)
  const selectedDefault = availableModels.find((model) => model.provider === defaultModel?.provider && model.id === defaultModel.modelId)
  const closeManager = (): void => {
    setManagedProvider(null)
    setEditingProvider(null)
    setAddingTo(null)
    setMenuFor(null)
    setQuery('')
    setDeleteModelKey(null)
  }
  const openManager = (provider: ProviderInfo, view: 'models' | 'config'): void => {
    setQuery('')
    setManagedProvider({ id: provider.id, view })
    setExpandedProviders((items) => ({ ...items, [provider.id]: true }))
    if (view === 'config' && provider.api !== 'sdk') startEditProvider(provider)
  }

  useEffect(() => {
    if (!managedProvider) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !editModel && !menuFor) closeManager()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [managedProvider, editModel, menuFor])

  const openProviderLogin = (providerId = ''): void => {
    setManagedProvider(null)
    setEditingProvider(null)
    setMenuFor(null)
    setAddProviderMode('login')
    setAuthProviderId(providerId)
    setProviderQuery('')
    setShowNewProvider(true)
  }

  const openAddProvider = (): void => openProviderLogin()

  const loginSelectedProvider = (authType: 'oauth' | 'api_key'): void => {
    if (!selectedAuthProvider) return
    startLogin(selectedAuthProvider.id, authType)
    setShowNewProvider(false)
  }

  /** 只删 apiKey，保留供应商与模型；地址和模型还能继续用环境变量或重新填 key */
  const clearProviderApiKey = (providerId: string): void => {
    const ok = window.confirm(
      `从 models.json 中删除 ${providerId} 的 apiKey？\n供应商和模型配置会保留，之后可以重新填写。`
    )
    if (!ok) return
    updateProvider(providerId, { apiKey: '' })
  }

  const startEditProvider = (provider: ProviderInfo): void => {
    setEditingProvider(provider.id)
    setProviderForm({ api: provider.api, baseUrl: provider.baseUrl, apiKey: '' })
  }

  /** 编辑态校验：只挡真正会写坏的输入，留空 apiKey 表示保持原值 */
  const providerFormIssue = baseUrlIssue(providerForm.baseUrl)

  const saveProvider = (): void => {
    if (!editingProvider || providerFormIssue) return
    updateProvider(editingProvider, {
      api: providerForm.api.trim(),
      baseUrl: providerForm.baseUrl.trim(),
      ...(providerForm.apiKey.trim() ? { apiKey: providerForm.apiKey.trim() } : {})
    })
    setEditingProvider(null)
    if (managedProvider?.view === 'config') setManagedProvider(null)
  }

  const saveModel = (providerId: string): void => {
    if (!modelForm.id.trim() || modelLimitsIssue(modelForm.contextWindow, modelForm.maxTokens)) return
    const existing = snapshot.providers.find((item) => item.id === providerId && item.api !== 'sdk')
    addModel({
      provider: providerId,
      id: modelForm.id.trim(),
      name: modelForm.name.trim() || undefined,
      contextWindow: Number(modelForm.contextWindow) || undefined,
      maxTokens: Number(modelForm.maxTokens) || undefined,
      reasoning: modelForm.reasoning,
      ...(existing
        ? {}
        : { baseUrl: '', api: 'openai-completions' })
    })
    setModelForm({ id: '', name: '', contextWindow: '128000', maxTokens: '32000', reasoning: false })
    setAddingTo(null)
  }

  /** 新建供应商的前置条件缺失时，说清楚差什么，而不是静默无反应 */
  const newProviderIssue = ((): string | null => {
    const id = newProvider.id.trim()
    if (!id) return '请填写供应商 id'
    if (!/^[A-Za-z0-9._-]+$/.test(id)) return '供应商 id 只能包含字母、数字、点、下划线和短横线'
    if (snapshot.providers.some((item) => item.id === id)) return `供应商 ${id} 已存在`
    // 地址校验和编辑态同源：少了协议头写进配置后请求必然失败
    const urlIssue = baseUrlIssue(newProvider.baseUrl)
    if (urlIssue) return urlIssue
    const models = newProviderModels.filter((model) => model.id.trim())
    for (const model of models) {
      const issue = modelLimitsIssue(model.contextWindow, model.maxTokens)
      if (issue) return `${model.id}：${issue}`
    }
    const duplicate = models
      .map((model) => model.id.trim())
      .find((id, index, list) => list.indexOf(id) !== index)
    if (duplicate) return `模型 ${duplicate} 重复`
    return null
  })()

  const createProvider = (): void => {
    const models = newProviderModels.filter((model) => model.id.trim())
    if (newProviderIssue) return
    if (!newProvider.id.trim() || !newProvider.baseUrl.trim()) return
    addProvider({
      provider: newProvider.id.trim(),
      baseUrl: newProvider.baseUrl.trim(),
      api: newProvider.api,
      apiKey: newProvider.apiKey.trim() || undefined,
      models: models.map((model) => ({
        id: model.id.trim(),
        name: model.name.trim() || undefined,
        contextWindow: Number(model.contextWindow) || undefined,
        maxTokens: Number(model.maxTokens) || undefined,
        reasoning: model.reasoning
      }))
    })
    setNewProvider({ id: '', api: 'openai-completions', baseUrl: '', apiKey: '' })
    setNewProviderModels([emptyModelForm()])
    setShowNewProvider(false)
  }

  return (
    <>
      <SectionHead
        title="模型"
        hint="配置模型供应商，并选择新会话默认使用的模型。"
        action={
          <div className="settings-actions">
            <button className="settings-ghost" type="button" onClick={openAddProvider}>
              添加供应商
            </button>
            <button className="settings-ghost" type="button" onClick={() => openPath(snapshot.paths.models)}>
              打开 models.json
            </button>
          </div>
        }
      />

      <div className="model-default-row">
        <div className="settings-row-main">
          <div className="settings-row-title">默认模型</div>
          <div className="settings-row-sub">新会话使用此模型，会话内可单独切换。</div>
        </div>
        <DefaultModelPicker models={availableModels} selected={selectedDefault} disabled={busy || availableModels.length === 0}
          onSelect={(model) => setDefaultModel(model, false)} />
      </div>
      <div className="model-provider-heading">
        <div className="settings-row-title">供应商</div>
        <div className="settings-row-sub">已配置 {snapshot.providers.filter((provider) => provider.auth).length} 个 · {availableModels.length} 个可用模型</div>
      </div>

      {extraAuthProviders.length > 0 ? (
        <>
          <div className="settings-subhead">账户与登录</div>
          <div className="settings-list">
            {extraAuthProviders.map((provider) => (
              <div className="settings-row" key={`auth-${provider.id}`}>
                <div className="settings-row-main">
                  <div className="settings-row-title">
                    <ProviderIcon provider={provider.id} size={14} />
                    {provider.name}
                    {provider.configured ? (
                      <span className="tag is-accent">
                        {provider.credentialType === 'oauth' ? '账号已登录' : 'API Key 已保存'}
                      </span>
                    ) : provider.unresolved ? (
                      <span className="tag is-warn">凭据无法解析</span>
                    ) : (
                      <span className="tag is-warn">未登录</span>
                    )}
                  </div>
                  <div className="settings-row-sub mono">
                    {provider.id}
                    {provider.source ? ` · ${provider.source}` : ''}
                  </div>
                </div>
                <div className="settings-actions">
                  {provider.methods.map((method) => (
                    <button
                      key={method.type}
                      className="settings-ghost"
                      type="button"
                      disabled={busy}
                      onClick={() => startLogin(provider.id, method.type)}
                    >
                      {method.type === 'oauth' ? method.label : '填写 API Key'}
                    </button>
                  ))}
                  {provider.configured ? (
                    <button
                      className="settings-ghost is-danger"
                      type="button"
                      disabled={busy}
                      title="清除本机保存的登录凭据，环境变量和 models.json 不变"
                      onClick={() => logoutProvider(provider.id)}
                    >
                      退出登录
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </>
      ) : null}

      {showNewProvider ? (
        <div className="modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && setShowNewProvider(false)}>
          <div
            className={`modal add-modal add-provider-modal ${
              addProviderMode === 'login' && !selectedAuthProvider ? '' : 'is-compact'
            }`}
            role="dialog"
            aria-label="添加供应商"
          >
            <div className="modal-head">
              <span className="modal-title">添加供应商</span>
              <button className="icon-button" type="button" title="关闭" onClick={() => setShowNewProvider(false)}>
                <Icon name="x" size={14} />
              </button>
            </div>
            <div className="add-modal-body provider-picker-body">
              <div className="settings-add-panel provider-add-panel">
                {addProviderMode === 'login' ? (
                  selectedAuthProvider ? (
                    <div className="provider-login-detail">
                      <button
                        className="provider-back"
                        type="button"
                        onClick={() => setAuthProviderId('')}
                      >
                        <Icon name="chevron-left" size={12} />
                        所有供应商
                      </button>
                      <div className="provider-detail-head">
                        <span className="provider-card-icon is-large">
                          <ProviderIcon provider={selectedAuthProvider.id} size={34} />
                        </span>
                        <div className="provider-detail-copy">
                          <h3>{selectedAuthProvider.name}</h3>
                          <p className="mono">{selectedAuthProvider.id}</p>
                        </div>
                        {selectedAuthProvider.configured ? (
                          <span className="tag is-accent">
                            {selectedAuthProvider.credentialType === 'oauth'
                              ? '账号已登录'
                              : 'API Key 已保存'}
                          </span>
                        ) : (
                          <span className="tag is-warn">未登录</span>
                        )}
                      </div>
                      <p className="settings-form-hint">
                        凭据只保存在本机，不会写入项目配置。
                      </p>
                      <div className="provider-method-list">
                        {selectedAuthProvider.methods.map((method) => (
                          <button
                            key={method.type}
                            className="provider-method"
                            type="button"
                            disabled={busy}
                            onClick={() => loginSelectedProvider(method.type)}
                          >
                            <span className="provider-method-icon">
                              <Icon name={method.type === 'oauth' ? 'key' : 'terminal'} size={15} />
                            </span>
                            <span className="provider-method-main">
                              <span className="provider-method-name">
                                {method.type === 'oauth'
                                  ? method.label || '用账号登录'
                                  : '填写 API Key'}
                              </span>
                              <span className="provider-method-hint">
                                {method.type === 'oauth'
                                  ? '在浏览器里完成授权，适合已有订阅'
                                  : '直接粘贴密钥，适合按量计费'}
                              </span>
                            </span>
                            <Icon name="chevron-right" size={12} />
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="provider-picker">
                      <label className="provider-search">
                        <Icon name="search" size={16} />
                        <input
                          placeholder="搜索供应商…"
                          value={providerQuery}
                          autoFocus
                          onChange={(event) => setProviderQuery(event.target.value)}
                        />
                        {providerQuery ? (
                          <button
                            className="provider-search-clear"
                            type="button"
                            aria-label="清空搜索"
                            onClick={() => setProviderQuery('')}
                          >
                            <Icon name="x" size={12} />
                          </button>
                        ) : null}
                      </label>

                      {/* 45 个供应商滚起来很长：没搜索时给一排分组锚点 */}
                      {!providerQuery.trim() ? (
                        <div className="provider-picker-jump">
                          {subscriptionProviders.length > 0 ? (
                            <button type="button" onClick={() => scrollToSection('subscription')}>
                              订阅服务
                              <span>{subscriptionProviders.length}</span>
                            </button>
                          ) : null}
                          {apiKeyProviders.length > 0 ? (
                            <button type="button" onClick={() => scrollToSection('apikey')}>
                              API Key
                              <span>{apiKeyProviders.length}</span>
                            </button>
                          ) : null}
                        </div>
                      ) : null}

                      <div className="provider-picker-scroll" ref={pickerScrollRef}>
                        {customProviderMatches ? (
                          <section className="provider-picker-section">
                            {/* 自定义是个「新建」动作，不该占一整个卡片位；一行入口就够 */}
                            <button
                              className="provider-custom-row"
                              type="button"
                              onClick={() => setAddProviderMode('custom')}
                            >
                              <span className="provider-custom-row-icon">
                                <Icon name="plus" size={14} />
                              </span>
                              <span className="provider-custom-row-main">
                                <span className="provider-card-name">自定义端点</span>
                                <span className="provider-card-meta">OpenAI / Anthropic 兼容格式</span>
                              </span>
                              <Icon name="chevron-right" size={12} />
                            </button>
                          </section>
                        ) : null}

                        {subscriptionProviders.length > 0 ? (
                          <section className="provider-picker-section" data-section="subscription">
                            <div className="provider-picker-label">订阅服务</div>
                            <div className="provider-card-grid">
                              {subscriptionProviders.map((provider) => {
                                const oauth = provider.methods.find((method) => method.type === 'oauth')
                                return (
                                  <button
                                    key={`oauth-${provider.id}`}
                                    className="provider-card"
                                    type="button"
                                    onClick={() => setAuthProviderId(provider.id)}
                                  >
                                    <span className="provider-card-main">
                                      <span className="provider-card-name">{provider.name}</span>
                                      <span className="provider-card-meta">
                                        {provider.configured ? '已配置 · OAuth' : 'OAuth'}
                                        {oauth?.subscription ? ' · 订阅' : ''}
                                      </span>
                                    </span>
                                    <span className="provider-card-icon">
                                      <ProviderIcon provider={provider.id} size={30} />
                                    </span>
                                  </button>
                                )
                              })}
                            </div>
                          </section>
                        ) : null}

                        {apiKeyProviders.length > 0 ? (
                          <section className="provider-picker-section" data-section="apikey">
                            <div className="provider-picker-label">API KEY</div>
                            <div className="provider-card-grid">
                              {apiKeyProviders.map((provider) => {
                                const count = providerModelCount(provider.id)
                                return (
                                  <button
                                    key={`api-${provider.id}`}
                                    className="provider-card"
                                    type="button"
                                    onClick={() => setAuthProviderId(provider.id)}
                                  >
                                    <span className="provider-card-main">
                                      <span className="provider-card-name">{provider.name}</span>
                                      <span className="provider-card-meta">
                                        {provider.configured
                                          ? '已配置'
                                          : count > 0
                                            ? `${count} 个模型`
                                            : 'API Key'}
                                      </span>
                                    </span>
                                    <span className="provider-card-icon">
                                      <ProviderIcon provider={provider.id} size={30} />
                                    </span>
                                  </button>
                                )
                              })}
                            </div>
                          </section>
                        ) : null}

                        {!customProviderMatches &&
                        subscriptionProviders.length === 0 &&
                        apiKeyProviders.length === 0 ? (
                          <div className="provider-picker-empty">没有匹配的供应商</div>
                        ) : null}
                      </div>
                    </div>
                  )
                ) : (
                  <div className="provider-custom-form">
                    <button
                      className="provider-back"
                      type="button"
                      onClick={() => setAddProviderMode('login')}
                    >
                      <Icon name="chevron-left" size={12} />
                      所有供应商
                    </button>
                    {/* 常驻标签：占位符一填就消失，回头看不出这一格是什么 */}
                    <div className="settings-form-grid provider-form-grid">
                      <label className="provider-field">
                        <span className="provider-field-label">供应商 ID</span>
                        <input className="settings-input" placeholder="magpie" value={newProvider.id} onChange={(event) => setNewProvider({ ...newProvider, id: event.target.value })} />
                        <span className="provider-field-hint">只允许字母、数字、点、下划线、短横线</span>
                      </label>
                      <label className="provider-field is-wide">
                        <span className="provider-field-label">Base URL</span>
                        <input className="settings-input" placeholder="https://api.example.com/v1" value={newProvider.baseUrl} onChange={(event) => setNewProvider({ ...newProvider, baseUrl: event.target.value })} />
                        <span className="provider-field-hint">{baseUrlHint(newProvider.api)}</span>
                      </label>
                      <label className="provider-field">
                        <span className="provider-field-label">接口协议</span>
                        <select className="settings-input is-select" value={newProvider.api} onChange={(event) => setNewProvider({ ...newProvider, api: event.target.value })}>
                          <option value="openai-completions">openai-completions</option>
                          <option value="openai-responses">openai-responses</option>
                          <option value="anthropic-messages">anthropic-messages</option>
                          <option value="google-generative-ai">google-generative-ai</option>
                        </select>
                      </label>
                      <label className="provider-field">
                        <span className="provider-field-label">API Key（可选）</span>
                        <input className="settings-input" type="password" placeholder="sk-..." value={newProvider.apiKey} onChange={(event) => setNewProvider({ ...newProvider, apiKey: event.target.value })} />
                        <span className="provider-field-hint">留空则先创建，之后再填</span>
                      </label>
                      <div className="settings-form-divider">
                        模型
                        {/* 填好地址和 key 后应当能一键拉取，不必去翻对方文档 */}
                        <button
                          className="settings-ghost provider-discover"
                          type="button"
                          disabled={discovery.loading || !newProvider.baseUrl.trim()}
                          title={
                            !newProvider.baseUrl.trim()
                              ? '先填写 Base URL'
                              : '从供应商的模型接口读取可用模型'
                          }
                          onClick={() =>
                            discoverModels({
                              baseUrl: newProvider.baseUrl,
                              api: newProvider.api,
                              apiKey: newProvider.apiKey
                            })
                          }
                        >
                          {discovery.loading ? '获取中…' : '自动获取'}
                        </button>
                      </div>
                      {discovery.error ? (
                        <p className="provider-discover-error">{discovery.error}</p>
                      ) : null}
                      {discovery.models && discovery.models.length > 0 ? (
                        <div className="provider-discover-result">
                          <div className="provider-discover-head">
                            <span>{`找到 ${discovery.models.length} 个模型`}</span>
                            <div className="settings-actions">
                              <button
                                className="settings-ghost"
                                type="button"
                                onClick={() => selectAllDiscovered()}
                              >
                                全部选中
                              </button>
                              <button
                                className="settings-ghost"
                                type="button"
                                onClick={() => clearDiscovery()}
                              >
                                清空
                              </button>
                            </div>
                          </div>
                          <div className="provider-discover-list">
                            {discovery.models.map((model) => {
                              const picked = newProviderModels.some((item) => item.id === model.id)
                              return (
                                <label
                                  key={model.id}
                                  className={`provider-discover-item ${picked ? 'is-picked' : ''}`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={picked}
                                    onChange={() => toggleDiscovered(model)}
                                  />
                                  <span className="provider-discover-id mono">{model.id}</span>
                                  {model.contextWindow ? (
                                    <span className="provider-discover-meta">
                                      {`${Math.round(model.contextWindow / 1000)}k`}
                                    </span>
                                  ) : null}
                                </label>
                              )
                            })}
                          </div>
                        </div>
                      ) : null}
                      {newProviderModels.map((model, index) => (
                        <div className="provider-model-form" key={index}>
                          <div className="settings-form-grid provider-form-grid">
                            <label className="provider-field">
                              <span className="provider-field-label">模型 ID</span>
                              <input className="settings-input" placeholder="deepseek-v4" value={model.id} onChange={(event) => setNewProviderModels((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, id: event.target.value } : item))} />
                            </label>
                            <label className="provider-field">
                              <span className="provider-field-label">显示名称</span>
                              <input className="settings-input" placeholder="可选" value={model.name} onChange={(event) => setNewProviderModels((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item))} />
                            </label>
                            <label className="provider-field">
                              <span className="provider-field-label">上下文窗口</span>
                              <input className="settings-input" type="number" placeholder="128000" value={model.contextWindow} onChange={(event) => setNewProviderModels((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, contextWindow: event.target.value } : item))} />
                            </label>
                            <label className="provider-field">
                              <span className="provider-field-label">最大输出</span>
                              <input className="settings-input" type="number" placeholder="8192" value={model.maxTokens} onChange={(event) => setNewProviderModels((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, maxTokens: event.target.value } : item))} />
                            </label>
                            <label className="settings-check">
                              <input type="checkbox" checked={model.reasoning} onChange={(event) => setNewProviderModels((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, reasoning: event.target.checked } : item))} />
                              推理模型
                            </label>
                          </div>
                          {newProviderModels.length > 1 ? (
                            <div className="provider-model-form-head">
                              <button
                                className="settings-ghost is-danger"
                                type="button"
                                onClick={() => setNewProviderModels((items) => items.filter((_, itemIndex) => itemIndex !== index))}
                              >
                                移除
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ))}
                      <button className="settings-ghost" type="button" onClick={() => setNewProviderModels((items) => [...items, emptyModelForm()])}>
                        添加模型
                      </button>
                    </div>
                    <div className="settings-form-footer">
                      {/* 缺什么就说什么：按钮可用但表单不完整时，用户最需要这一行 */}
                      <p className={`settings-form-hint ${newProviderIssue ? 'is-warn' : ''}`}>
                        {newProviderIssue ?? '模型可以稍后添加；配置会写入 models.json。'}
                      </p>
                      <button
                        className="settings-button"
                        type="button"
                        disabled={busy || newProviderIssue !== null}
                        title={newProviderIssue ?? undefined}
                        onClick={createProvider}
                      >
                        {busy ? '添加中…' : '添加供应商'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {editModel ? (
        <div className="modal-overlay model-edit-overlay" onMouseDown={(event) => event.target === event.currentTarget && setEditModel(null)}>
          <div className="modal add-modal" role="dialog" aria-label="编辑模型">
            <div className="modal-head">
              <span className="modal-title">编辑模型</span>
              <button className="icon-button" type="button" title="关闭" onClick={() => setEditModel(null)}>
                <Icon name="x" size={14} />
              </button>
            </div>
            <div className="add-modal-body">
              <div className="settings-add-panel">
                <div className="settings-form-grid">
                  <input className="settings-input" placeholder="显示名称" value={editModel.name} onChange={(event) => setEditModel({ ...editModel, name: event.target.value })} />
                  <input className="settings-input" type="number" placeholder="上下文窗口" value={editModel.contextWindow} onChange={(event) => setEditModel({ ...editModel, contextWindow: event.target.value })} />
                  <input className="settings-input" type="number" placeholder="最大输出" value={editModel.maxTokens} onChange={(event) => setEditModel({ ...editModel, maxTokens: event.target.value })} />
                  <label className="settings-check">
                    <input type="checkbox" checked={editModel.reasoning} onChange={(event) => setEditModel({ ...editModel, reasoning: event.target.checked })} />
                    推理模型
                  </label>
                </div>
                <div className="settings-form-footer">
                  <p className="settings-form-hint mono">{modelLimitsIssue(editModel.contextWindow, editModel.maxTokens) || `${editModel.provider}/${editModel.id}`}</p>
                  <div className="settings-actions">
                    <button className="settings-ghost" type="button" onClick={() => setEditModel(null)}>取消</button>
                    <button className="settings-button" type="button" disabled={busy || !!modelLimitsIssue(editModel.contextWindow, editModel.maxTokens)} onClick={() => {
                      updateModel({
                        provider: editModel.provider,
                        id: editModel.id,
                        name: editModel.name,
                        contextWindow: Number(editModel.contextWindow) || undefined,
                        maxTokens: Number(editModel.maxTokens) || undefined,
                        reasoning: editModel.reasoning
                      })
                      setEditModel(null)
                    }}>保存</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <div className="provider-groups">
        {snapshot.providers.map((provider) => {
          const models = snapshot.models.filter((model) => model.provider === provider.id)
          const providerOn = provider.enabled !== 'off'
          return (
            <div className="provider-group model-provider-card" key={provider.id}>
              <div className="model-provider-card-head">
                <div className="model-provider-icon"><ProviderIcon provider={provider.id} size={22} /></div>
                <div className="provider-group-main">
                  <div className="settings-row-title">{provider.name || provider.id}</div>
                  <div className="settings-row-sub">{provider.api === 'sdk' ? `内置供应商 · ${models.length} 个模型` : provider.baseUrl || '未设置 Base URL'}</div>
                </div>
                <span className={`tag ${provider.auth ? 'is-accent' : 'is-warn'}`}>{provider.auth ? '已配置' : '未配置'}</span>
                <button className={`switch ${providerOn ? 'is-on' : ''}`} type="button" aria-label={`${provider.id} 启用状态`} aria-pressed={providerOn} disabled={busy || models.length === 0} onClick={() => setProviderEnabled(provider.id, !providerOn)}><span /></button>
              </div>
              <div className="model-provider-chips">
                {models.slice(0, 8).map((model) => <span className={`tag ${model.enabled === false ? 'is-dimmed' : ''}`} key={model.id}>{model.name || model.id}</span>)}
                {models.length > 8 ? <span className="tag">+{models.length - 8}</span> : null}
                {models.length === 0 ? <span className="settings-row-sub">暂无模型</span> : null}
              </div>
              <div className="model-provider-card-foot">
                <span className="settings-row-sub">{provider.hasApiKey ? 'API Key 已保存' : provider.auth ? '凭据已配置' : '尚未配置凭据'}</span>
                <div className="settings-actions">
                  <button className="settings-ghost" type="button" onClick={() => openManager(provider, 'models')}>模型</button>
                  <button className="settings-ghost" type="button" onClick={() => openManager(provider, 'config')}>配置</button>
                </div>
              </div>
            </div>
          )
        })}
        {snapshot.providers.length === 0 ? <Empty icon="cpu" title="没有供应商" text="点击上方“添加供应商”开始配置模型。" /> : null}
      </div>

      {managedProvider ? (
        <div className="modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && closeManager()}>
          <div className="modal add-modal" role="dialog" aria-label={managedProvider.view === 'models' ? '供应商模型' : '供应商配置'}>
            <div className="modal-head">
              <span className="modal-title">{managedProvider.view === 'models' ? '模型管理' : '供应商配置'}</span>
              <button className="icon-button" type="button" title="关闭" onClick={closeManager}><Icon name="x" size={14} /></button>
            </div>
            <div className="add-modal-body">
        {managedProvider.view === 'models' && providerModelCount(managedProvider.id) > 8 ? (
          <div className="settings-toolbar">
            <input className="settings-input is-search" placeholder="按模型名称 / id 过滤" value={query} onChange={(event) => setQuery(event.target.value)} />
          </div>
        ) : null}
        {snapshot.providers.filter((provider) => provider.id === managedProvider.id).map((provider) => {
          const models = providerModels(provider.id)
          const collapsed = expandedProviders[provider.id] !== true
          const providerOn = provider.enabled !== 'off'
          const authProvider = providerAuthById.get(provider.id)
          return (
            <div className="provider-group" key={provider.id}>
              {managedProvider.view === 'models' ? <div className="provider-group-head">
                <button
                  className="provider-collapse"
                  type="button"
                  title={collapsed ? '展开供应商' : '折叠供应商'}
                  aria-expanded={!collapsed}
                  onClick={() => setExpandedProviders((items) => ({ ...items, [provider.id]: collapsed }))}
                >
                  <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} size={13} />
                </button>
                <div className="provider-group-main">
                  <div className="settings-row-title">
                    <ProviderIcon provider={provider.id} size={14} />
                    {provider.id}
                    {provider.auth ? <span className="tag is-accent">凭据已配置</span> : <span className="tag is-warn">未配置凭据</span>}
                    {provider.hasApiKey ? <span className="tag">models.json 密钥</span> : null}
                    {provider.enabled === 'partial' ? <span className="tag">部分模型启用</span> : null}
                  </div>
                  <div className="settings-row-sub mono">
                    {provider.api === 'sdk'
                      ? `SDK 内置 · ${models.length} 个模型`
                      : `${provider.api} · ${provider.baseUrl || '未设置 baseUrl'} · ${models.length} 个模型 · 其中 ${models.filter((model) => model.configured).length} 个来自 models.json`}
                  </div>
                </div>
                <div className="settings-actions">
                  <button
                    className={`switch ${providerOn ? 'is-on' : ''}`}
                    type="button"
                    title={providerOn ? '关闭该供应商下所有模型' : '启用该供应商下所有模型'}
                    aria-pressed={providerOn}
                    disabled={busy}
                    onClick={() => setProviderEnabled(provider.id, !providerOn)}
                  >
                    <span />
                  </button>
                  {/* 编辑态由下面的编辑面板接管：保存/取消跟字段放在一起，
                      行首只保留开关，这样点「编辑」时整行不会突然空掉 */}
                  {editingProvider === provider.id ? null : (
                    <>
                      {/* 只留当前动作：添加模型。凭据、编辑、删除都进「更多」，
                          之前一行塞七个按钮，单个供应商就占掉半屏 */}
                      {provider.api !== 'sdk' ? (
                        <button
                          className="settings-ghost"
                          type="button"
                          onClick={() => {
                            const next = addingTo === provider.id ? null : provider.id
                            setAddingTo(next)
                            // 表单位于折叠区域内：不展开就会「点了没反应」
                            if (next) setExpandedProviders((items) => ({ ...items, [provider.id]: true }))
                          }}
                        >
                          添加模型
                        </button>
                      ) : null}
                      <div className="settings-more" ref={menuFor === provider.id ? menuRef : undefined}>
                        <button
                          className="icon-button"
                          type="button"
                          title="更多操作"
                          aria-haspopup="menu"
                          aria-expanded={menuFor === provider.id}
                          onClick={(event) => {
                            if (menuFor === provider.id) {
                              setMenuFor(null)
                              return
                            }
                            const box = event.currentTarget.getBoundingClientRect()
                            setMenuAt({ top: box.bottom + 4, left: Math.max(8, box.right - 184) })
                            setMenuFor(provider.id)
                          }}
                        >
                          <Icon name="more" size={14} />
                        </button>
                        {menuFor === provider.id ? (
                          <div
                            className="session-menu provider-menu"
                            role="menu"
                            style={{
                              // .session-menu 是 fixed 定位，这里按「更多」按钮的位置放菜单
                              top: menuAt?.top ?? 0,
                              left: menuAt?.left ?? 0
                            }}
                          >
                            {authProvider ? (
                              <button
                                type="button"
                                role="menuitem"
                                disabled={busy}
                                onClick={() => {
                                  setMenuFor(null)
                                  openProviderLogin(provider.id)
                                }}
                              >
                                <Icon name="key" size={13} />
                                {authProvider.configured ? '更换凭据' : '登录'}
                              </button>
                            ) : null}
                            {/* 按凭据的真实来源决定动作：auth.json 才是「退出登录」，
                                models.json 里的 apiKey 只能清除，混用会点了没反应 */}
                            {authProvider?.credentialSource === 'auth' ? (
                              <button
                                type="button"
                                role="menuitem"
                                disabled={busy}
                                onClick={() => {
                                  setMenuFor(null)
                                  logoutProvider(provider.id)
                                }}
                              >
                                <Icon name="logout" size={13} />
                                退出登录
                              </button>
                            ) : provider.hasApiKey ? (
                              <button
                                className="is-danger"
                                type="button"
                                role="menuitem"
                                disabled={busy}
                                onClick={() => {
                                  setMenuFor(null)
                                  clearProviderApiKey(provider.id)
                                }}
                              >
                                <Icon name="logout" size={13} />
                                清除 API Key
                              </button>
                            ) : null}
                            {provider.api !== 'sdk' ? (
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setMenuFor(null)
                                  startEditProvider(provider)
                                }}
                              >
                                <Icon name="pencil" size={13} />
                                编辑供应商
                              </button>
                            ) : null}
                            {provider.api !== 'sdk' ? (
                              <>
                                <div className="session-menu-sep" />
                                <button
                                  className="is-danger"
                                  type="button"
                                  role="menuitem"
                                  disabled={busy || provider.modelCount > 0}
                                  title={provider.modelCount > 0 ? '请先删除该供应商下的模型' : undefined}
                                  onClick={() => {
                                    setMenuFor(null)
                                    removeProvider(provider.id)
                                  }}
                                >
                                  <Icon name="trash" size={13} />
                                  删除供应商
                                </button>
                              </>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </>
                  )}
                </div>
              </div> : null}

              {managedProvider.view === 'config' ? (
                <div className="model-config-actions">
                  <div className="settings-row-title"><ProviderIcon provider={provider.id} size={16} /> {provider.name || provider.id}</div>
                  <div className="settings-actions">
                    {provider.api !== 'sdk' && editingProvider !== provider.id ? <button className="settings-ghost" type="button" onClick={() => startEditProvider(provider)}>编辑配置</button> : null}
                    {authProvider ? <button className="settings-ghost" type="button" disabled={busy} onClick={() => openProviderLogin(provider.id)}>{authProvider.configured ? '更换登录凭据' : '登录'}</button> : null}
                    {authProvider?.credentialSource === 'auth' ? <button className="settings-ghost" type="button" disabled={busy} onClick={() => logoutProvider(provider.id)}>退出登录</button> : null}
                    {provider.hasApiKey ? <button className="settings-ghost" type="button" disabled={busy} onClick={() => clearProviderApiKey(provider.id)}>清除 API Key</button> : null}
                    {provider.api !== 'sdk' ? <button className="settings-ghost is-danger" type="button" disabled={busy || provider.modelCount > 0} title={provider.modelCount > 0 ? '请先删除该供应商下的模型' : undefined} onClick={() => { removeProvider(provider.id); closeManager() }}>删除供应商</button> : null}
                  </div>
                </div>
              ) : null}

              {editingProvider === provider.id ? (
                <form
                  className="provider-edit"
                  onSubmit={(event) => {
                    event.preventDefault()
                    saveProvider()
                  }}
                >
                  <div className="settings-form-grid provider-form-grid">
                    <label className="provider-field is-wide">
                      <span className="provider-field-label">Base URL</span>
                      <input
                        className="settings-input"
                        placeholder="https://api.example.com/v1"
                        value={providerForm.baseUrl}
                        onChange={(event) => setProviderForm({ ...providerForm, baseUrl: event.target.value })}
                      />
                      <span className={`provider-field-hint ${providerFormIssue ? 'is-warn' : ''}`}>
                        {providerFormIssue ?? baseUrlHint(providerForm.api)}
                      </span>
                    </label>
                    <label className="provider-field">
                      <span className="provider-field-label">接口协议</span>
                      <select
                        className="settings-input is-select"
                        value={providerForm.api}
                        onChange={(event) => setProviderForm({ ...providerForm, api: event.target.value })}
                      >
                        <option value="openai-completions">openai-completions</option>
                        <option value="openai-responses">openai-responses</option>
                        <option value="anthropic-messages">anthropic-messages</option>
                        <option value="google-generative-ai">google-generative-ai</option>
                      </select>
                      <span className="provider-field-hint">写入 models.json 的 api 字段</span>
                    </label>
                    <label className="provider-field">
                      <span className="provider-field-label">API Key</span>
                      <input
                        className="settings-input"
                        type="password"
                        autoComplete="off"
                        placeholder={provider.hasApiKey ? '已保存，留空保持不变' : '未设置，留空保持不变'}
                        value={providerForm.apiKey}
                        onChange={(event) => setProviderForm({ ...providerForm, apiKey: event.target.value })}
                      />
                      <span className="provider-field-hint">留空沿用现有密钥；填写即覆盖 models.json 中的 apiKey</span>
                    </label>
                  </div>
                  <div className="settings-form-footer">
                    <p className="settings-form-hint">保存后写入 models.json，重载会话或新会话生效。</p>
                    <div className="settings-actions">
                      <button className="settings-ghost" type="button" onClick={() => {
                        if (managedProvider?.view === 'config') closeManager()
                        else setEditingProvider(null)
                      }}>取消</button>
                      <button
                        className="settings-button is-primary"
                        type="submit"
                        disabled={busy || providerFormIssue !== null}
                        title={providerFormIssue ?? undefined}
                      >
                        {busy ? '保存中…' : '保存'}
                      </button>
                    </div>
                  </div>
                </form>
              ) : null}

              {addingTo === provider.id ? (
                <div className="provider-add-model">
                  <div className="settings-form-grid">
                    <input className="settings-input" placeholder="模型 id，如 deepseek-v4" value={modelForm.id} onChange={(event) => setModelForm({ ...modelForm, id: event.target.value })} />
                    <input className="settings-input" placeholder="显示名称（可选）" value={modelForm.name} onChange={(event) => setModelForm({ ...modelForm, name: event.target.value })} />
                    <input className="settings-input" type="number" placeholder="上下文窗口（可选）" value={modelForm.contextWindow} onChange={(event) => setModelForm({ ...modelForm, contextWindow: event.target.value })} />
                    <input className="settings-input" type="number" placeholder="最大输出（可选）" value={modelForm.maxTokens} onChange={(event) => setModelForm({ ...modelForm, maxTokens: event.target.value })} />
                    <label className="settings-check">
                      <input type="checkbox" checked={modelForm.reasoning} onChange={(event) => setModelForm({ ...modelForm, reasoning: event.target.checked })} />
                      推理模型
                    </label>
                  </div>
                  <div className="settings-actions">
                    <button className="settings-ghost" type="button" onClick={() => setAddingTo(null)}>取消</button>
                    <button className="settings-button" type="button" disabled={busy || !modelForm.id.trim() || !!modelLimitsIssue(modelForm.contextWindow, modelForm.maxTokens)} onClick={() => saveModel(provider.id)}>保存模型</button>
                  </div>
                  {modelLimitsIssue(modelForm.contextWindow, modelForm.maxTokens) ? <p className="workbench-error">{modelLimitsIssue(modelForm.contextWindow, modelForm.maxTokens)}</p> : null}
                </div>
              ) : null}

              <div className={`settings-list provider-model-list ${collapsed || managedProvider.view === 'config' ? 'is-collapsed' : ''}`}>
                {models.map((model) => {
                  const isDefault = defaultModel?.provider === model.provider && defaultModel?.modelId === model.id
                  const isCurrent = snapshot.currentModel?.provider === model.provider && snapshot.currentModel?.id === model.id
                  const isEnabled = model.enabled !== false
                  const test = modelTests[JSON.stringify([model.provider, model.id])]
                  return (
                    <div className={`settings-row ${isEnabled ? '' : 'is-dimmed'}`} key={`${model.provider}/${model.id}`}>
                      <div className="settings-row-main">
                        <div className="settings-row-title">
                          {model.name || model.id}
                          {model.reasoning ? <span className="tag">推理</span> : null}
                          {model.configured ? <span className="tag">models.json</span> : <span className="tag">SDK 内置</span>}
                          {model.auth === false ? <span className="tag is-warn">未配置凭据</span> : null}
                          {isCurrent ? <span className="tag is-accent">当前会话</span> : null}
                          {isDefault ? <span className="tag is-accent">默认</span> : null}
                        </div>
                        <div className="settings-row-sub mono">
                          {model.id} · {model.contextWindow ? `${Math.round(model.contextWindow / 1000)}k 上下文` : '上下文未知'}
                        </div>
                        {test ? <div className={test.error ? 'workbench-error' : 'settings-row-sub'}>{test.pending ? '连接测试中…' : test.error ? `测试失败：${test.error}` : '连接成功'}</div> : null}
                      </div>
                      <button className="settings-ghost" type="button" disabled={test?.pending} onClick={() => testModel(model.provider, model.id)}>测试</button>
                      {model.configured ? <button className="settings-ghost" type="button" onClick={() => setEditModel({ provider: model.provider, id: model.id, name: model.name || model.id, contextWindow: String(model.contextWindow || ''), maxTokens: String(model.maxTokens || ''), reasoning: !!model.reasoning })}>编辑</button> : null}
                      {model.configured ? (deleteModelKey === `${model.provider}/${model.id}` ? <>
                        <button className="settings-ghost is-danger" type="button" disabled={busy} onClick={() => {
                          removeModel(model.provider, model.id); setDeleteModelKey(null)
                        }}>确认删除</button>
                        <button className="settings-ghost" type="button" onClick={() => setDeleteModelKey(null)}>取消</button>
                      </> : <button className="settings-ghost is-danger" type="button" disabled={busy} onClick={() => setDeleteModelKey(`${model.provider}/${model.id}`)}>删除</button>) : null}
                      <button
                        className={`icon-button model-default-button ${isDefault ? 'is-active' : ''}`}
                        type="button"
                        title={isDefault ? '当前默认模型' : '设为默认模型'}
                        aria-pressed={isDefault}
                        disabled={isDefault}
                        onClick={() => setDefaultModel(model, false)}
                      >
                        <Icon name="star" size={14} />
                      </button>
                      <button
                        className={`switch ${isEnabled ? 'is-on' : ''}`}
                        type="button"
                        title={
                          isEnabled
                            ? isDefault
                              ? '这是默认模型，关闭后新会话将没有可用的默认模型'
                              : '从模型选择器隐藏'
                            : '在模型选择器中显示'
                        }
                        aria-pressed={isEnabled}
                        onClick={() => {
                          // 关掉默认模型后新会话就没有默认值了，先问一句再动手
                          if (isEnabled && isDefault) {
                            const ok = window.confirm(
                              `${model.name || model.id} 是默认模型。\n关闭后它不再出现在模型选择器里，新会话将默认使用其他模型。\n\n确定关闭吗？`
                            )
                            if (!ok) return
                          }
                          setModelEnabled(model.provider, model.id, !isEnabled)
                        }}
                      >
                        <span />
                      </button>
                    </div>
                  )
                })}
                {models.length === 0 ? <div className="session-sublist-empty">这个供应商下还没有模型</div> : null}
              </div>
            </div>
          )
        })}
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}

function SubagentsTab({ snapshot }: { snapshot: SettingsSnapshot }): ReactElement {
  const reloadSession = useAppStore((state) => state.reloadSession)
  const addSubagent = useAppStore((state) => state.addSubagent)
  const busy = useAppStore((state) => state.settingsBusy)
  const subagents = snapshot.subagents
  const [showAdd, setShowAdd] = useState(false)
  const emptyForm = {
    name: '',
    description: '',
    prompt: '',
    auto: true,
    tools: ['read', 'grep', 'find', 'ls'] as string[],
    inheritSkills: false,
    inheritProjectContext: false,
    model: '',
    thinking: '',
    async: false
  }
  const [form, setForm] = useState(emptyForm)

  const toggleTool = (tool: string): void => {
    setForm((prev) => ({
      ...prev,
      tools: prev.tools.includes(tool)
        ? prev.tools.filter((item) => item !== tool)
        : [...prev.tools, tool]
    }))
  }

  const submit = (): void => {
    if (!form.name.trim()) return
    addSubagent({
      name: form.name.trim(),
      description: form.description.trim() || undefined,
      tools: form.tools,
      auto: form.auto,
      inheritSkills: form.inheritSkills,
      inheritProjectContext: form.inheritProjectContext,
      model: form.model.trim() || undefined,
      thinking: form.thinking || undefined,
      async: form.async,
      prompt: form.prompt.trim() || undefined
    })
    setForm(emptyForm)
    setShowAdd(false)
  }

  return (
    <>
      <SectionHead
        title="子代理"
        hint="子代理预设；内置项来自随包附带的 pi-subagents，同名用户/项目配置优先级更高"
        action={
          <div className="settings-actions">
            <button className="settings-ghost" type="button" onClick={() => setShowAdd(true)}>
              添加子代理
            </button>
            <button className="settings-ghost" type="button" onClick={reloadSession}>
              重载会话
            </button>
          </div>
        }
      />

      {showAdd ? (
        <div
          className="modal-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setShowAdd(false)
          }}
        >
          <div className="modal add-modal" role="dialog" aria-label="添加子代理">
            <div className="modal-head">
              <span className="modal-title">添加子代理</span>
              <button className="icon-button" type="button" title="关闭" onClick={() => setShowAdd(false)}>
                <Icon name="x" size={14} />
              </button>
            </div>
            <div className="add-modal-body">
              <div className="settings-add-panel subagent-form">
                <div className="settings-form-grid">
                  <input
                    className="settings-input"
                    placeholder="名称（slug），如 reviewer"
                    value={form.name}
                    onChange={(event) => setForm({ ...form, name: event.target.value })}
                  />
                  <input
                    className="settings-input is-wide"
                    placeholder="一句话描述（模型据此选择子代理）"
                    value={form.description}
                    onChange={(event) => setForm({ ...form, description: event.target.value })}
                  />
                  <textarea
                    className="settings-textarea is-wide"
                    rows={5}
                    placeholder="系统指令（Markdown）"
                    value={form.prompt}
                    onChange={(event) => setForm({ ...form, prompt: event.target.value })}
                  />
                </div>

                <div className="subagent-section">
                  <div className="subagent-label">工具模式</div>
                  <div className="subagent-options">
                    <label className="subagent-option">
                      <input
                        className="subagent-checkbox"
                        type="radio"
                        name="subagent-tool-mode"
                        checked={form.auto}
                        onChange={() => setForm({ ...form, auto: true })}
                      />
                      <span>自动（内置工具 + 按需搜索）</span>
                    </label>
                    <label className="subagent-option">
                      <input
                        className="subagent-checkbox"
                        type="radio"
                        name="subagent-tool-mode"
                        checked={!form.auto}
                        onChange={() => setForm({ ...form, auto: false })}
                      />
                      <span>手动选择</span>
                    </label>
                  </div>
                  {form.auto ? (
                    <div className="settings-row-sub">
                      自动挂载内置工具（read、bash、edit、write、grep、find、ls），扩展工具由子代理用 find_tools 搜索、use_tools 激活。
                    </div>
                  ) : null}
                </div>

                {form.auto ? null : (
                  <div className="subagent-section">
                    <div className="subagent-label">工具</div>
                    <div className="subagent-options">
                      {SUBAGENT_TOOL_OPTIONS.map((tool) => (
                        <label className="subagent-option" key={tool}>
                          <input
                            className="subagent-checkbox"
                            type="checkbox"
                            checked={form.tools.includes(tool)}
                            onChange={() => toggleTool(tool)}
                          />
                          <span className="mono">{tool}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                <div className="subagent-section">
                  <div className="subagent-label">资源</div>
                  <div className="subagent-options">
                    <label className="subagent-option">
                      <input
                        className="subagent-checkbox"
                        type="checkbox"
                        checked={form.inheritSkills}
                        onChange={(event) => setForm({ ...form, inheritSkills: event.target.checked })}
                      />
                      <span>继承父会话技能</span>
                    </label>
                    <label className="subagent-option">
                      <input
                        className="subagent-checkbox"
                        type="checkbox"
                        checked={form.inheritProjectContext}
                        onChange={(event) => setForm({ ...form, inheritProjectContext: event.target.checked })}
                      />
                      <span>继承项目上下文</span>
                    </label>
                  </div>
                </div>

                <div className="subagent-grid3">
                  <label className="subagent-field">
                    <span className="subagent-label">指定模型</span>
                    <input
                      className="settings-input"
                      placeholder="provider/model（留空跟随父会话）"
                      value={form.model}
                      onChange={(event) => setForm({ ...form, model: event.target.value })}
                    />
                  </label>
                  <label className="subagent-field">
                    <span className="subagent-label">思考级别</span>
                    <select
                      className="settings-input subagent-select"
                      value={form.thinking}
                      onChange={(event) => setForm({ ...form, thinking: event.target.value })}
                    >
                      {SUBAGENT_THINKING_OPTIONS.map((option) => (
                        <option key={option.value || 'inherit'} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="subagent-options subagent-toggles">
                  <label className="subagent-option">
                    <input
                      className="subagent-checkbox"
                      type="checkbox"
                      checked={form.async}
                      onChange={(event) => setForm({ ...form, async: event.target.checked })}
                    />
                    <span>默认在后台运行</span>
                  </label>
                </div>

                <div className="settings-form-footer">
                  <p className="settings-form-hint">
                    写入 ~/.pi/agent/agents/&lt;name&gt;.md；同名配置不会被覆盖。
                  </p>
                  <button
                    className="settings-button"
                    type="button"
                    disabled={busy || !form.name.trim()}
                    onClick={submit}
                  >
                    {busy ? '创建中…' : '创建子代理'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <div className="settings-subhead">配置文件 · {subagents.profiles.length}</div>
      <div className="settings-list">
        {subagents.profiles.map((profile) => (
          <div className="settings-row" key={profile.path}>
            <div className="settings-row-main">
              <div className="settings-row-title">
                <span className="mono">{profile.name}</span>
                <span className="tag">
                  {profile.scope === 'project' ? '项目' : profile.scope === 'builtin' ? '内置' : '全局'}
                </span>
                {profile.auto ? <span className="tag">自动</span> : null}
                {profile.model ? <span className="tag mono">{profile.model}</span> : null}
              </div>
              <div className="settings-row-sub">{profile.description || '没有描述'}</div>
              <div className="settings-row-meta">
                <span>
                  <span className="meta-label">工具</span>{' '}
                  {profile.auto
                    ? '内置工具 + 按需搜索'
                    : profile.tools.length > 0
                      ? profile.tools.join(', ')
                      : '无'}
                </span>
                {profile.inheritSkills ? <span>技能</span> : null}
                {profile.inheritProjectContext ? <span>项目上下文</span> : null}
                {profile.async ? <span>后台</span> : null}
                {profile.thinking ? (
                  <span>
                    <span className="meta-label">思考</span> {profile.thinking}
                  </span>
                ) : null}
              </div>
              <div className="settings-row-path mono">{shortPath(profile.path)}</div>
            </div>
            <button className="settings-ghost" type="button" onClick={() => openPath(profile.path)}>
              打开
            </button>
          </div>
        ))}
        {subagents.profiles.length === 0 ? (
          <Empty
            icon="users"
            title="还没有子代理配置"
            text="在 ~/.pi/agent/agents 或项目的 .pi/agents 下放一个带 frontmatter 的 .md 配置。"
          />
        ) : null}
      </div>

      <div className="settings-subhead">当前可用工具 · {snapshot.subagentTools.length}</div>
      <div className="settings-list">
        {snapshot.subagentTools.map((tool) => (
          <div className="settings-row" key={tool.name}>
            <div className="settings-row-main">
              <div className="settings-row-title mono">{tool.name}</div>
              <div className="settings-row-sub">{tool.description || '没有描述'}</div>
            </div>
          </div>
        ))}
        {snapshot.subagentTools.length === 0 ? (
          <div className="settings-muted">
            当前会话没有 agent 类工具。安装提供 subagent 工具的扩展后，重载会话即可使用。
          </div>
        ) : null}
      </div>
    </>
  )
}

function SkillsTab({ snapshot }: { snapshot: SettingsSnapshot }): ReactElement {
  const setSkillManual = useAppStore((state) => state.setSkillManual)
  const addSkill = useAppStore((state) => state.addSkill)
  const busy = useAppStore((state) => state.settingsBusy)
  const [form, setForm] = useState({ name: '', description: '', body: '' })
  const [showAdd, setShowAdd] = useState(false)
  const [source, setSource] = useState('')
  const installSkill = useAppStore((state) => state.installSkill)
  const [query, setQuery] = useState('')
  const shownSkills = snapshot.skills.filter((skill) => {
    if (!query.trim()) return true
    return `${skill.name} ${skill.description}`.toLowerCase().includes(query.trim().toLowerCase())
  })

  const submit = (): void => {
    if (!form.name.trim()) return
    addSkill({ name: form.name.trim(), description: form.description.trim(), body: form.body })
    setForm({ name: '', description: '', body: '' })
    setShowAdd(false)
  }

  return (
    <>
      <SectionHead
        title="技能"
        hint="开关 = 仅手动调用（不给模型自动调用）；改动重载会话后生效"
        action={
          <div className="settings-actions">
            <button className="settings-ghost" type="button" onClick={() => setShowAdd(true)}>
              添加技能
            </button>
            <button className="settings-ghost" type="button" onClick={() => openPath(snapshot.paths.agentDir)}>
              打开 agent 目录
            </button>
          </div>
        }
      />

      {showAdd ? (
        <div
          className="modal-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setShowAdd(false)
          }}
        >
          <div className="modal add-modal" role="dialog" aria-label="添加技能">
            <div className="modal-head">
              <span className="modal-title">添加技能</span>
              <button className="icon-button" type="button" title="关闭" onClick={() => setShowAdd(false)}>
                <Icon name="x" size={14} />
              </button>
            </div>
            <div className="add-modal-body">
              <div className="settings-add-panel">
                <div className="settings-form-grid">
                  <input
                    className="settings-input"
                    placeholder="技能名称，如 deploy-check"
                    value={form.name}
                    onChange={(event) => setForm({ ...form, name: event.target.value })}
                  />
                  <input
                    className="settings-input is-wide"
                    placeholder="一句话描述（模型据此判断何时使用）"
                    value={form.description}
                    onChange={(event) => setForm({ ...form, description: event.target.value })}
                  />
                  <textarea
                    className="settings-textarea is-wide"
                    rows={5}
                    placeholder="技能正文（Markdown），例如步骤、命令与注意事项"
                    value={form.body}
                    onChange={(event) => setForm({ ...form, body: event.target.value })}
                  />
                </div>
                <div className="settings-form-footer">
                  <p className="settings-form-hint">
                    写入 ~/.pi/agent/skills/&lt;slug&gt;/SKILL.md；创建后自动重载会话。
                  </p>
                  <button
                    className="settings-button"
                    type="button"
                    disabled={busy || !form.name.trim()}
                    onClick={submit}
                  >
                    {busy ? '创建中…' : '创建技能'}
                  </button>
                </div>
                <div className="settings-source-row">
                  <input
                    className="settings-input"
                    placeholder="或从本地路径 / GitHub 安装（含 SKILL.md）"
                    value={source}
                    onChange={(event) => setSource(event.target.value)}
                  />
                  <button
                    className="settings-ghost"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      void window.pi.pickDirectory().then((dir) => {
                        if (dir) setSource(dir)
                      })
                    }}
                  >
                    选择目录…
                  </button>
                  <button
                    className="settings-button"
                    type="button"
                    disabled={busy || !source.trim()}
                    onClick={() => {
                      installSkill(source.trim())
                      setSource('')
                    }}
                  >
                    {busy ? '安装中…' : '安装'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {snapshot.skills.length > 8 ? (
        <div className="settings-toolbar">
          <input
            className="settings-input is-search"
            placeholder="按名称 / 描述过滤"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <span className="settings-toolbar-count">
            {shownSkills.length} / {snapshot.skills.length}
          </span>
        </div>
      ) : null}

      <div className="settings-list">
        {shownSkills.map((skill) => (
          <div className="settings-row" key={skill.path}>
            <div className="settings-row-main">
              <div className="settings-row-title">
                {skill.name}
                {skill.disableModelInvocation ? <span className="tag is-warn">仅手动</span> : null}
              </div>
              <div className="settings-row-sub">{skill.description || '没有描述'}</div>
              <div className="settings-row-path mono">{shortPath(skill.path)}</div>
            </div>
            <button className="settings-ghost" type="button" onClick={() => openPath(skill.path)}>
              打开
            </button>
            <button
              className={`switch ${skill.disableModelInvocation ? '' : 'is-on'}`}
              type="button"
              title={skill.disableModelInvocation ? '恢复模型可自动调用' : '设为仅手动调用'}
              aria-pressed={!skill.disableModelInvocation}
              onClick={() => setSkillManual(skill.path, !skill.disableModelInvocation)}
            >
              <span />
            </button>
          </div>
        ))}
        {snapshot.skills.length === 0 ? (
          <Empty
            icon="book"
            title="还没有技能"
            text="用上方表单创建，或把技能目录放到 ~/.pi/agent/skills 或项目的 .pi/skills 下。"
          />
        ) : null}
      </div>
      {snapshot.skillDiagnostics.length > 0 ? (
        <div className="settings-warnings">
          {snapshot.skillDiagnostics.map((item, index) => (
            <div key={index}>{item}</div>
          ))}
        </div>
      ) : null}
    </>
  )
}

function PackageRow({ source }: { source: string }): ReactElement {
  const removePackage = useAppStore((state) => state.removePackage)
  const busy = useAppStore((state) => state.settingsBusy)
  const removing = useAppStore((state) => state.removingSource === source)
  const [confirming, setConfirming] = useState(false)
  const known = PACKAGE_MARKET.find((pkg) => pkg.source === source)
  const installed = useAppStore((state) => state.settings?.packages.find((pkg) => pkg.source === source))
  const update = useAppStore((state) => state.packageUpdates.find((item) => item.source === source))
  const updating = useAppStore((state) => state.updatingPackage === source)
  const setPackageEnabled = useAppStore((state) => state.setPackageEnabled)
  const updatePackage = useAppStore((state) => state.updatePackage)
  const enabled = installed?.enabled ?? true

  return (
    <div className="settings-row">
      <div className="settings-row-main">
        <div className="settings-row-title mono">{source}</div>
        <div className="settings-row-sub">
          {known ? known.description : '来自外部源，未收录在精选插件市场'}
        </div>
        {update ? <div className="settings-row-sub is-warn">发现新版本，可手动更新</div> : null}
      </div>
      <div className="settings-actions">
        <button
          className={`switch ${enabled ? 'is-on' : ''}`}
          type="button"
          title={enabled ? '禁用插件' : '启用插件'}
          aria-label={enabled ? '禁用插件' : '启用插件'}
          disabled={busy}
          onClick={() => setPackageEnabled(source, !enabled)}
        >
          <span />
        </button>
        {update ? (
          <button
            className="settings-button"
            type="button"
            disabled={busy}
            onClick={() => updatePackage(source)}
          >
            {updating ? (
              <>
                <span className="spinner" />
                更新中…
              </>
            ) : (
              '更新'
            )}
          </button>
        ) : null}
      </div>
        {confirming ? (
          <div className="settings-actions">
            <button className="settings-ghost" type="button" onClick={() => setConfirming(false)}>
              取消
            </button>
            <button
              className="settings-button is-danger"
              type="button"
              disabled={busy}
              onClick={() => {
                removePackage(source)
                setConfirming(false)
              }}
            >
              {removing ? (
                <>
                  <span className="spinner" />
                  移除中…
                </>
              ) : (
                '确认移除'
              )}
            </button>
          </div>
        ) : (
          <button className="settings-ghost" type="button" disabled={busy} onClick={() => setConfirming(true)}>
            移除
          </button>
        )}
    </div>
  )
}

function MarketCard({ pkg }: { pkg: MarketPackage }): ReactElement {
  const installPackage = useAppStore((state) => state.installPackage)
  const removePackage = useAppStore((state) => state.removePackage)
  const busy = useAppStore((state) => state.settingsBusy)
  const installingSource = useAppStore((state) => state.installingSource)
  const removingSource = useAppStore((state) => state.removingSource)
  const installed = useAppStore((state) => state.settings?.packages.some((item) => item.source === pkg.source) ?? false)
  const [confirming, setConfirming] = useState(false)
  const removing = removingSource === pkg.source

  return (
    <div className="market-card">
      <div className="market-card-head">
        <span className="market-name mono">{pkg.name}</span>
        {pkg.featured ? <span className="tag is-accent">推荐</span> : null}
      </div>
      <p className="market-desc">{pkg.description}</p>
      <div className="market-foot">
        <span className="market-tags">{pkg.tags.join(' · ')}</span>
        {installed ? (
          confirming || removing ? (
            <div className="settings-actions">
              {removing ? (
                <span className="settings-busy">
                  <span className="spinner" />
                  卸载中…
                </span>
              ) : (
                <>
                  <button className="settings-ghost" type="button" onClick={() => setConfirming(false)}>
                    取消
                  </button>
                  <button
                    className="settings-button is-danger"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      removePackage(pkg.source)
                      setConfirming(false)
                    }}
                  >
                    确认卸载
                  </button>
                </>
              )}
            </div>
          ) : (
            <button
              className="settings-ghost market-remove"
              type="button"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              卸载
            </button>
          )
        ) : (
          <button
            className="settings-button"
            type="button"
            disabled={busy}
            onClick={() => installPackage(pkg.source)}
          >
            {installingSource === pkg.source ? (
              <>
                <span className="spinner" />
                安装中…
              </>
            ) : (
              '安装'
            )}
          </button>
        )}
      </div>
    </div>
  )
}

/** 插件管理：安装/移除 package、查看已加载扩展 */
function PluginManageTab({ snapshot }: { snapshot: SettingsSnapshot }): ReactElement {
  const reloadSession = useAppStore((state) => state.reloadSession)
  const installPackage = useAppStore((state) => state.installPackage)
  const busy = useAppStore((state) => state.settingsBusy)
  const installingSource = useAppStore((state) => state.installingSource)
  const packageUpdateError = useAppStore((state) => state.packageUpdateError)
  const checkingPackageUpdates = useAppStore((state) => state.checkingPackageUpdates)
  const checkPackageUpdates = useAppStore((state) => state.checkPackageUpdates)
  const settingsError = useAppStore((state) => state.settingsError)
  const [source, setSource] = useState('')
  const [submitted, setSubmitted] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (event: MouseEvent): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [menuOpen])

  const submit = (): void => {
    const value = source.trim()
    if (!value) return
    setSubmitted(value)
    installPackage(value)
    setSource('')
  }

  return (
    <>
      <SectionHead
        title="插件与扩展"
        hint="安装或移除 pi package，重载会话后生效"
        action={
          <div className="settings-actions">
            <div className="settings-menu-wrap" ref={menuRef}>
              <button
                className={`settings-ghost is-icon ${menuOpen ? 'is-open' : ''}`}
                type="button"
                title="更多操作"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((open) => !open)}
              >
                <Icon name="more" size={15} />
              </button>
              {menuOpen ? (
                <div className="settings-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false)
                      openPath(snapshot.paths.extensions)
                    }}
                  >
                    <Icon name="folder" size={13} />
                    扩展目录
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false)
                      openPath(snapshot.paths.packages)
                    }}
                  >
                    <Icon name="folder" size={13} />
                    插件目录
                  </button>
                  <div className="settings-menu-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy || checkingPackageUpdates}
                    onClick={() => {
                      setMenuOpen(false)
                      checkPackageUpdates()
                    }}
                  >
                    <Icon name="refresh" size={13} />
                    检查插件更新
                  </button>
                </div>
              ) : null}
            </div>
            <button className="settings-ghost" type="button" onClick={reloadSession}>
              重载会话
            </button>
          </div>
        }
      />

      <div className="settings-form">
        <input
          className="settings-input"
          placeholder="npm:pi-xxx 或 git:https://github.com/owner/repo"
          value={source}
          onChange={(event) => setSource(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') submit()
          }}
        />
        <button className="settings-button" type="button" disabled={busy || !source.trim()} onClick={submit}>
          {installingSource && installingSource === submitted ? (
            <>
              <span className="spinner" />
              安装中…
            </>
          ) : (
            '安装'
          )}
        </button>
      </div>
      {settingsError ? (
        <div className="settings-error" title={settingsError}>
          {settingsError}
        </div>
      ) : null}

      {checkingPackageUpdates ? (
        <div className="settings-muted is-inline">
          <span className="spinner" />
          正在检查插件更新…
        </div>
      ) : null}
      {packageUpdateError ? <div className="settings-error">{packageUpdateError}</div> : null}

      <div className="settings-subhead">已安装的包</div>
      <div className="settings-list">
        {snapshot.packages.map((pkg) => (
          <PackageRow key={pkg.source} source={pkg.source} />
        ))}
        {snapshot.packages.length === 0 ? <div className="settings-muted">没有配置 packages</div> : null}
      </div>

      <div className="settings-subhead">已加载的扩展 · {snapshot.extensions.length}</div>
      <div className="settings-list">
        {snapshot.extensions.map((extension) => (
          <div className="settings-row" key={extension.path}>
            <div className="settings-row-main">
              <div className="settings-row-title mono">{shortPath(extension.path)}</div>
              <div className="settings-row-sub is-clamp">
                {extension.description ?? '未注册工具，提供命令、快捷键或事件钩子'}
              </div>
              <div className="settings-row-sub">
                {extension.tools.length} 个工具
                {extension.commands.length > 0 ? ` · ${extension.commands.length} 个命令` : ''}
                {extension.hidden ? ' · 隐藏' : ''}
              </div>
              {extension.tools.length > 0 ? (
                <div className="settings-row-path mono">{extension.tools.join(', ')}</div>
              ) : null}
            </div>
          </div>
        ))}
        {snapshot.extensions.length === 0 ? <div className="settings-muted">没有加载到扩展</div> : null}
      </div>

      {snapshot.extensionErrors.length > 0 || snapshot.extensionWarnings.length > 0 ? (
        <div className="settings-warnings">
          {snapshot.extensionErrors.map((item, index) => (
            <div key={`e${index}`}>错误 · {item}</div>
          ))}
          {snapshot.extensionWarnings.map((item, index) => (
            <div key={`w${index}`}>警告 · {item}</div>
          ))}
        </div>
      ) : null}
    </>
  )
}

/** 插件市场：精选列表 + 搜索，只负责发现和安装 */
function PluginMarketTab(): ReactElement {
  const [query, setQuery] = useState('')
  const [remote, setRemote] = useState<MarketPackage[]>([])
  const [sync, setSync] = useState<{ loading: boolean; error?: string }>({ loading: true })

  const load = useCallback(async (force = false): Promise<void> => {
    setSync((prev) => ({ ...prev, loading: true, error: undefined }))
    try {
      const result = await window.pi.marketCatalog(force)
      setRemote(result.packages)
      setSync({ loading: false, error: result.error })
    } catch (error) {
      setSync({
        loading: false,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const catalog = useMemo(() => mergeMarketPackages(PACKAGE_MARKET, remote), [remote])

  const market = catalog.filter((pkg) => {
    if (!query.trim()) return true
    const haystack = `${pkg.name} ${pkg.description} ${pkg.tags.join(' ')}`.toLowerCase()
    return haystack.includes(query.trim().toLowerCase())
  })

  return (
    <>
      <SectionHead
        title="插件市场"
        hint={`已收录 ${catalog.length} 个 pi package，一键安装；装好后到「插件管理」里查看和卸载`}
        action={
          <div className="settings-actions">
            <input
              className="settings-input is-search"
              placeholder="搜索插件 / 标签"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <button
              className="settings-ghost is-icon"
              type="button"
              title="刷新在线目录"
              disabled={sync.loading}
              onClick={() => void load(true)}
            >
              <Icon name="refresh" size={14} />
            </button>
          </div>
        }
      />

      {sync.loading ? <div className="settings-muted">正在同步 pi.dev 插件目录…</div> : null}
      {sync.error ? (
        <div className="settings-muted">在线目录同步失败，已使用内置精选：{sync.error}</div>
      ) : null}

      <div className="market-grid">
        {market.map((pkg) => (
          <MarketCard key={pkg.source} pkg={pkg} />
        ))}
        {market.length === 0 ? <div className="settings-muted">没有匹配的插件</div> : null}
      </div>
    </>
  )
}

function McpRow({ server }: { server: McpServerInfo }): ReactElement {
  const setMcpEnabled = useAppStore((state) => state.setMcpEnabled)
  const removeMcpServer = useAppStore((state) => state.removeMcpServer)
  const loginMcp = useAppStore((state) => state.loginMcp)
  const logoutMcp = useAppStore((state) => state.logoutMcp)
  const reconnectMcp = useAppStore((state) => state.reconnectMcp)
  const busy = useAppStore((state) => state.settingsBusy)
  const [confirming, setConfirming] = useState(false)

  return (
    <div className="settings-row">
      <div className="settings-row-main">
        <div className="settings-row-title">
          {server.name}
          <span className="tag">{server.scope === 'project' ? '项目' : '全局'}</span>
          <span className="tag">{server.transport}</span>
          {server.toolCount > 0 ? <span className="tag">{server.toolCount} 个直出工具</span> : null}
        </div>
        {server.description ? <div className="settings-row-sub">{server.description}</div> : null}
        <div className="settings-row-path mono">{shortPath(server.source)}</div>
      </div>
      {confirming ? (
        <div className="settings-actions">
          <button className="settings-ghost" type="button" onClick={() => setConfirming(false)}>
            取消
          </button>
          <button
            className="settings-button is-danger"
            type="button"
            disabled={busy}
            onClick={() => {
              removeMcpServer(server.name, server.scope)
              setConfirming(false)
            }}
          >
            确认移除
          </button>
        </div>
      ) : (
        <div className="settings-actions">
          {server.oauth && server.enabled ? (
            <>
              <button
                className="settings-ghost"
                type="button"
                disabled={busy}
                title="使用浏览器完成 MCP 服务的 OAuth 授权"
                onClick={() => loginMcp(server.name)}
              >
                登录
              </button>
              <button
                className="settings-ghost is-danger"
                type="button"
                disabled={busy}
                title="清除本机保存的 MCP OAuth 凭据"
                onClick={() => logoutMcp(server.name)}
              >
                退出
              </button>
            </>
          ) : null}
          <button
            className="settings-ghost"
            type="button"
            disabled={busy}
            title="重新加载会话并重连所有 MCP 服务"
            onClick={() => reconnectMcp(server.name)}
          >
            重连
          </button>
          <button className="settings-ghost" type="button" disabled={busy} onClick={() => setConfirming(true)}>
            移除
          </button>
        </div>
      )}
      <button
        className={`switch ${server.enabled ? 'is-on' : ''}`}
        type="button"
        aria-pressed={server.enabled}
        title={server.enabled ? '停用' : '启用'}
        onClick={() => setMcpEnabled(server.name, !server.enabled, server.scope)}
      >
        <span />
      </button>
    </div>
  )
}

const MCP_JSON_SAMPLE = `{
  "filesystem": {
    "command": "npx",
    "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
  }
}`

const MCP_FORMATS: Array<{ label: string; value: string }> = [
  { label: 'URL', value: 'https://mcp.example.com/mcp' },
  { label: '命令行', value: 'npx -y @modelcontextprotocol/server-everything' },
  { label: 'pi mcp add', value: 'pi mcp add docs --url https://mcp.example.com/mcp' },
  {
    label: 'claude mcp add',
    value: 'claude mcp add --transport http docs https://mcp.example.com/mcp'
  },
  {
    label: 'claude mcp add-json',
    value: 'claude mcp add-json docs \'{"type":"http","url":"https://mcp.example.com/mcp"}\''
  },
  { label: 'codex mcp add', value: 'codex mcp add fetch -- uvx mcp-server-fetch' },
  {
    label: 'gemini mcp add',
    value: 'gemini mcp add --transport http docs https://mcp.example.com/mcp'
  },
  {
    label: 'code --add-mcp',
    value: 'code --add-mcp \'{"name":"fetch","command":"uvx","args":["mcp-server-fetch"]}\''
  },
  {
    label: 'mcpServers 配置（Claude / Cursor / Gemini）',
    value: '{"mcpServers":{"fetch":{"command":"uvx","args":["mcp-server-fetch"]}}}'
  },
  {
    label: 'VS Code 的 mcp.json',
    value: '{"servers":{"docs":{"type":"http","url":"https://mcp.example.com/mcp"}}}'
  },
  {
    label: 'Zed 设置',
    value: '{"context_servers":{"fetch":{"command":"uvx","args":["mcp-server-fetch"]}}}'
  },
  {
    label: 'opencode 配置',
    value: '{"mcp":{"docs":{"type":"remote","url":"https://mcp.example.com/mcp"}}}'
  },
  { label: '单个服务器的 JSON', value: '{"type":"http","url":"https://mcp.example.com/mcp"}' },
  {
    label: '按名称列出的服务器（JSON）',
    value: '{"fetch":{"command":"uvx","args":["mcp-server-fetch"]}}'
  }
]

function ComputerUseTab({ snapshot }: { snapshot: SettingsSnapshot }): ReactElement {
  const workspace = useAppStore((state) => state.active)
  const [refreshing, setRefreshing] = useState(false)
  const send = (command: HostCommand): void => {
    if (workspace) window.pi.send(workspace, command)
  }
  const info = snapshot.computerUse
  // 宿主读完权限会回一版新快照，这时才算刷新结束
  useEffect(() => {
    setRefreshing(false)
  }, [snapshot])
  // 宿主报错时不会回快照，用超时兜底，避免按钮一直停在禁用状态
  useEffect(() => {
    if (!refreshing) return
    const timer = setTimeout(() => setRefreshing(false), 20_000)
    return () => clearTimeout(timer)
  }, [refreshing])
  if (!info) {
    return (
      <SectionHead
        title="电脑操控"
        hint="通过辅助功能与屏幕录制控制本机应用；当前构建未包含原生 helper。"
      />
    )
  }
  const permissions = info.permissions
  const rows: Array<{ key: 'accessibility' | 'screenRecording'; label: string; hint: string }> = [
    {
      key: 'accessibility',
      label: '辅助功能',
      hint: '读取窗口结构、点击元素和发送键盘输入都需要这项权限。'
    },
    {
      key: 'screenRecording',
      label: '屏幕与系统录制',
      hint: '观察窗口时截取目标窗口画面并定位窗口；缺少时无法观察或执行电脑操作。'
    }
  ]
  return (
    <>
      <SectionHead
        title="电脑操控"
        hint="模型通过 computer_list_apps、computer_observe、computer_act 操作本机应用。终端与 Pi Desktop 自身始终被排除。"
        action={
          info.enabled ? (
            <button
              className="settings-ghost is-icon"
              type="button"
              title="刷新授权状态"
              disabled={refreshing}
              onClick={() => {
                setRefreshing(true)
                send({ type: 'computer-use-refresh' })
              }}
            >
              <Icon name="refresh" size={14} />
            </button>
          ) : undefined
        }
      />
      {!info.enabled ? (
        <div className="settings-warnings">
          <div>当前平台或构建不支持电脑控制（仅 macOS 且需要随包编译的 helper）。</div>
        </div>
      ) : null}
      {rows.map((row) => {
        const granted = permissions ? permissions[row.key] : false
        return (
          <div className="settings-row" key={row.key}>
            <div className="settings-row-main">
              <div className="settings-row-title">{row.label}</div>
              <div className="settings-row-sub">
                {row.hint}
                {info.appName ? ` 在系统设置中授权「${info.appName}」，不是「Pi Desktop」。` : ''}
              </div>
            </div>
            <div className="settings-actions">
              <span className={`tag ${granted ? 'is-accent' : ''}`}>{granted ? '已授权' : '未授权'}</span>
              {!granted ? (
                <button
                  className="settings-button"
                  type="button"
                  onClick={() => send({ type: 'computer-use-permission', permission: row.key })}
                >
                  申请权限
                </button>
              ) : null}
            </div>
          </div>
        )
      })}
      <div className="settings-subhead">已允许观察的应用</div>
      {info.allowedApps.length === 0 ? (
        <div className="settings-muted">还没有记住任何应用；观察时选择“本会话允许”后会出现在这里。</div>
      ) : (
        info.allowedApps.map((app) => (
          <div className="settings-row" key={app}>
            <div className="settings-row-main">
              <div className="settings-row-title mono">{app}</div>
            </div>
            <div className="settings-actions">
              <button
                className="settings-ghost"
                type="button"
                onClick={() => send({ type: 'computer-use-forget-app', app })}
              >
                移除授权
              </button>
            </div>
          </div>
        ))
      )}
      <div className="settings-muted">
        权限弹窗仍需在系统设置中由你本人确认；动作审批与观察授权互相独立。请求批准和自动审批模式下动作每次都要确认，完全权限模式沿用现有免审批规则，原生保护名单仍然生效。
      </div>
    </>
  )
}

function McpTab({ snapshot }: { snapshot: SettingsSnapshot }): ReactElement {
  const reloadSession = useAppStore((state) => state.reloadSession)
  const addMcpServer = useAppStore((state) => state.addMcpServer)
  const busy = useAppStore((state) => state.settingsBusy)
  const [scope, setScope] = useState<'global' | 'project'>('global')
  const [json, setJson] = useState(MCP_JSON_SAMPLE)
  const [name, setName] = useState('')
  const [showAdd, setShowAdd] = useState(false)
  const target = scope === 'project' ? snapshot.paths.mcpProject : snapshot.paths.mcp

  return (
    <>
      <SectionHead
        title="MCP"
        hint="支持 mcpServers / VS Code / Zed / opencode、单个服务器与 URL / 命令 / 各 CLI 命令；可选择全局或当前项目，重载会话后连接生效"
        action={
          <div className="settings-actions">
            <button className="settings-ghost" type="button" onClick={() => setShowAdd(true)}>
              添加服务
            </button>
            <button className="settings-ghost" type="button" onClick={() => openPath(snapshot.paths.mcp)}>
              全局配置
            </button>
            {snapshot.paths.mcpProject ? (
              <button
                className="settings-ghost"
                type="button"
                onClick={() => openPath(snapshot.paths.mcpProject)}
              >
                项目配置
              </button>
            ) : null}
            <button className="settings-ghost" type="button" onClick={reloadSession}>
              重载会话
            </button>
          </div>
        }
      />

      {showAdd ? (
        <div
          className="modal-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setShowAdd(false)
          }}
        >
          <div className="modal add-modal" role="dialog" aria-label="添加 MCP 服务">
            <div className="modal-head">
              <span className="modal-title">添加 MCP 服务</span>
              <button className="icon-button" type="button" title="关闭" onClick={() => setShowAdd(false)}>
                <Icon name="x" size={14} />
              </button>
            </div>
            <div className="add-modal-body">
              <div className="settings-add-panel">
                <div className="settings-subhead market-head">
                  <span>服务范围</span>
                  <div className="segmented">
                    <button
                      className={scope === 'global' ? 'is-active' : ''}
                      type="button"
                      onClick={() => setScope('global')}
                    >
                      全局
                    </button>
                    <button
                      className={scope === 'project' ? 'is-active' : ''}
                      type="button"
                      onClick={() => setScope('project')}
                    >
                      项目
                    </button>
                  </div>
                </div>
                <input
                  className="settings-input is-wide"
                  placeholder="名称（可选：单服务器 JSON / URL / 命令时使用）"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
                <textarea
                  className="settings-textarea is-wide mono"
                  rows={6}
                  value={json}
                  onChange={(event) => setJson(event.target.value)}
                  spellCheck={false}
                />
                <details className="mcp-formats">
                  <summary>支持的格式（点击填入示例）</summary>
                  <div className="mcp-format-list">
                    {MCP_FORMATS.map((item) => (
                      <button
                        key={item.label}
                        className="mcp-format"
                        type="button"
                        onClick={() => setJson(item.value)}
                      >
                        <span className="mcp-format-label">{item.label}</span>
                        <span className="mcp-format-value">{item.value}</span>
                      </button>
                    ))}
                  </div>
                </details>
                <div className="settings-form-footer">
                  <p className="settings-form-hint mono">
                    写入 {target || '项目 .pi/mcp.json'}（项目级需项目被信任后生效）
                  </p>
                  <button
                    className="settings-button"
                    type="button"
                    disabled={busy || !json.trim()}
                    onClick={() => {
                      addMcpServer({ scope, json, name: name.trim() || undefined })
                      setShowAdd(false)
                    }}
                  >
                    {busy ? '写入中…' : '添加配置'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <div className="settings-subhead">已配置 · {snapshot.mcpServers.length}</div>
      <div className="settings-list">
        {snapshot.mcpServers.map((server) => (
          <McpRow key={`${server.scope}-${server.name}`} server={server} />
        ))}
        {snapshot.mcpServers.length === 0 ? (
          <Empty icon="plug" title="没有配置 MCP 服务" text="在上方粘贴 JSON 配置，或直接编辑 mcp.json。" />
        ) : null}
      </div>
      {snapshot.mcpErrors.length > 0 ? (
        <div className="settings-warnings">
          {snapshot.mcpErrors.map((item, index) => (
            <div key={index}>{item}</div>
          ))}
        </div>
      ) : null}
    </>
  )
}

function ArchivedRow({
  item,
  selected,
  onToggle
}: {
  item: ArchivedSession
  selected: boolean
  onToggle: () => void
}): ReactElement {
  const restoreArchived = useAppStore((state) => state.restoreArchived)
  const deleteArchived = useAppStore((state) => state.deleteArchived)
  const [confirming, setConfirming] = useState(false)
  const title = item.name || item.firstMessage || '空会话'
  const date = new Date(item.archivedAt)
  const archivedAt = `${date.getMonth() + 1}-${String(date.getDate()).padStart(2, '0')} ${String(
    date.getHours()
  ).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return (
    <div className="settings-row archive-row">
      <input
        className="archive-checkbox"
        type="checkbox"
        checked={selected}
        onChange={onToggle}
        aria-label="选择会话"
      />
      <div className="settings-row-main">
        <div className="settings-row-title">{title}</div>
        <div className="settings-row-sub">
          {workspaceName(item.cwd)} · {archivedAt}
          {item.messageCount ? ` · ${item.messageCount} 条消息` : ''}
        </div>
      </div>
      <div className="settings-actions">
        {confirming ? (
          <>
            <button className="settings-ghost" type="button" onClick={() => setConfirming(false)}>
              取消
            </button>
            <button
              className="settings-button is-danger"
              type="button"
              onClick={() => {
                deleteArchived(item.file)
                setConfirming(false)
              }}
            >
              确认删除
            </button>
          </>
        ) : (
          <>
            <button className="settings-ghost" type="button" onClick={() => restoreArchived(item.file)}>
              恢复
            </button>
            <button
              className="settings-ghost archive-delete"
              type="button"
              onClick={() => setConfirming(true)}
            >
              永久删除
            </button>
          </>
        )}
      </div>
    </div>
  )
}

function ArchiveTab(): ReactElement {
  const archived = useAppStore((state) => state.archived)
  const loading = useAppStore((state) => state.archivedLoading)
  const requestArchived = useAppStore((state) => state.requestArchived)
  const deleteArchivedBatch = useAppStore((state) => state.deleteArchivedBatch)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    requestArchived()
  }, [requestArchived])

  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev
      const valid = new Set(archived.map((item) => item.file))
      const next = new Set([...prev].filter((file) => valid.has(file)))
      return next.size === prev.size ? prev : next
    })
  }, [archived])

  const allSelected = archived.length > 0 && selected.size === archived.length

  const toggleAll = (): void => {
    setSelected(allSelected ? new Set() : new Set(archived.map((item) => item.file)))
  }

  const toggle = (file: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(file)) next.delete(file)
      else next.add(file)
      return next
    })
  }

  return (
    <>
      <SectionHead
        title="归档会话"
        hint="归档的会话不会出现在侧栏，可随时恢复或永久删除"
        action={
          <button className="settings-ghost" type="button" onClick={requestArchived}>
            刷新
          </button>
        }
      />
      {archived.length > 0 ? (
        <div className="archive-toolbar">
          <label className="archive-select-all">
            <input
              className="archive-checkbox"
              type="checkbox"
              checked={allSelected}
              onChange={toggleAll}
            />
            <span>全选</span>
          </label>
          <span className="settings-toolbar-count">
            {selected.size} / {archived.length}
          </span>
          <button
            className="settings-button is-danger archive-batch"
            type="button"
            disabled={selected.size === 0}
            onClick={() => setConfirming(true)}
          >
            批量删除
          </button>
        </div>
      ) : null}
      <div className="settings-list">
        {archived.map((item) => (
          <ArchivedRow
            key={item.file}
            item={item}
            selected={selected.has(item.file)}
            onToggle={() => toggle(item.file)}
          />
        ))}
        {archived.length === 0 ? (
          <div className="settings-muted">{loading ? '正在读取归档…' : '没有归档会话'}</div>
        ) : null}
      </div>

      {confirming ? (
        <div
          className="modal-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setConfirming(false)
          }}
        >
          <div className="modal confirm-modal" role="dialog" aria-label="永久删除选中的会话">
            <div className="confirm-head">永久删除选中的会话？</div>
            <p className="confirm-body">{`已选中 ${selected.size} 个会话，删除后无法恢复。`}</p>
            <div className="modal-foot">
              <button className="settings-ghost" type="button" onClick={() => setConfirming(false)}>
                取消
              </button>
              <button
                className="settings-button is-danger"
                type="button"
                onClick={() => {
                  deleteArchivedBatch([...selected])
                  setSelected(new Set())
                  setConfirming(false)
                }}
              >
                永久删除
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}

const SHORTCUTS: Array<{ keys: string[]; label: string; hint?: string }> = [
  { keys: shortcutKeys('K'), label: '打开或关闭命令面板' },
  { keys: shortcutKeys('N'), label: '新建会话' },
  { keys: shortcutKeys('B'), label: '收起或展开会话栏' },
  { keys: shortcutKeys('J'), label: '打开或关闭文件面板' },
  { keys: shortcutKeys('B', { shift: true }), label: '打开内置浏览器' },
  { keys: shortcutKeys('L', { shift: true }), label: '聚焦输入框' },
  {
    keys: shortcutKeys('M', { shift: true }),
    label: '切换下一个模型',
    hint: IS_APPLE_PLATFORM ? '加按 Option 反向循环' : '加按 Alt 反向循环'
  },
  { keys: shortcutKeys('1', { shift: true }), label: '切换到对话' },
  { keys: shortcutKeys('2', { shift: true }), label: '切换到轨迹' },
  { keys: shortcutKeys('3', { shift: true }), label: '切换到子代理' },
  { keys: shortcutKeys('4', { shift: true }), label: '切换到文件变更' },
  { keys: shortcutKeys('5', { shift: true }), label: '切换到任务' },
  { keys: shortcutKeys('6', { shift: true }), label: '切换到定时任务' }
]

function ShortcutsTab(): ReactElement {
  const shortcuts =
    window.pi.runtime === 'web'
      ? SHORTCUTS.filter((item) => item.label !== '打开内置浏览器')
      : SHORTCUTS
  return (
    <>
      <SectionHead title="快捷键" hint="全局快捷键与命令面板说明" />
      <div className="settings-list">
        {shortcuts.map((item) => (
          <div className="settings-row" key={item.label}>
            <div className="settings-row-main">
              <div className="settings-row-title">{item.label}</div>
              {item.hint ? <div className="settings-row-sub">{item.hint}</div> : null}
            </div>
            <div className="shortcut-keys">
              {item.keys.map((key) => (
                <kbd key={key}>{key}</kbd>
              ))}
            </div>
          </div>
        ))}
        <div className="settings-row">
          <div className="settings-row-main">
            <div className="settings-row-title">命令面板内操作</div>
            <div className="settings-row-sub">打开命令面板后可使用方向键与回车</div>
          </div>
          <div className="shortcut-keys">
            <kbd>↑</kbd>
            <kbd>↓</kbd>
            <kbd>↵</kbd>
            <kbd>Esc</kbd>
          </div>
        </div>
      </div>
    </>
  )
}

function AboutTab(_props: { snapshot: SettingsSnapshot }): ReactElement {
  const [info, setInfo] = useState<{
    version: string
    electron: string
    node: string
    pi: string | null
  } | null>(null)
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [busy, setBusy] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)
  const [diagnostics, setDiagnostics] = useState<{ path: string | null; error?: string } | null>(null)

  useEffect(() => {
    void window.pi.appInfo().then(setInfo)
    void window.pi.getUpdateState().then(setUpdate)
    // 主进程推状态：检查中 / 有新版 / 下载进度 / 已下载 / 出错
    return window.pi.onUpdateState(setUpdate)
  }, [])

  const check = async (): Promise<void> => {
    setBusy(true)
    try {
      setUpdate(await window.pi.checkForUpdates())
    } finally {
      setBusy(false)
    }
  }

  const download = async (): Promise<void> => {
    setBusy(true)
    try {
      await window.pi.downloadUpdate()
    } finally {
      setBusy(false)
    }
  }

  const exportDiagnostics = async (): Promise<void> => {
    setBusy(true)
    setDiagnostics(null)
    try {
      const result = await window.pi.exportDiagnostics()
      setDiagnostics(result)
      if (result.path) await window.pi.showInFolder(result.path)
    } finally {
      setBusy(false)
    }
  }

  const status = update?.status ?? 'idle'
  const percent = update?.percent ?? 0

  return (
    <div className="about-page">
      <div className="about-hero about-hero-solo">
        <div className="about-mark">
          <PiLogo size={26} />
        </div>
        <div className="about-meta">
          <div className="about-name">Pi Desktop</div>
          <div className="about-version">v{info?.version ?? '…'}</div>
          <div className="about-pi">
            <span>内置 pi</span>
            <span className="about-pi-version">v{info?.pi ?? '…'}</span>
          </div>
        </div>
      </div>

      <div className="about-update">
        <div className="about-update-head">
          <span>版本更新</span>
          {status === 'available' && update?.version ? (
            <span className="about-update-badge">v{update.version}</span>
          ) : null}
        </div>

        {status === 'checking' ? <div className="about-update-text">正在检查…</div> : null}
        {status === 'latest' ? <div className="about-update-text">已经是最新版本</div> : null}
        {status === 'available' ? (
          <div className="about-update-text">
            <span>发现新版本</span>
            {update?.version ? <span className="mono"> v{update.version}</span> : null}
          </div>
        ) : null}
        {status === 'downloading' ? (
          <div className="about-update-text">
            正在下载 {percent}%
            <div className="about-update-bar">
              <div className="about-update-bar-fill" style={{ width: `${Math.max(2, percent)}%` }} />
            </div>
          </div>
        ) : null}
        {status === 'downloaded' ? (
          <div className="about-update-text">
            {update?.manual ? '安装包已打开，拖到「应用程序」完成更新' : '已下载完成，重启后生效'}
          </div>
        ) : null}
        {status === 'error' ? (
          <div className="about-update-text is-error">{update?.error ?? '检查更新失败'}</div>
        ) : null}
        {status === 'idle' ? <div className="about-update-text">检查是否有新版本</div> : null}

        <div className="about-update-actions">
          {update?.notes && (status === 'available' || status === 'downloaded') ? (
            <button className="btn-ghost" type="button" onClick={() => setNotesOpen(true)}>
              查看更新内容
            </button>
          ) : null}
          {status === 'available' ? (
            <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void download()}>
              {update?.manual ? '下载安装包' : '下载更新'}
            </button>
          ) : status === 'downloaded' ? (
            <button className="btn btn-primary" type="button" onClick={() => window.pi.installUpdate()}>
              {update?.manual ? '打开安装包' : '重启并安装'}
            </button>
          ) : (
            <button
              className="btn-ghost"
              type="button"
              disabled={busy || status === 'checking' || status === 'downloading'}
              onClick={() => void check()}
            >
              检查更新
            </button>
          )}
        </div>
        <div className="about-diagnostics">
          <div className="about-diagnostics-copy">
            <span>诊断信息</span>
            <span className="about-diagnostics-hint">导出版本、运行环境和最近日志，便于排查问题</span>
          </div>
          <button className="btn-ghost" type="button" disabled={busy} onClick={() => void exportDiagnostics()}>
            导出诊断
          </button>
        </div>
        {diagnostics?.error ? <div className="about-update-text is-error">{diagnostics.error}</div> : null}
        {diagnostics?.path ? <div className="about-diagnostics-path" title={diagnostics.path}>{diagnostics.path}</div> : null}
      </div>
      {notesOpen && update ? (
        <UpdateNotesDialog
          update={update}
          busy={busy}
          onClose={() => setNotesOpen(false)}
          onPrimary={() => {
            if (update.status === 'available') void download()
            else if (update.status === 'downloaded') window.pi.installUpdate()
          }}
        />
      ) : null}
    </div>
  )
}

export function SettingsPanel(): ReactElement | null {
  const settingsOpen = useAppStore((state) => state.settingsOpen)
  const settings = useAppStore((state) => state.settings)
  const loading = useAppStore((state) => state.settingsLoading)
  const closeSettings = useAppStore((state) => state.closeSettings)
  const refreshSettings = useAppStore((state) => state.refreshSettings)
  const active = useAppStore((state) => state.active)
  const settingsTab = useAppStore((state) => state.settingsTab)
  // 旧版本可能把已移除的页签（如 subagents）存进设置状态，回退到通用页
  const tab =
    TABS.some((item) => item.id === settingsTab) || PLUGIN_TABS.includes(settingsTab as Tab)
      ? (settingsTab as Tab)
      : 'general'
  const openSettings = useAppStore((state) => state.openSettings)

  useEffect(() => {
    if (!settingsOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeSettings()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settingsOpen, closeSettings])

  if (!settingsOpen) return null

  /** 插件是独立页面：不显示设置导航和其它设置项 */
  const pluginsOnly = tab === 'plugin-manage' || tab === 'plugin-market'
  const pluginsTitle = '插件'

  return (
    <div
      className={`settings-overlay ${pluginsOnly ? 'is-plugin-modal' : ''} ${active ? '' : 'is-no-rail'}`}
      onMouseDown={
        pluginsOnly
          ? (event) => {
              if (event.target === event.currentTarget) closeSettings()
            }
          : undefined
      }
    >
      <div className="settings-panel" role="dialog" aria-label={pluginsOnly ? pluginsTitle : '设置'}>
        <header className="settings-head">
          <div className="settings-head-title">
            <Icon name={pluginsOnly ? 'box' : 'gear'} size={15} />
            <span>{pluginsOnly ? pluginsTitle : '设置'}</span>
          </div>
          <div className="settings-head-actions">
            {pluginsOnly ? (
              <div className="settings-head-switch">
                <button
                  className={tab === 'plugin-manage' ? 'is-active' : ''}
                  type="button"
                  onClick={() => openSettings('plugin-manage')}
                >
                  已安装
                </button>
                <button
                  className={tab === 'plugin-market' ? 'is-active' : ''}
                  type="button"
                  onClick={() => openSettings('plugin-market')}
                >
                  市场
                </button>
              </div>
            ) : null}
            <button className="icon-button" type="button" title="重新扫描" onClick={refreshSettings}>
              <Icon name="refresh" size={15} />
            </button>
            <button className="icon-button" type="button" title="关闭 (Esc)" onClick={closeSettings}>
              <Icon name="x" size={15} />
            </button>
          </div>
        </header>

        <div className={`settings-body ${pluginsOnly ? 'is-single' : ''}`}>
          {pluginsOnly ? null : (
          <nav className="settings-nav">
            {TABS.filter((item) => item.id !== 'remote' || window.pi.runtime === 'desktop').map((item) => (
              <button
                key={item.id}
                className={`settings-nav-item ${tab === item.id ? 'is-active' : ''}`}
                type="button"
                onClick={() => openSettings(item.id)}
              >
                <Icon name={item.icon} size={15} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
          )}

          <section className="settings-content">
            <div className="settings-content-inner">
              {tab === 'usage' ? <UsagePanel embedded /> : tab === 'memory' ? <MemoryPanel embedded /> : null}
              {tab !== 'usage' && tab !== 'memory' && loading && !settings ? <div className="settings-loading">正在读取配置…</div> : null}
              {tab !== 'usage' && tab !== 'memory' && !settings && !loading ? <div className="settings-loading">没有可用的配置信息</div> : null}
              {settings ? (
                <>
                  {tab === 'general' ? <GeneralTab /> : null}
                  {tab === 'appearance' ? <AppearanceSettings /> : null}
                  {tab === 'remote' && window.pi.runtime === 'desktop' ? (
                    <RemoteAccessSettings />
                  ) : null}
                  {tab === 'shortcuts' ? <ShortcutsTab /> : null}
                  {tab === 'models' ? <ModelsTab snapshot={settings} /> : null}
                  {tab === 'skills' ? <SkillsTab snapshot={settings} /> : null}
                  {tab === 'subagents' ? <SubagentsTab snapshot={settings} /> : null}
                  {tab === 'computer-use' ? <ComputerUseTab snapshot={settings} /> : null}
                  {tab === 'plugin-manage' ? <PluginManageTab snapshot={settings} /> : null}
                  {tab === 'plugin-market' ? <PluginMarketTab /> : null}
                  {tab === 'mcp' ? <McpTab snapshot={settings} /> : null}
                  {tab === 'context' ? <ContextTab /> : null}
                  {tab === 'archive' ? <ArchiveTab /> : null}
                  {tab === 'about' ? <AboutTab snapshot={settings} /> : null}
                </>
              ) : null}
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
