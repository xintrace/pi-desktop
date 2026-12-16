import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactElement
} from 'react'
import type {
  ComposerRef,
  ModelInfo,
  PermissionMode,
  SettingsSnapshot,
  SkillInfo,
  ThinkingLevel
} from '../../../shared/protocol'
import { currentWorkspaceSlice, isMobileWeb, useAppStore, type QueuedPrompt } from '../store/app-store'
import {
  clipboardHasImage,
  imageFilesFromClipboard,
  MAX_FILES_PER_ADD,
  readLocalFile
} from '../lib/refs'
import { Icon } from './Icon'
import { ProviderIcon } from './ProviderIcon'
import { SessionTargetBar } from './SessionTargetBar'
import { UsageRing } from './UsageRing'

const THINKING_LABELS: Record<string, string> = {
  off: '关闭思考',
  minimal: '极简',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高'
}

function fullModelName(model: ModelInfo | null): string {
  if (!model) return '选择模型'
  return model.name || model.id
}

const THINKING_STEPS: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'max']

/** 当前模型支持的推理强度档位；不支持推理时只留「关闭」 */
function thinkingSteps(model: ModelInfo | null): ThinkingLevel[] {
  if (!model) return THINKING_STEPS
  if (!model.reasoning) return ['off']
  const supported = model.thinkingLevels
  if (!supported || supported.length === 0) return THINKING_STEPS
  const allowed = new Set(supported)
  const filtered = THINKING_STEPS.filter((step) => allowed.has(step))
  return filtered.length > 0 ? filtered : THINKING_STEPS
}

const PERMISSION_LABELS: Record<PermissionMode, string> = {
  ask: '请求审批',
  auto: '帮我审批',
  full: '完全权限'
}

const PERMISSION_HINTS: Record<PermissionMode, string> = {
  ask: '命令与写文件都先问你，逐次确认',
  auto: 'AI 先审一遍，低风险直接放行，拿不准再问你',
  full: '不再询问也不再拦截命令；文件工具仍限在工作区'
}

const PERMISSION_ORDER: PermissionMode[] = ['ask', 'auto', 'full']

/**
 * 三档用同一套「防护强度」隐喻：盾牌 → 检查过的盾牌 → 打开的锁。
 * 比问号/对勾/警告更成体系，扫一眼就知道自己在往哪个方向调。
 */
const PERMISSION_ICONS: Record<PermissionMode, string> = {
  ask: 'shield',
  auto: 'shield-check',
  full: 'lock-open'
}

/** 只有完全权限需要额外提醒：它同时关掉了审批和命令拦截 */
const PERMISSION_TAGS: Partial<Record<PermissionMode, string>> = {
  full: '高风险'
}

function useOutsideClose(onClose: () => void) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const handler = (event: MouseEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose()
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [onClose])
  return ref
}

function ModelMenu(): ReactElement {
  const models = useAppStore((state) => (state.active ? currentWorkspaceSlice(state)?.models ?? [] : []))
  const currentModel = useAppStore((state) =>
    state.active ? currentWorkspaceSlice(state)?.currentModel ?? null : null
  )
  const thinking = useAppStore((state) => (state.active ? currentWorkspaceSlice(state)?.thinking ?? 'high' : 'high'))
  const setModel = useAppStore((state) => state.setModel)
  const setThinking = useAppStore((state) => state.setThinking)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const ref = useOutsideClose(() => setOpen(false))
  const mobileWeb = isMobileWeb()
  const showSearch = !mobileWeb
  const modelName = fullModelName(currentModel)
  const thinkingLabel = THINKING_LABELS[thinking] ?? thinking
  const steps = thinkingSteps(currentModel)

  const grouped = useMemo(() => {
    const filtered = models.filter((model) => {
      if (!showSearch) return true
      const haystack = `${model.provider} ${model.name} ${model.id}`.toLowerCase()
      return haystack.includes(query.toLowerCase())
    })
    const byProvider = new Map<string, ModelInfo[]>()
    for (const model of filtered) {
      byProvider.set(model.provider, [...(byProvider.get(model.provider) ?? []), model])
    }
    return [...byProvider.entries()]
  }, [models, query, showSearch])

  return (
    <div className="chip-wrap model-wrap" ref={ref}>
      {/* 模型与推理强度合成一个芯片：两者在同一个弹层里选，分开摆只是噪音 */}
      <button
        className={`chip model-chip ${open ? 'is-open' : ''}`}
        type="button"
        title={`模型：${modelName} · 推理强度：${thinkingLabel}`}
        aria-label={`模型：${modelName}，推理强度：${thinkingLabel}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {currentModel ? (
          <ProviderIcon
            provider={currentModel.provider}
            modelId={currentModel.id}
            modelName={currentModel.name}
            size={15}
          />
        ) : (
          <Icon name="cpu" size={13} />
        )}
        {!mobileWeb ? <span className="model-chip-name">{modelName}</span> : null}
        <span className="model-chip-sep" aria-hidden="true" />
        <span className="model-chip-thinking">{thinkingLabel}</span>
      </button>
      {open ? (
        <div className="popover model-popover">
          {showSearch ? (
            <input
              className="popover-search"
              placeholder="搜索模型"
              value={query}
              autoFocus
              onChange={(event: ChangeEvent<HTMLInputElement>) => setQuery(event.target.value)}
            />
          ) : null}
          <div className="popover-list">
            {grouped.map(([provider, items]) => (
              <div key={provider}>
                <div className="popover-group">{provider}</div>
                {items.map((model) => (
                  <button
                    key={`${model.provider}/${model.id}`}
                    type="button"
                    className={`popover-item ${currentModel?.id === model.id ? 'is-active' : ''}`}
                    onClick={() => {
                      setModel(model)
                      setOpen(false)
                    }}
                  >
                    <span className="popover-item-main">
                      <ProviderIcon
                        provider={model.provider}
                        modelId={model.id}
                        modelName={model.name}
                        size={14}
                      />
                      <span className="popover-item-name">{model.name || model.id}</span>
                    </span>
                    <span className="popover-item-meta">
                      {model.contextWindow ? `${Math.round(model.contextWindow / 1000)}k` : ''}
                    </span>
                  </button>
                ))}
              </div>
            ))}
            {grouped.length === 0 ? <div className="popover-empty">没有匹配的模型</div> : null}
          </div>
          <div className="model-popover-thinking">
            <div className="popover-group">推理强度</div>
            <div className="run-segment">
              {steps.map((step) => (
                <button
                  key={step}
                  className={step === thinking ? 'is-active' : ''}
                  type="button"
                  onClick={() => {
                    setThinking(step)
                    setOpen(false)
                  }}
                >
                  {THINKING_LABELS[step] ?? step}
                </button>
              ))}
            </div>
            {currentModel && !currentModel.reasoning ? (
              <div className="popover-note">当前模型不支持推理等级</div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function PermissionMenu(): ReactElement {
  const permission = useAppStore((state) =>
    state.active ? currentWorkspaceSlice(state)?.permission ?? 'ask' : 'ask'
  )
  const setPermission = useAppStore((state) => state.setPermission)
  const [open, setOpen] = useState(false)
  const [pendingFull, setPendingFull] = useState(false)
  const ref = useOutsideClose(() => setOpen(false))

  const pick = (mode: PermissionMode): void => {
    setOpen(false)
    if (mode === 'full' && permission !== 'full') {
      setPendingFull(true)
      return
    }
    setPermission(mode)
  }

  return (
    <>
      <div className="chip-wrap" ref={ref}>
        <button
          className={`chip permission-chip is-${permission} ${open ? 'is-open' : ''}`}
          type="button"
          title={`权限：${PERMISSION_LABELS[permission]}`}
          onClick={() => setOpen(!open)}
        >
          <Icon name={PERMISSION_ICONS[permission]} size={12} />
          <span>{PERMISSION_LABELS[permission]}</span>
          <Icon name="chevron-down" size={11} />
        </button>
        {open ? (
          <div className="popover permission-popover" role="dialog" aria-label="工具权限">
            <div className="permission-head">
              <span className="permission-head-icon">
                <Icon name="sliders" size={14} />
              </span>
              <span className="permission-head-main">
                <span className="permission-head-title">工具权限</span>
                <span className="permission-head-hint">只对当前会话生效</span>
              </span>
            </div>
            <div className="permission-list" role="radiogroup" aria-label="选择工具权限">
              {PERMISSION_ORDER.map((mode) => {
                const active = mode === permission
                const tag = PERMISSION_TAGS[mode]
                return (
                  <button
                    key={mode}
                    className={`permission-item is-${mode} ${active ? 'is-active' : ''}`}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => pick(mode)}
                  >
                    <span className="permission-item-icon">
                      <Icon name={PERMISSION_ICONS[mode]} size={14} />
                    </span>
                    <span className="permission-item-main">
                      <span className="permission-item-title">
                        <span className="permission-item-name">{PERMISSION_LABELS[mode]}</span>
                        {tag ? <span className="permission-item-tag">{tag}</span> : null}
                      </span>
                      <span className="permission-item-hint">{PERMISSION_HINTS[mode]}</span>
                    </span>
                    <span className={`permission-item-check ${active ? 'is-on' : ''}`} aria-hidden="true">
                      {active ? <Icon name="check" size={11} /> : null}
                    </span>
                  </button>
                )
              })}
            </div>
            <div className="permission-foot">选择按会话保存，新会话从「请求审批」开始</div>
          </div>
        ) : null}
      </div>

      {pendingFull ? (
        <div
          className="modal-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPendingFull(false)
          }}
        >
          <div className="modal confirm-modal permission-confirm" role="dialog" aria-label="开启完全权限">
            <div className="confirm-head">
              <Icon name="alert" size={15} /> 开启完全权限？
            </div>
            <div className="confirm-body permission-risk">
              <p>
                开启后，Shell 命令既不再询问你，也不再被硬拦截（rm -rf /、sudo 之类同样放行）；文件工具仍限制在当前工作区，且不能写入受保护的配置目录。
              </p>
              <ul>
                <li>通过终端命令读取、修改或删除本机任意位置的文件</li>
                <li>执行终端命令、安装软件、更改系统设置</li>
                <li>联网访问网站，并通过已连接的应用和插件发送数据</li>
              </ul>
              <p className="permission-risk-warn">
                一旦开启，误删文件、敏感信息外泄或被提示注入利用的风险都由你承担。请确认你信任当前任务和所用插件。
              </p>
            </div>
            <div className="modal-foot">
              <button className="settings-ghost" type="button" onClick={() => setPendingFull(false)}>
                取消
              </button>
              <button
                className="settings-button is-danger"
                type="button"
                onClick={() => {
                  setPermission('full')
                  setPendingFull(false)
                }}
              >
                确认开启
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}

interface Suggestion {
  kind: 'file' | 'slash'
  /** @ 弹层当前停在分组选择，还是已经进入文件/子代理列表 */
  atGroup?: 'root' | 'files' | 'subagents'
  start: number
  end: number
  index: number
  dir?: string
  query?: string
}

const EMPTY_SKILLS: SkillInfo[] = []
const EMPTY_REFS: ComposerRef[] = []
const EMPTY_QUEUE: QueuedPrompt[] = []
const EMPTY_SUBAGENTS: SettingsSnapshot['subagents']['profiles'] = []

/** 引用卡片：显示图标、名称与来源，可单独移除 */
function RefChip({ refItem, onRemove }: { refItem: ComposerRef; onRemove: () => void }): ReactElement {
  const [preview, setPreview] = useState(false)
  const icon =
    refItem.kind === 'image'
      ? 'file'
      : refItem.kind === 'quote'
        ? 'quote'
        : refItem.kind === 'subagent'
          ? 'users'
          : 'file'
  const title =
    refItem.kind === 'quote'
      ? refItem.quote
      : refItem.kind === 'subagent'
        ? `子代理 ${refItem.subagent ?? refItem.label}`
        : refItem.path || refItem.relPath || refItem.label
  return (
    <div
      className={`ref-chip ref-${refItem.kind} ${refItem.error ? 'is-error' : ''}`}
      title={title}
      onMouseEnter={() => {
        if (refItem.kind === 'image' && refItem.dataUrl) setPreview(true)
      }}
      onMouseLeave={() => setPreview(false)}
    >
      {refItem.kind === 'image' && refItem.dataUrl ? (
        <img className="ref-thumb" src={refItem.dataUrl} alt={refItem.label} />
      ) : (
        <Icon name={icon} size={12} />
      )}
      <span className="ref-label">{refItem.label}</span>
      {refItem.error ? <span className="ref-error">{refItem.error}</span> : null}
      <button className="ref-remove" type="button" title="移除引用" onClick={onRemove}>
        <Icon name="x" size={10} />
      </button>
      {preview && refItem.dataUrl ? (
        <div className="ref-preview">
          <img src={refItem.dataUrl} alt={refItem.label} />
        </div>
      ) : null}
    </div>
  )
}

const BUILTIN_COMMANDS = [
  { id: 'new', label: '/new', desc: '新建会话' },
  { id: 'compact', label: '/compact', desc: '压缩当前上下文' },
  { id: 'tools', label: '/tools', desc: '打开工具管理' },
  { id: 'settings', label: '/settings', desc: '打开设置' }
]

export function Composer(): ReactElement {
  const sendPrompt = useAppStore((state) => state.sendPrompt)
  const abort = useAppStore((state) => state.abort)
  const files = useAppStore((state) => state.files)
  const dirEntries = useAppStore((state) => state.dirEntries)
  const listFiles = useAppStore((state) => state.listFiles)
  const listDir = useAppStore((state) => state.listDir)
  const requestSettings = useAppStore((state) => state.requestSettings)
  const settings = useAppStore((state) => state.settings)
  const skills = settings?.skills ?? EMPTY_SKILLS
  const newSession = useAppStore((state) => state.newSession)
  const openTools = useAppStore((state) => state.openTools)
  const openSettings = useAppStore((state) => state.openSettings)
  const compactSession = useAppStore((state) => state.compactSession)
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null)
  const [dragging, setDragging] = useState(false)
  const streaming = useAppStore((state) => (state.active ? currentWorkspaceSlice(state)?.streaming ?? false : false))
  const plan = useAppStore((state) => (state.active ? currentWorkspaceSlice(state)?.plan ?? null : null))
  const setMainView = useAppStore((state) => state.setMainView)
  const sessionId = useAppStore((state) => (state.active ? currentWorkspaceSlice(state)?.session?.id ?? null : null))
  const text = useAppStore((state) => state.composerDraft)
  const setText = useAppStore((state) => state.setComposerDraft)
  const refs = useAppStore((state) => state.composerRefs ?? EMPTY_REFS)
  const removeRef = useAppStore((state) => state.removeRef)
  const addRefFiles = useAppStore((state) => state.addRefFiles)
  const pickRefFiles = useAppStore((state) => state.pickRefFiles)
  const referenceFiles = useAppStore((state) => state.referenceFiles)
  const referenceSubagent = useAppStore((state) => state.referenceSubagent)
  const focusToken = useAppStore((state) => state.composerFocusToken)
  const editing = useAppStore((state) => state.editingMessage)
  const cancelEdit = useAppStore((state) => state.cancelEdit)
  const queued = useAppStore((state) =>
    state.active ? currentWorkspaceSlice(state)?.queuedPrompts ?? EMPTY_QUEUE : EMPTY_QUEUE
  )
  const removeQueuedPrompt = useAppStore((state) => state.removeQueuedPrompt)
  const editQueuedPrompt = useAppStore((state) => state.editQueuedPrompt)
  const sendQueuedPromptNow = useAppStore((state) => state.sendQueuedPromptNow)
  const uiFontSize = useAppStore((state) => state.uiFontSize)
  const ref = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 264)}px`
  }, [text, uiFontSize])

  useEffect(() => {
    ref.current?.focus()
  }, [sessionId])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    const end = el.value.length
    el.setSelectionRange(end, end)
  }, [focusToken])

  useEffect(() => {
    if (!suggestion) return
    const onDown = (event: MouseEvent): void => {
      const target = event.target as HTMLElement
      if (target.closest('.suggest-popover') || target.closest('.composer textarea')) return
      setSuggestion(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [suggestion])

  const submit = (): void => {
    if (!text.trim() && refs.length === 0) return
    sendPrompt(text)
    setText('')
    setSuggestion(null)
  }

  /**
   * 拖入本机文件：有磁盘路径的交给主进程读（能拿到真实路径与大小），
   * 拿不到路径的（浏览器、从网页里拖出的图）就地按 File 内容读，别让拖入变成没反应。
   */
  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    const dropped = Array.from(event.dataTransfer?.files ?? []).slice(0, MAX_FILES_PER_ADD)
    if (dropped.length === 0) return
    event.preventDefault()
    const paths: string[] = []
    const local: File[] = []
    for (const file of dropped) {
      const path = window.pi.pathForFile(file)
      if (path) paths.push(path)
      else local.push(file)
    }
    void (async () => {
      const [fromPaths, fromFiles] = await Promise.all([
        paths.length > 0 ? window.pi.readRefFiles(paths) : Promise.resolve([]),
        Promise.all(local.map(readLocalFile))
      ])
      addRefFiles([...fromPaths, ...fromFiles])
    })()
  }

  /**
   * 粘贴截图：剪贴板里可能有不止一张图。
   * 优先用 paste 事件自带的文件（不需要额外权限，也能拿到全部图片），
   * 事件里只有类型没有内容时再回落到剪贴板接口。
   */
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!clipboardHasImage(event.clipboardData)) return
    event.preventDefault()
    const pasted = imageFilesFromClipboard(event.clipboardData).slice(0, MAX_FILES_PER_ADD)
    void (async () => {
      if (pasted.length > 0) {
        const files = await Promise.all(pasted.map(readLocalFile))
        addRefFiles(files)
        return
      }
      const files = await window.pi.readClipboardImages()
      addRefFiles(files.slice(0, MAX_FILES_PER_ADD))
    })()
  }

  const slashQuery = suggestion?.kind === 'slash' ? text.slice(suggestion.start + 1, suggestion.end) : ''
  const slashItems = [
    ...BUILTIN_COMMANDS.filter((command) => !isMobileWeb() || command.id !== 'settings').map((command) => ({
      key: `builtin-${command.id}`,
      kind: 'builtin' as const,
      id: command.id,
      label: command.label,
      desc: command.desc
    })),
    ...skills.map((skill) => ({
      key: `skill-${skill.name}`,
      kind: 'skill' as const,
      id: skill.name,
      label: `/skill:${skill.name}`,
      desc: skill.description || '技能'
    })),
    ...(settings?.customCommands ?? [])
      .filter((command) => !BUILTIN_COMMANDS.some((builtin) => builtin.id === command.name))
      .map((command) => ({
        key: `${command.kind}-${command.name}`,
        kind: 'custom' as const,
        id: command.name,
        label: `/${command.name}`,
        desc: command.description || (command.kind === 'extension' ? '扩展命令' : '提示模板')
    }))
  ].filter((item) => {
    if (!slashQuery) return true
    return `${item.label} ${item.desc}`.toLowerCase().includes(slashQuery.toLowerCase())
  })

  const browseEntries = suggestion?.query
    ? files.map((file) => ({ key: file.path, type: 'file' as const, name: file.name, path: file.path }))
    : dirEntries.map((entry) => ({
        key: entry.path,
        type: entry.type,
        name: entry.name,
        path: entry.path
      }))

  const subagentProfiles = settings?.subagents.profiles ?? EMPTY_SUBAGENTS
  const atGroup = suggestion?.atGroup ?? 'root'
  const atQuery = suggestion?.query ?? ''

  const suggestionItems =
    suggestion?.kind === 'file'
      ? atGroup === 'root'
        ? [
            {
              key: 'at-group-files',
              kind: 'at-group' as const,
              label: '文件',
              desc: '引用项目里的文件或目录',
              keywords: 'file files 文件 目录'
            },
            {
              key: 'at-group-subagents',
              kind: 'at-group' as const,
              label: '子代理',
              desc: '让指定的子代理接手这段任务',
              keywords: 'subagent agent 子代理'
            }
          ].filter(
            (item) =>
              !atQuery ||
              `${item.label} ${item.desc} ${item.keywords}`.toLowerCase().includes(atQuery.toLowerCase())
          )
        : atGroup === 'subagents'
          ? subagentProfiles
              .filter(
                (profile) =>
                  !atQuery ||
                  `${profile.name} ${profile.description}`
                    .toLowerCase()
                    .includes(atQuery.toLowerCase())
              )
              .map((profile) => ({
                key: `subagent-${profile.name}`,
                kind: 'subagent' as const,
                label: profile.name,
                desc: profile.description || profile.name,
                name: profile.name
              }))
          : browseEntries.map((entry) => ({
              key: entry.key,
              kind: 'file' as const,
              label: entry.name,
              desc: entry.path,
              path: entry.path,
              type: entry.type
            }))
      : slashItems

  const applySuggestion = (index: number): void => {
    if (!suggestion) return
    const item = suggestionItems[index]
    if (!item) return
    if (suggestion.kind === 'file') {
      if (atGroup === 'root') {
        const group = item.key === 'at-group-subagents' ? 'subagents' : 'files'
        if (group === 'files') listDir('')
        setSuggestion({ ...suggestion, atGroup: group, dir: '', query: '', index: 0 })
        return
      }
      if (atGroup === 'subagents') {
        const profile = item as { name?: string }
        if (profile.name) referenceSubagent(profile.name, item.label)
        setText(`${text.slice(0, suggestion.start)}${text.slice(suggestion.end)}`.replace(/\s{2,}/g, ' ').trimStart())
        setSuggestion(null)
        return
      }
      const entry = item as unknown as { path?: string; type?: 'dir' | 'file' }
      if (entry.type === 'dir' && entry.path) {
        listDir(entry.path)
        setSuggestion({ ...suggestion, dir: entry.path, query: '', index: 0 })
        return
      }
      // 选中文件后变成引用卡片，而不是把路径当普通文本写进输入框
      if (entry.path) referenceFiles([entry.path])
      setText(`${text.slice(0, suggestion.start)}${text.slice(suggestion.end)}`.replace(/\s{2,}/g, ' ').trimStart())
      setSuggestion(null)
      return
    }
    const command = item as (typeof slashItems)[number]
    if (command.kind === 'builtin') {
      setText('')
      setSuggestion(null)
      if (command.id === 'new') newSession()
      else if (command.id === 'compact') compactSession()
      else if (command.id === 'tools') openTools()
      else if (command.id === 'settings') openSettings()
      return
    }
    const next = `${text.slice(0, suggestion.start)}${command.label} ${text.slice(suggestion.end)}`
    setText(next)
    setSuggestion(null)
  }

  const updateSuggestion = (value: string, caret: number): void => {
    const before = value.slice(0, caret)
    const match = /(^|\s)([@/])([^\s]*)$/.exec(before)
    if (!match) {
      setSuggestion(null)
      return
    }
    const token = `${match[2]}${match[3]}`
    const start = caret - token.length
    if (match[2] === '@') {
      const queryText = match[3]
      // 输入 @ 先给「文件 / 子代理」两个分组；输入关键字后直接进对应列表
      if (queryText) {
        if (subagentProfiles.some((profile) => profile.name.toLowerCase().startsWith(queryText.toLowerCase()))) {
          setSuggestion({
            kind: 'file',
            atGroup: 'subagents',
            start,
            end: caret,
            index: 0,
            dir: '',
            query: queryText
          })
          return
        }
        listFiles(queryText)
        setSuggestion({
          kind: 'file',
          atGroup: 'files',
          start,
          end: caret,
          index: 0,
          dir: '',
          query: queryText
        })
        return
      }
      setSuggestion({ kind: 'file', atGroup: 'root', start, end: caret, index: 0, dir: '', query: '' })
      return
    }
    if (!useAppStore.getState().settings) requestSettings()
    setSuggestion({ kind: 'slash', start, end: caret, index: 0 })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (suggestion && suggestionItems.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setSuggestion({ ...suggestion, index: (suggestion.index + 1) % suggestionItems.length })
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setSuggestion({
          ...suggestion,
          index: (suggestion.index - 1 + suggestionItems.length) % suggestionItems.length
        })
        return
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        applySuggestion(suggestion.index)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setSuggestion(null)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }

  return (
    <div className="composer-dock">
      {suggestion ? (
        <div className="suggest-popover">
          {suggestion.kind === 'file' && atGroup === 'files' ? (
            <div className="suggest-file-head">
              <div className="suggest-crumbs">
                <button
                  type="button"
                  onClick={() => {
                    listDir('')
                    setSuggestion({ ...suggestion, dir: '', query: '', index: 0 })
                  }}
                >
                  项目
                </button>
                {(suggestion.dir ?? '')
                  .split('/')
                  .filter(Boolean)
                  .map((part, partIndex, parts) => {
                    const path = parts.slice(0, partIndex + 1).join('/')
                    return (
                      <span key={path}>
                        <span className="suggest-sep">/</span>
                        <button
                          type="button"
                          onClick={() => {
                            listDir(path)
                            setSuggestion({ ...suggestion, dir: path, query: '', index: 0 })
                          }}
                        >
                          {part}
                        </button>
                      </span>
                    )
                  })}
              </div>
              <input
                className="suggest-search"
                placeholder="搜索项目文件"
                value={suggestion.query ?? ''}
                onChange={(event) => {
                  const query = event.target.value
                  if (query) listFiles(query)
                  else listDir(suggestion.dir ?? '')
                  setSuggestion({ ...suggestion, query, index: 0 })
                }}
              />
            </div>
          ) : suggestion.kind === 'file' && atGroup === 'subagents' ? (
            <div className="suggest-head">子代理</div>
          ) : suggestion.kind === 'file' ? (
            <div className="suggest-head">引用文件或子代理</div>
          ) : (
            <div className="suggest-head">命令与技能</div>
          )}
          <div className="suggest-list">
            {suggestionItems.slice(0, 12).map((item, index) => (
              <button
                key={item.key}
                className={`suggest-item ${index === suggestion.index ? 'is-active' : ''}`}
                type="button"
                onMouseDown={(event) => {
                  event.preventDefault()
                  // 阻止冒泡到 document 的「点外面关闭」，否则分组/子代理点击会被立刻关掉
                  event.stopPropagation()
                  applySuggestion(index)
                }}
              >
                {'type' in item && item.type === 'dir' ? <Icon name="folder" size={13} /> : null}
                {'kind' in item && item.kind === 'at-group' && item.key === 'at-group-files' ? (
                  <Icon name="file" size={13} />
                ) : null}
                {('kind' in item && item.kind === 'at-group' && item.key === 'at-group-subagents') ||
                ('kind' in item && item.kind === 'subagent') ? (
                  <Icon name="users" size={13} />
                ) : null}
                <span className="suggest-label mono">{item.label}</span>
                <span className="suggest-desc">{item.desc}</span>
                {suggestion.kind === 'slash' ? (
                  <span className="tag">{'kind' in item && item.kind === 'skill' ? '技能' : '命令'}</span>
                ) : 'kind' in item && item.kind === 'subagent' ? (
                  <span className="tag">子代理</span>
                ) : null}
              </button>
            ))}
            {suggestionItems.length === 0 ? (
              <div className="suggest-empty">
                {suggestion.kind === 'file' && atGroup === 'subagents'
                  ? '还没有启用的子代理，先去设置里添加'
                  : '没有匹配的结果'}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {queued.length > 0 ? (
        <div className="composer-queue">
          <div className="queue-head">
            <Icon name="clock" size={11} />
            <span>{`待发送 ${queued.length} 条 · ${
              streaming ? '本轮结束后自动发送' : '空闲中，可直接发送'
            }`}</span>
          </div>
          {queued.map((item, index) => (
            <div key={item.id} className="queue-item">
              <span className="queue-index">{index + 1}</span>
              <span className="queue-text" title={item.text}>
                {item.text.trim() || '（仅引用）'}
              </span>
              {item.refs.length > 0 ? (
                <span className="queue-refs">
                  <Icon name="file" size={10} />
                  {item.refs.length}
                </span>
              ) : null}
              <div className="queue-actions">
                <button
                  type="button"
                  title="编辑这条消息"
                  onClick={() => editQueuedPrompt(item.id)}
                >
                  <Icon name="pencil" size={11} />
                </button>
                <button
                  type="button"
                  title="删除这条消息"
                  onClick={() => removeQueuedPrompt(item.id)}
                >
                  <Icon name="trash" size={11} />
                </button>
                <button
                  className="queue-send"
                  type="button"
                  title={streaming ? '立即发送（插入当前这一轮）' : '立即发送'}
                  onClick={() => sendQueuedPromptNow(item.id)}
                >
                  立即发送
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {/* 计划卡在输入框外面：它是「这一轮在干什么」的状态，不属于输入区 */}
      {plan && plan.plan.length > 0 ? (
        <div className="composer-plan">
          <div className="composer-plan-head">
            <button
              className="composer-plan-title"
              type="button"
              title="查看完整计划"
              onClick={() => setMainView('tasks')}
            >
              <Icon name="plan" size={12} />
              <span>计划</span>
              <span className="composer-plan-progress">
                {plan.plan.filter((step) => step.status === 'completed').length}/{plan.plan.length}
              </span>
            </button>
            <button className="composer-plan-more" type="button" onClick={() => setMainView('tasks')}>
              查看全部
            </button>
          </div>
          <ol className="composer-plan-steps">
            {plan.plan.slice(0, 2).map((step, index) => (
              <li key={`${index}-${step.step}`} className={`is-${step.status}`}>
                <span className="composer-plan-dot" />
                <span>{step.step}</span>
              </li>
            ))}
            {plan.plan.length > 2 ? (
              <li className="composer-plan-rest">{`还有 ${plan.plan.length - 2} 步`}</li>
            ) : null}
          </ol>
        </div>
      ) : null}
      <div
        className={`composer ${dragging ? 'is-dragging' : ''}`}
        onDragOver={(event) => {
          if (!event.dataTransfer?.types?.includes('Files')) return
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
          setDragging(false)
        }}
        onDrop={(event) => {
          setDragging(false)
          onDrop(event)
        }}
      >
        <SessionTargetBar />
        {editing ? (
          <div className="composer-edit">
            <Icon name="pencil" size={12} />
            <span>正在编辑消息，发送后将替换原消息</span>
            <button type="button" onClick={cancelEdit}>
              取消
            </button>
          </div>
        ) : null}
        {refs.length > 0 ? (
          <div className="composer-refs">
            {refs.map((refItem) => (
              <RefChip key={refItem.id} refItem={refItem} onRemove={() => removeRef(refItem.id)} />
            ))}
          </div>
        ) : null}
        <div className="composer-editor">
          <textarea
            ref={ref}
            value={text}
            rows={1}
            placeholder={
              streaming
                ? '输入任务；@ 引用文件或子代理，/ 使用命令与技能（Enter 加入队列）'
                : '输入任务；@ 引用文件或子代理，/ 使用命令与技能'
            }
            title="Enter 发送，Shift+Enter 换行"
            onChange={(event) => {
              setText(event.target.value)
              updateSuggestion(event.target.value, event.target.selectionStart ?? event.target.value.length)
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
        </div>
        {dragging ? <div className="composer-drop-hint">松开以引用这个文件</div> : null}
        <div className="composer-bar">
          <div className="composer-tools">
            <button
              className="composer-attach"
              type="button"
              title="引用本机文件或图片"
              onClick={() => void pickRefFiles()}
            >
              <Icon name="plus" size={15} />
            </button>
            <PermissionMenu />
          </div>
          <div className="composer-actions">
            {/* token 与上下文收成模型左边的一个环，聚焦时才展开明细 */}
            <UsageRing />
            <ModelMenu />
            {streaming ? (
              // 运行中只留停止：发消息靠 Enter，Enter 会把内容排进队列
              <button className="send-button is-stop" type="button" title="停止" onClick={abort}>
                <Icon name="stop" size={14} />
              </button>
            ) : (
              <button
                className="send-button"
                type="button"
                title="发送"
                disabled={!text.trim() && refs.length === 0}
                onClick={submit}
              >
                <Icon name="send" size={15} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
