import { create } from 'zustand'
import type { MainView } from '../lib/views'
import type { Locale } from '../lib/i18n'
import {
  applyThemePreset,
  clearThemePreset,
  type ThemePresetId
} from '../lib/theme-presets'
import { rememberThreadUse } from '../lib/thread-switcher-order'
import { nextModel } from '../lib/model-cycle'
import {
  channelHoldsSession,
  createOpenIntents,
  findLiveChannelForSession,
  findSessionChannel,
  pickRecyclableChannels,
  planChannelAdoption,
  planSessionChannel,
  resolveActiveChannel,
  type ChannelPlan
} from '../lib/session-channel'
import { isHtmlPreviewPath, openWebHtmlPreview } from '../lib/web-preview'
import { normalizeLanding, reconcileLanding, resolveLanding } from '../../../shared/session-landing'
import { planRefFiles } from '../lib/refs'
import { SIDE_PANEL_MAIN_VIEWS } from '../../../shared/protocol'
import type {
  ApprovalDecision,
  ApprovalRequest,
  ArchivedSession,
  AuthFlowInfo,
  AuthType,
  ChatMode,
  ComposerRef,
  ContextDetails,
  DirEntry,
  ContextInfo,
  ContextCheckpoint,
  CompactStrategy,
  DesktopSettings,
  DiscoveredModelInfo,
  ExtensionUiRequest,
  HostCommand,
  HostEvent,
  FilePreview,
  ModelInfo,
  NotifyInput,
  PackageUpdateInfo,
  PermissionMode,
  PlanState,
  RefFileData,
  RunningChannel,
  SessionMeta,
  SessionTreeEntryInfo,
  SettingsSnapshot,
  SidePanelMainView,
  SidePanelView,
  ThinkingLevel,
  ToolItem,
  ToolTraceEvent,
  TodoState,
  TraceEvent,
  TurnFile,
  UiItem,
  UsageInfo,
  WorkspaceFile
} from '../../../shared/protocol'

export type ThemeMode = 'light' | 'dark' | 'system'

export type NotificationPreferences = {
  completion: boolean
  approval: boolean
  failure: boolean
}

const MOBILE_THEME_KEY = 'pi-harness-mobile-theme'

export function isMobileWeb(): boolean {
  return window.pi.runtime === 'web' && window.matchMedia('(max-width: 760px)').matches
}

export function isWebRuntime(): boolean {
  return window.pi.runtime === 'web'
}

function readMobileTheme(): ThemeMode | null {
  try {
    const theme = window.localStorage.getItem(MOBILE_THEME_KEY)
    return theme === 'light' || theme === 'dark' || theme === 'system' ? theme : null
  } catch {
    return null
  }
}

function writeMobileTheme(theme: ThemeMode): void {
  try {
    window.localStorage.setItem(MOBILE_THEME_KEY, theme)
  } catch {
    // 浏览器禁用本地存储时，主题仍应在当前页面内生效
  }
}

/** 单个工作区的完整状态。切换工作区时整体保留，后台 agent 继续跑。 */
export const PRESET_MODES: ChatMode[] = [
  {
    id: 'auto',
    name: '自动',
    description: '首屏只挂 4 个核心工具，其余工具按需搜索并激活',
    tools: [],
    auto: true
  },
  { id: 'standard', name: '标准', description: '可调用 4 个内置工具', tools: ['read', 'bash', 'edit', 'write'] },
  { id: 'read-only', name: '只读', description: '可调用 4 个只读内置工具', tools: ['read', 'grep', 'find', 'ls'] },
  { id: 'chat-only', name: '仅聊天', description: '不调用工具', tools: [] },
  { id: 'full', name: '全部', description: '可调用全部工具', tools: [], all: true }
]

export const DEFAULT_MODES = PRESET_MODES

/** 输入框上方「新会话位置」的选择：分支 / 是否新建工作树（项目由默认工作区设置决定） */
export interface SessionTarget {
  /** 选中的已有分支 */
  branch: string
  /** 新建的分支名；有值时优先于 branch */
  newBranch: string
  /** 是否为新分支创建 git 工作树 */
  worktree: boolean
}

/** 右侧边栏可关闭的标签：文件树或单个文件 */
export type SidePanelTabTarget =
  | { kind: 'files' }
  | { kind: 'review' }
  | { kind: 'file'; path: string }
  | { kind: 'terminal'; id: string }
  | { kind: 'browser' }
  | { kind: 'view'; view: SidePanelMainView }

export interface SidePanelTerminalTab {
  id: string
  label: string
  /** 终端进程固定运行的工作区 */
  workspace: string
  /** 所属会话的面板键，用于按会话隔离终端标签 */
  owner: string
}

/** 单个会话的右侧边栏状态：每个会话各自打开自己的文件/终端标签 */
export interface SidePanelState {
  open: boolean
  view: SidePanelView
  /** 已打开的便签卡视图标签 */
  viewTabs: SidePanelMainView[]
  filesTabOpen: boolean
  reviewTabOpen: boolean
  browserTabOpen: boolean
  openFiles: string[]
  activeFile: string | null
  activeTerminalId: string | null
}

/** 会话面板键：workspace + 会话文件（未落盘的新会话用 #new） */
export const panelKeyOf = (workspace: string, id: string | null | undefined): string =>
  `${workspace}\u0000${id ?? '#new'}`

/** 智能重命名的客户端兜底超时：比宿主的 20s 请求超时再宽一点 */
const SMART_RENAME_CLIENT_TIMEOUT_MS = 30_000

const EMPTY_PANEL: SidePanelState = {
  open: false,
  view: 'home',
  viewTabs: [],
  filesTabOpen: false,
  reviewTabOpen: false,
  browserTabOpen: false,
  openFiles: [],
  activeFile: null,
  activeTerminalId: null
}

let panelPersistTimer: number | undefined
function persistPanelStates(panels: Record<string, SidePanelState>): void {
  window.clearTimeout(panelPersistTimer)
  panelPersistTimer = window.setTimeout(() => {
    const panelStates = Object.fromEntries(
      Object.entries(panels)
        .slice(-100)
        .map(([key, panel]) => [
          key,
          {
            open: panel.open,
            view: panel.view,
            viewTabs: panel.viewTabs,
            filesTabOpen: panel.filesTabOpen,
            reviewTabOpen: panel.reviewTabOpen,
            browserTabOpen: panel.browserTabOpen,
            openFiles: panel.openFiles.slice(0, 20),
            activeFile: panel.activeFile
          }
        ])
    )
    void window.pi.updateSettings({ panelStates })
  }, 250)
}

const EMPTY_TARGET: SessionTarget = { branch: '', newBranch: '', worktree: false }

export interface WsSlice {
  booted: boolean
  /** 这条通道属于哪个工作区：切片按通道索引后，键不再等于工作区 */
  workspace: string
  mode: 'pi' | 'mock' | null
  nodeVersion: string | null
  errorText: string | null
  sessions: SessionMeta[]
  session: SessionMeta | null
  messages: UiItem[]
  models: ModelInfo[]
  currentModel: ModelInfo | null
  thinking: ThinkingLevel
  /** 工具权限档位：请求审批 / 帮我审批 / 完全权限 */
  permission: PermissionMode
  plan: PlanState | null
  todos: TodoState | null
  contextCheckpoint: ContextCheckpoint | null
  streaming: boolean
  liveText: string
  liveThinking: string
  approvals: ApprovalRequest[]
  /** 子代理 status.json 有变化时递增；面板据此按需重新拉取列表 */
  subagentRevision: number
  activeTools: string[]
  modeId?: string
  modeName?: string
  turns: number
  steps: number
  tokensPerSec: number
  cacheReadTokens: number
  inputTokens: number
  outputTokens: number
  contextDetails?: ContextDetails
  runStartedAt?: number
  runStartTokens: number
  runStartIndex: number
  lastOutputTokens: number
  context: ContextInfo | null
  usage: UsageInfo | null
  /** 本会话累计消耗的 token（从打开会话起累计） */
  sessionTokens: number
  pendingOpenFile: string | null
  /** 首次加载会话列表（打开项目时） */
  sessionsLoading: boolean
  /** 正在打开某个历史会话 */
  sessionLoading: boolean
  /** 会话列表加载失败原因（可在侧栏重试） */
  sessionsError: string | null
  /** 整段对话的执行轨迹，供「轨迹」标签页展示 */
  trace: TraceEvent[]
  /** 当前轮次序号，轨迹事件按它分组 */
  traceTurn: number
  /** 运行中按 Enter 的消息先排在这里，当前一轮结束后依次发送 */
  queuedPrompts: QueuedPrompt[]
}

/** 排队等待发送的一条消息：文本与引用都保留，发送时再解析技能与附件 */
export interface QueuedPrompt {
  id: string
  text: string
  refs: ComposerRef[]
  at: number
}

/** 发往 host 的 prompt 命令载荷（不含 type） */
interface PromptPayload {
  text: string
  skill?: string
  images?: Array<{ data: string; mimeType: string }>
  attachments?: Array<{ path: string; name: string; content: string }>
  refs?: ComposerRef[]
}

const EMPTY_SLICE: WsSlice = {
  booted: false,
  workspace: '',
  mode: null,
  nodeVersion: null,
  errorText: null,
  sessions: [],
  session: null,
  messages: [],
  models: [],
  currentModel: null,
  thinking: 'high',
  permission: 'ask',
  plan: null,
  todos: null,
  contextCheckpoint: null,
  streaming: false,
  liveText: '',
  liveThinking: '',
  approvals: [],
  subagentRevision: 0,
  activeTools: [],
  turns: 0,
  steps: 0,
  tokensPerSec: 0,
  cacheReadTokens: 0,
  inputTokens: 0,
  outputTokens: 0,
  lastOutputTokens: 0,
  runStartTokens: 0,
  runStartIndex: 0,
  context: null,
  usage: null,
  sessionTokens: 0,
  pendingOpenFile: null,
  sessionsLoading: true,
  sessionLoading: false,
  sessionsError: null,
  trace: [],
  traceTurn: 0,
  queuedPrompts: []
}

function fileKey(workspace: string | null, path: string): string {
  const normalized = path.replace(/\\/g, '/')
  if (workspace) {
    const root = workspace.replace(/\\/g, '/').replace(/\/$/, '')
    if (normalized.startsWith(`${root}/`)) return normalized.slice(root.length + 1)
  }
  return normalized.replace(/^\.\//, '')
}

/** 最近一次归档；侧栏据此提供「撤销」，并保证恢复到原工作区 */
export interface ArchiveUndo {
  file: string
  title: string
  workspace: string
}

function emptySlice(pendingOpenFile: string | null = null, workspace = ''): WsSlice {
  return { ...EMPTY_SLICE, workspace, pendingOpenFile }
}

export interface AppState {
  /** 按通道索引：一个工作区可以同时开多条通道，每条跑一个会话 */
  slices: Record<string, WsSlice>
  /** 每个工作区当前显示哪条通道 */
  activeChannels: Record<string, string>
  /** 会话键（${workspace}\u0000${file?id}）当前挂在哪条通道上 */
  sessionChannels: Record<string, string>
  /** 通道最近一次被用到的时间，回收空闲 host 时按它挑最久的 */
  channelUsedAt: Record<string, number>
  active: string | null
  /** 所有项目的会话（SessionManager.listAll），侧栏按 cwd 过滤后展示 */
  allSessions: SessionMeta[]
  sessionsLoaded: boolean
  archived: ArchivedSession[]
  archivedLoading: boolean
  archiveUndo: ArchiveUndo | null
  /** 跑完但用户还没看的会话，键为 `${workspace}\u0000${file}` */
  unreadSessions: Record<string, true>
  /** 待审批的会话，键同上：会话列表要靠它标出「在等权限」 */
  pendingApprovalSessions: Record<string, true>
  /** 置顶会话，键为 `${workspace}\u0000${file}` */
  pinnedSessions: Record<string, true>
  /** 正在用模型生成标题的会话，键同上；用来在侧栏显示加载态 */
  renamingSessions: Record<string, true>
  recentWorkspaces: string[]
  /**
   * 新建会话的落点：`'scratch'` 表示内置默认工作区，`null` 表示跟随当前项目。
   * 切换项目时会被改写成 `null`（落点跟着项目走），不会再钉住某个老目录。
   */
  defaultWorkspace: string | null
  /** 内置草稿目录的真实路径（由主进程提供），不属于任何项目 */
  scratchWorkspace: string | null
  theme: ThemeMode
  themePreset: ThemePresetId
  locale: Locale
  /** 会话结束 / 等待审批时是否发送系统通知 */
  notificationsEnabled: boolean
  notificationPreferences: NotificationPreferences
  devExpandTools: boolean
  /** 右侧文件面板宽度（像素），可拖拽调整 */
  filePanelWidth: number
  /** 打开文件用的编辑器 id；'system' 表示交给系统默认程序 */
  fileOpener: string
  /** 页面字体族；空串表示内置系统字体栈 */
  uiFontFamily: string
  /** 页面字体大小（px） */
  uiFontSize: number
  /** 代码字体族；空串表示内置等宽字体栈 */
  codeFontFamily: string
  /** 代码字体大小（px） */
  codeFontSize: number
  /** 侧栏会话列表：按项目分组或全部合并 */
  sidebarMode: 'grouped' | 'flat'
  /** 侧栏是否收起：收起后只保留最左侧主导航栏 */
  sidebarCollapsed: boolean
  /** 左侧会话栏宽度（像素），可拖拽调整 */
  sidebarWidth: number
  initialized: boolean
  settingsOpen: boolean
  /** 打开设置时定位到的页签 */
  settingsTab: string
  settings: SettingsSnapshot | null
  settingsLoading: boolean
  settingsBusy: boolean
  modelTests: Record<string, { pending: boolean; error?: string }>
  testModel: (provider: string, id: string) => void
  installingSource: string | null
  removingSource: string | null
  packageUpdates: PackageUpdateInfo[]
  packageUpdateError: string | null
  checkingPackageUpdates: boolean
  updatingPackage: string | null
  settingsError: string | null
  modes: ChatMode[]
  currentModeId: string
  toolsOpen: boolean
  files: WorkspaceFile[]
  dirPath: string
  dirEntries: DirEntry[]
  /** 每个会话各自的右侧边栏状态 */
  panels: Record<string, SidePanelState>
  /** 右侧边栏的终端标签，每个标签对应一个独立终端会话 */
  terminalTabs: SidePanelTerminalTab[]
  terminalSeq: number
  /** 内置终端面板高度（像素） */
  terminalHeight: number
  /** 主区域当前显示：对话 / 执行轨迹 / 本会话产物 */
  mainView: MainView
  /** 产物视图只看输出文件（不在 Git 里的那些，从便签卡入口进入时置为 true） */
  artifactsUntrackedOnly: boolean
  /** 当前会话树；切到树视图时按需拉取 */
  sessionTree: SessionTreeEntryInfo[]
  sessionTreeLoading: boolean
  /** 扩展 ctx.ui 发起的待回答弹窗 */
  extensionUi: (ExtensionUiRequest & { workspace: string; channel?: string }) | null
  /** /login 或 MCP OAuth 的当前流程 */
  authFlow: AuthFlowInfo | null
  /** 模型自动发现的结果：进行中 / 成功 / 失败 */
  modelDiscovery: {
    loading: boolean
    models: DiscoveredModelInfo[] | null
    endpoint?: string
    error?: string
  }
  /** 分享完成后的链接 */
  shareResult: { ok: boolean; destination?: 'radius' | 'gist'; url?: string; error?: string } | null
  /** 一闪而过的操作结果（打开失败、路径已复制）；不动对话内容 */
  toast: { id: number; text: string; level: 'info' | 'error' } | null
  /** 项目是否包含需要信任的 .pi / .agents 资源 */
  projectTrust: { cwd: string; hasResources: boolean; trusted: boolean } | null
  /** 从轨迹跳到子代理面板时要选中的那次运行 */
  subagentFocusRunId: string | null
  filePreviews: Record<string, FilePreview>
  filePreviewLoading: Record<string, boolean>
  treeEntries: Record<string, DirEntry[]>
  treeLoading: Record<string, boolean>
  treeError: string | null
  composerDraft: string
  /** 输入框里挂着的引用（项目文件 / 本机文件 / 图片 / 对话片段） */
  composerRefs: ComposerRef[]
  /** 每个会话各自的草稿与引用：切换会话时先存后取，避免误点丢掉输入 */
  composerDrafts: Record<string, { text: string; refs: ComposerRef[] }>
  composerFocusToken: number
  editingMessage: { id: string; text: string; entryId?: string } | null
  suppressRunEnd: boolean
  /** 输入框上方选择的下一条会话落点 */
  sessionTarget: SessionTarget

  init: () => Promise<void>
  handleEvent: (workspace: string, event: HostEvent, channel?: string) => void
  switchWorkspace: (workspace: string) => Promise<void>
  closeWorkspace: (workspace: string) => Promise<void>
  chooseWorkspace: () => Promise<string | null>
  /** 项目列表拖动排序：写入新顺序并持久化 */
  setRecentWorkspaces: (workspaces: string[]) => void
  /** 在指定项目里新建会话；不传则用当前项目 */
  newSession: (workspace?: string) => void
  openNewSession: () => Promise<void>
  createSession: (input: { workspace: string; notes?: string[] }) => Promise<void>
  setSessionTarget: (patch: Partial<SessionTarget>) => void
  /** 按当前选择创建/切换会话，返回是否成功 */
  applySessionTarget: () => Promise<boolean>
  /** 打开会话：先认回宿主上已开着它的通道，没有再在当前页新开一条 */
  openSession: (file: string) => Promise<boolean>
  /** 打开会话并把它的未读标记清掉 */
  openSessionAndRead: (workspace: string, file: string) => Promise<boolean>
  /** 标记某会话已有新结果（跑完但没看） */
  markSessionUnread: (workspace: string, file: string) => void
  clearSessionUnread: (workspace: string, file: string) => void
  /** 置顶 / 取消置顶会话 */
  setSessionPinned: (workspace: string, file: string, pinned: boolean) => void
  sendPrompt: (text: string) => void
  /** 让输入框获得焦点；命令面板用 */
  focusComposer: () => void
  /** 删除一条排队消息 */
  removeQueuedPrompt: (id: string) => void
  /** 把排队消息放回输入框继续编辑（从队列里取出） */
  editQueuedPrompt: (id: string) => void
  /** 立即发送排队消息：运行中作为引导插入当前这一轮 */
  sendQueuedPromptNow: (id: string) => void
  abort: () => void
  decide: (requestId: string, decision: ApprovalDecision, workspace?: string) => void
  setModel: (model: ModelInfo) => void
  /** 在启用模型之间循环切换（对应 pi 的 /scoped-models 循环） */
  cycleModel: (direction?: 1 | -1) => void
  setThinking: (level: ThinkingLevel) => void
  setPermission: (mode: PermissionMode) => void
  renameSession: (name: string) => void
  renameSessionFile: (file: string, name: string) => void
  /** 让宿主用模型给这个会话起标题；过程中 renamingSessions 标出加载态 */
  smartRenameSessionFile: (file: string) => void
  branchSessionFromFile: (file: string) => void
  archiveSession: (file: string) => void
  undoArchive: () => void
  dismissArchiveUndo: () => void
  /** 弹一条轻提示；同一条文案重复触发也会重新计时 */
  showToast: (text: string, level?: 'info' | 'error') => void
  dismissToast: () => void
  deleteSessionFile: (file: string) => void
  requestArchived: () => void
  restoreArchived: (file: string) => void
  deleteArchived: (file: string) => void
  deleteArchivedBatch: (files: string[]) => void
  setTheme: (theme: ThemeMode) => void
  setThemePreset: (preset: ThemePresetId) => void
  setLocale: (locale: Locale) => void
  setNotificationsEnabled: (enabled: boolean) => void
  setNotificationPreferences: (patch: Partial<NotificationPreferences>) => void
  setDefaultModel: (model: ModelInfo, applyToCurrent?: boolean) => void
  /** 打开设置；可指定要定位的页签 */
  openSettings: (tab?: string) => void
  closeSettings: () => void
  refreshSettings: () => void
  setMcpEnabled: (name: string, enabled: boolean, scope: 'global' | 'project') => void
  setModelEnabled: (provider: string, modelId: string, enabled: boolean) => void
  setProviderEnabled: (provider: string, enabled: boolean) => void
  setSkillManual: (path: string, manual: boolean) => void
  addModel: (input: {
    provider: string
    id: string
    name?: string
    contextWindow?: number
    maxTokens?: number
    reasoning?: boolean
    baseUrl?: string
    api?: string
    apiKey?: string
  }) => void
  addProvider: (input: {
    provider: string
    baseUrl: string
    api: string
    apiKey?: string
    models: Array<{
      id: string
      name?: string
      contextWindow?: number
      maxTokens?: number
      reasoning?: boolean
    }>
  }) => void
  updateProvider: (provider: string, patch: { api?: string; baseUrl?: string; apiKey?: string }) => void
  /** 探测供应商提供的模型列表；结果通过 discovered-models 事件回来 */
  discoverModels: (input: { baseUrl: string; api?: string; apiKey?: string }) => void
  removeProvider: (provider: string) => void
  removeModel: (provider: string, id: string) => void
  addSkill: (input: { name: string; description: string; body: string }) => void
  addSubagent: (input: {
    name: string
    description?: string
    tools?: string[]
    auto?: boolean
    inheritSkills?: boolean
    inheritProjectContext?: boolean
    model?: string
    thinking?: string
    async?: boolean
    prompt?: string
  }) => void
  installPackage: (source: string) => void
  removePackage: (source: string) => void
  setPackageEnabled: (source: string, enabled: boolean) => void
  checkPackageUpdates: () => void
  updatePackage: (source: string) => void
  addMcpServer: (payload: { scope: 'global' | 'project'; json: string; name?: string }) => void
  removeMcpServer: (name: string, scope: 'global' | 'project') => void
  reloadSession: () => void
  selectMode: (mode: ChatMode) => void
  openTools: () => void
  closeTools: () => void
  setActiveTools: (tools: string[]) => void
  saveMode: (mode: ChatMode) => void
  deleteMode: (id: string) => void
  updateModel: (input: {
    provider: string
    id: string
    name?: string
    contextWindow?: number
    maxTokens?: number
    reasoning?: boolean
  }) => void
  installSkill: (source: string) => void
  listFiles: (query?: string) => void
  listDir: (path?: string) => void
  toggleFilePanel: () => void
  toggleTerminal: () => void
  openSidePanel: (view?: SidePanelView) => void
  closeSidePanel: () => void
  setSidePanelView: (view: SidePanelView) => void
  closeSidePanelTab: (tab: SidePanelTabTarget) => void
  openTerminalTab: () => void
  /** 打开右侧内置浏览器；传 url 时直接导航 */
  openBrowser: (url?: string) => void
  activateTerminalTab: (id: string) => void
  closeTerminalTab: (id: string) => void
  /** 当前会话的侧边栏键（workspace + 会话文件） */
  panelKey: () => string
  /** 当前会话的侧边栏状态 */
  panelState: () => SidePanelState
  /** 当前会话可见的终端标签 */
  sessionTerminalTabs: () => SidePanelTerminalTab[]
  /** 更新当前会话的侧边栏状态 */
  updatePanel: (patch: Partial<SidePanelState>) => void
  /** 更新指定会话的侧边栏状态 */
  updatePanelFor: (owner: string, patch: Partial<SidePanelState>) => void
  /** 拖拽调整终端面板高度；commit 为 true 时写入设置 */
  setTerminalHeight: (height: number, commit?: boolean) => void
  /** 拖拽调整文件面板宽度；commit 为 true 时写入设置 */
  setFilePanelWidth: (width: number, commit?: boolean) => void
  /** 切换打开文件用的编辑器（'system' 表示系统默认程序） */
  setFileOpener: (opener: string) => void
  /** 页面字体：家族与字号任一变更都立即生效并落盘 */
  setUiFont: (patch: { family?: string; size?: number }) => void
  /** 代码字体：家族与字号任一变更都立即生效并落盘 */
  setCodeFont: (patch: { family?: string; size?: number }) => void
  /** 切换侧栏会话列表的分组方式 */
  setSidebarMode: (mode: 'grouped' | 'flat') => void
  /** 调整左侧会话栏宽度；commit 为 true 时写入设置 */
  setSidebarWidth: (width: number, commit?: boolean) => void
  /** 收起 / 展开侧栏 */
  toggleSidebar: () => void
  /** 在对话、执行轨迹、子代理、任务与产物之间切换 */
  setMainView: (view: MainView) => void
  /** 打开产物视图，可只列不在 Git 里的文件 */
  openArtifacts: (options?: { untrackedOnly?: boolean }) => void
  /** 切换产物视图的「只看输出文件」过滤 */
  setArtifactsUntrackedOnly: (value: boolean) => void
  /** 发送 ! / !! 用户命令 */
  runBashCommand: (command: string, excludeFromContext?: boolean) => void
  /** 回答扩展 ctx.ui 请求 */
  respondExtensionUi: (value: string | boolean | null) => void
  loadSessionTree: () => void
  navigateTree: (entryId: string, summarize?: boolean) => void
  exportSession: (format: 'html' | 'jsonl') => void
  importSession: () => Promise<void>
  setProjectTrust: (trusted: boolean) => void
  startLogin: (provider: string, authType: AuthType) => void
  respondAuthPrompt: (value: string) => void
  cancelAuth: () => void
  dismissAuthFlow: () => void
  logoutProvider: (provider: string) => void
  loginMcp: (name: string) => void
  logoutMcp: (name: string) => void
  reconnectMcp: (name: string) => void
  shareSession: () => void
  dismissShareResult: () => void
  /** 打开子代理面板并选中指定运行 */
  openSubagentRun: (runId: string) => void
  openFilePanel: (path?: string) => void
  closeFilePanel: () => void
  activateFile: (path: string) => void
  closeFile: (path: string) => void
  reloadFile: (path: string) => void
  showTree: () => void
  setComposerDraft: (text: string) => void
  referenceFiles: (paths: string[]) => void
  /** 引用一个子代理：发送时展开成让 subagent 工具接手的指令 */
  referenceSubagent: (name: string, label?: string) => void
  addRefFiles: (files: RefFileData[]) => void
  removeRef: (id: string) => void
  clearRefs: () => void
  pickRefFiles: () => Promise<void>
  quoteText: (text: string) => void
  editUserMessage: (itemId: string) => void
  cancelEdit: () => void
  loadTree: (path?: string) => void
  refreshTree: () => void
  /** 一轮结束后刷新受影响的文件预览与目录树 */
  refreshAfterRun: (workspace: string, files?: TurnFile[]) => void
  fetchContextDetails: () => void
  requestSettings: () => void
  retrySessions: () => void
  compactSession: (options?: {
    strategy?: CompactStrategy
    customInstructions?: string
    redactSecrets?: boolean
  }) => void
  branchSession: (entryId?: string) => void
}

let idCounter = 0
const nextId = (prefix: string): string => `${prefix}-${Date.now()}-${++idCounter}`

// ---------------------------------------------------------------- 对话轨迹

/** 轨迹事件最多保留多少条，超了丢最早的，避免长会话把内存吃满 */
const MAX_TRACE_EVENTS = 800

function redactCompactSecrets(text: string): string {
  return text
    .replace(/sk-[A-Za-z0-9_-]{16,}/g, 'sk-[redacted]')
    .replace(/\b(AKIA|ASIA)[A-Z0-9]{12,}\b/g, '$1[redacted]')
    .replace(/(gh[pousr]_[A-Za-z0-9_]{16,})/g, '[redacted]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted private key]')
}

const traceId = (): string => `tr-${Date.now()}-${++idCounter}`

/** 追加一条轨迹；返回新数组，方便直接塞进 set */
function pushTrace(trace: TraceEvent[], event: TraceEvent): TraceEvent[] {
  const next = [...trace, event]
  return next.length > MAX_TRACE_EVENTS ? next.slice(next.length - MAX_TRACE_EVENTS) : next
}

/** 更新最后一条同 toolCallId 的轨迹（工具结束时补上耗时和结果） */
function settleTrace(
  trace: TraceEvent[],
  match: (event: TraceEvent) => boolean,
  patch: Partial<TraceEvent>
): TraceEvent[] {
  // 从后往前找，长会话里最近的调用大概率在尾部
  for (let index = trace.length - 1; index >= 0; index -= 1) {
    if (!match(trace[index])) continue
    const next = [...trace]
    next[index] = { ...next[index], ...patch, running: false }
    return next
  }
  return trace
}

/** 摘要：把参数压成一行，轨迹列表里只留这一行 */
function summarizeArgs(args: unknown, limit = 120): string {
  if (args === null || args === undefined) return ''
  if (typeof args === 'string') return args.replace(/\s+/g, ' ').slice(0, limit)
  if (typeof args !== 'object') return String(args).slice(0, limit)
  const record = args as Record<string, unknown>
  // 优先展示最像「这次在干什么」的字段
  for (const key of ['command', 'path', 'file_path', 'pattern', 'query', 'url', 'name', 'task']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) {
      return value.replace(/\s+/g, ' ').slice(0, limit)
    }
  }
  try {
    return JSON.stringify(record).slice(0, limit)
  } catch {
    return ''
  }
}

/** 轨迹里展示用的文本：去掉 markdown 记号，压成一行 */
function plainTextForTrace(text: string, limit = 160): string {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/[*_#>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit)
}

/** 系统通知正文：取当前轮最后一条助手消息，压成适合通知展示的一行 */
function lastAssistantNotification(messages: UiItem[], startIndex: number, limit = 140): string {
  for (let index = messages.length - 1; index >= Math.max(0, startIndex); index -= 1) {
    const item = messages[index]
    if (item.kind !== 'assistant') continue
    const text = String(item.text ?? '')
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/```[^\n]*\n?/g, ' ')
      .replace(/[*_~`#>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!text) continue
    return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…` : text
  }
  return ''
}

/** 结果摘要：轨迹列表里给一行，详细内容去详情面板看 */
function summarizeResult(output: string | undefined, isError: boolean | undefined, limit = 140): string {
  const text = (output ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return isError ? '执行失败' : '执行完成'
  return text.slice(0, limit)
}

/** 子代理类工具：轨迹里单独成一类，不再混在普通工具里 */
function isSubagentTool(name: string): boolean {
  return /subagent|delegate|crew/i.test(name)
}

/** 从 subagent 工具参数里取出代理名与任务，作为轨迹标签 */
function subagentTraceInfo(args: unknown): { agent: string; task: string } {
  if (!args || typeof args !== 'object') return { agent: '', task: '' }
  const record = args as Record<string, unknown>
  return {
    agent: typeof record.agent === 'string' ? record.agent : '',
    task: typeof record.task === 'string' ? record.task.replace(/\s+/g, ' ').slice(0, 140) : ''
  }
}

/** subagent 异步返回里带 runId，拿到后可以把轨迹和子代理面板对上 */
function subagentRunOf(output: string | undefined): { runId: string; agent: string } | null {
  const match = (output ?? '').match(/Async:\s*(\S+)\s*\[([0-9a-f]{8}-[0-9a-f-]{27})\]/i)
  if (!match) return null
  return { agent: match[1], runId: match[2] }
}

/** 流式更新可能每秒来好几次，轨迹里太密反而看不清，按时间间隔合并 */
const TRACE_UPDATE_MIN_GAP_MS = 400
const TRACE_MAX_EVENTS_PER_TOOL = 40

function appendTrace(item: ToolItem, next: ToolTraceEvent): ToolTraceEvent[] {
  const trace = item.trace ? [...item.trace] : []
  const last = trace[trace.length - 1]
  // 连续的流式更新合并成一条，只保留最新的累计字节数
  if (
    next.phase === 'update' &&
    last?.phase === 'update' &&
    next.offsetMs - last.offsetMs < TRACE_UPDATE_MIN_GAP_MS
  ) {
    trace[trace.length - 1] = { ...last, at: next.at, offsetMs: next.offsetMs, bytes: next.bytes }
    return trace
  }
  trace.push(next)
  // 长任务可能产生很多节点，保留开头和结尾
  if (trace.length > TRACE_MAX_EVENTS_PER_TOOL) {
    return [...trace.slice(0, TRACE_MAX_EVENTS_PER_TOOL - 1), trace[trace.length - 1]]
  }
  return trace
}

/** 文件面板默认宽度与可拖拽范围 */
export const DEFAULT_FILE_PANEL_WIDTH = 420
export const MIN_FILE_PANEL_WIDTH = 320
export const DEFAULT_TERMINAL_HEIGHT = 180
export const MIN_TERMINAL_HEIGHT = 140
export const MAX_TERMINAL_HEIGHT = 520
/** 至少给对话区留这么多，避免拖到把输入框挤成只剩图标 */
export const FILE_PANEL_MIN_CHAT = 720
const DEFAULT_SIDEBAR_WIDTH = 280
const MIN_SIDEBAR_WIDTH = 200
const MAX_SIDEBAR_WIDTH = 520

let initialized = false
let devAutoprompt: string | null = null
let devAutoApprove = false
let devAutopromptWorkspace: string | null = null
let forceNewWorkspace: string | null = null
/** 项目行 + 请求在目标 host 就绪前只登记一次，避免 init 前发出的命令落错目录 */
const pendingNewWorkspace = new Set<string>()
const autopromptSent = new Set<string>()
/** 工作区切换序号：并发切换时只有最后一次生效，避免 await 期间互相覆盖 */
let switchSeq = 0

function applyTheme(theme: ThemeMode, preset: ThemePresetId = 'default'): void {
  const dark =
    theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  if (preset === 'default') clearThemePreset()
  else applyThemePreset(preset)
}

/** tokens.css 里的默认字体栈；用户选的字体族会拼在它前面做兜底 */
const DEFAULT_FONT_STACK =
  "ui-sans-serif, -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', Helvetica, Arial, sans-serif"

/** 代码字体兜底：和 tokens.css 的 --font-mono 保持一致 */
const DEFAULT_MONO_STACK =
  "ui-monospace, 'SF Mono', 'SFMono-Regular', 'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, Menlo, 'PingFang SC', 'Microsoft YaHei', monospace"

const DEFAULT_FONT_SIZE = 14
const MIN_FONT_SIZE = 10
const MAX_FONT_SIZE = 28

function normalizeSize(size: number | undefined): number {
  if (!Number.isFinite(size)) return DEFAULT_FONT_SIZE
  return Math.round(Math.min(Math.max(size as number, MIN_FONT_SIZE), MAX_FONT_SIZE))
}

/** 字体族名按 CSS 字符串写法加引号，避免带空格的族名被拆成多个 family */
function fontStack(family: string | undefined): string {
  const name = (family ?? '').replace(/"/g, '').trim()
  return name ? `"${name}", ${DEFAULT_FONT_STACK}` : ''
}

function applyFonts(input: {
  uiFontFamily: string
  uiFontSize: number
  codeFontFamily: string
  codeFontSize: number
}): void {
  const root = document.documentElement
  const ui = fontStack(input.uiFontFamily)
  if (ui) root.style.setProperty('--font-sans', ui)
  else root.style.removeProperty('--font-sans')
  const codeName = (input.codeFontFamily ?? '').replace(/"/g, '').trim()
  if (codeName) root.style.setProperty('--font-mono', `"${codeName}", ${DEFAULT_MONO_STACK}`)
  else root.style.removeProperty('--font-mono')
  const uiSize = normalizeSize(input.uiFontSize)
  // 界面统一用这个字号，所有文字都跟随它，不再按倍率缩小
  root.style.setProperty('--ui-size', `${uiSize}px`)
  const codeSize = normalizeSize(input.codeFontSize)
  // 代码正文直接用设定值；倍率只给行号、语言标签等元信息用
  root.style.setProperty('--code-size', `${codeSize}px`)
  root.style.setProperty('--code-scale', String(codeSize / DEFAULT_FONT_SIZE))
}

function basename(path: string | null): string {
  if (!path) return '未选择工作区'
  const parts = path.split(/[/\\]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

export const useAppStore = create<AppState>((set, get) => {
  /**
   * 通道键：一个工作区可以同时开多条通道（每条一个会话，各自一个 host）。
   * 第一条通道沿用工作区路径作为键，后续通道用 `${workspace}\u0000${n}`，
   * 这样单会话场景（含旧存档与外部脚本）行为保持不变。
   */
  const primaryChannel = (workspace: string): string => workspace

  /** 新通道的序号；只增不减，保证同一次运行里通道键不重复 */
  let channelSeq = 0

  /**
   * 工作区当前应该显示哪条通道：
   * 优先用户最近点开的会话所在通道，否则回退到该工作区的第一条通道。
   */
  const channelFor = (workspace: string | null): string | null => {
    if (!workspace) return null
    const state = get()
    return resolveActiveChannel(state.slices, state.activeChannels, workspace)
  }

  let promptSeq = 0

  const send = (command: HostCommand): void => {
    const workspace = get().active
    if (!workspace) return
    const channel = channelFor(workspace) ?? primaryChannel(workspace)
    window.pi.send(
      workspace,
      command.type === 'prompt' ? { ...command, promptSeq: ++promptSeq } : command,
      channel
    )
  }

  /** 当前显示通道的键；写当前会话状态时用它 */
  const currentChannelFor = (): string => {
    const workspace = get().active
    if (!workspace) return ''
    return channelFor(workspace) ?? primaryChannel(workspace)
  }

  /** 当前显示通道的切片 */
  const currentSlice = (): WsSlice | null => {
    const channel = currentChannelFor()
    return channel ? (get().slices[channel] ?? null) : null
  }

  const patchSlice = (channel: string, patch: Partial<WsSlice>): void => {
    set((state) => {
      const current = state.slices[channel] ?? emptySlice(null, state.active ?? channel)
      return { slices: { ...state.slices, [channel]: { ...current, ...patch } } }
    })
  }

  const updateSlice = (channel: string, updater: (slice: WsSlice) => Partial<WsSlice>): void => {
    set((state) => {
      const current = state.slices[channel] ?? emptySlice(null, state.active ?? channel)
      return { slices: { ...state.slices, [channel]: { ...current, ...updater(current) } } }
    })
  }

  const bootstrap = (channel: string): void => {
    const workspace = get().slices[channel]?.workspace ?? channel
    window.pi.send(workspace, { type: 'list-sessions' }, channel)
    window.pi.send(workspace, { type: 'list-models' }, channel)
  }

  /** 启动某个工作区的 host（host 返回 ready 后再拉会话列表） */
  const startWorkspace = (workspace: string, channel?: string): void => {
    const target = channel ?? primaryChannel(workspace)
    ensureSlice(workspace, target)
    window.pi.send(workspace, { type: 'init', cwd: workspace }, target)
  }

  /**
   * 刷新页面后把新页面接回宿主上仍在跑的通道。
   *
   * 刷新只丢了渲染层的内存状态，服务器上的 host 进程还在跑。若此时按
   * lastSessionFile 在主通道上重新 open-session，同一个会话文件会被两个 host
   * 各开一份：旧的那份继续生成，新的那份不在流式，界面就显示成
   * 「回复停住、会话变成空闲」——这正是刷新后会话看起来被打断的原因。
   *
   * 这里先问宿主「还有哪些通道活着」，认回装着上次那个会话的那条，
   * 用 attach-session 让它重发快照（不重建会话，所以不会 abort 当前轮）。
   * 拿不到清单（旧宿主、接口出错）时退回原来的行为，不影响可用性。
   */
  const adoptRunningChannels = async (
    workspace: string,
    lastSessionFile: string | null,
    /** await 回来后调用方是否仍需要这次接手（切项目可能已经过期） */
    stillWanted?: () => boolean
  ): Promise<boolean> => {
    let live: Awaited<ReturnType<typeof window.pi.listChannels>> = []
    try {
      live = await window.pi.listChannels()
    } catch {
      return false
    }
    if (!Array.isArray(live) || live.length === 0) return false
    if (stillWanted && !stillWanted()) return false
    const plan = planChannelAdoption(workspace, lastSessionFile, live)
    if (!plan.alive) return false
    // 新页面的通道号从 0 开始，而宿主上可能已经存在 ch1、ch2：
    // 这里把序号抬到已存在的最大值之后，后续新会话不会接管别人的通道键。
    bumpChannelSeq(plan.channel)
    ensureSlice(workspace, plan.channel)
    set((state) => ({
      // 主通道（键 = 工作区）此时还没有 host，切走后再用会白开一个；
      // 只保留认回来的这条，界面上不会同时出现两份同一工作区。
      slices: Object.fromEntries(
        Object.entries(state.slices).filter(
          ([key, slice]) => key === plan.channel || slice.workspace !== workspace
        )
      ),
      activeChannels: { ...state.activeChannels, [workspace]: plan.channel },
      channelUsedAt: { ...state.channelUsedAt, [plan.channel]: Date.now() }
    }))
    // 只认领一条：同一个项目可能有别的标签页或手机端正在用其他通道，
    // 刷新不该把别人的 host 一起关掉。
    window.pi.send(workspace, { type: 'attach-session' }, plan.channel)
    return true
  }

  /** 每个工作区最近打开的会话文件：切换项目时用它认回宿主上已有的通道 */
  const workspaceLastSession: Record<string, string | null> = {}
  /** 正在打开中的会话：连点同一条时共用一次认领/打开流程，避免各开一条 host */
  const openingSessions = new Map<string, Promise<boolean>>()
  /** 打开会话的点击顺序：等宿主通道清单期间，只让最后一次点击落地 */
  const openIntents = createOpenIntents()

  const lastSessionFileFor = (workspace: string): string | null => {
    const known = workspaceLastSession[workspace]
    if (known) return known
    const state = get()
    for (const [key, channel] of Object.entries(state.sessionChannels)) {
      if (state.slices[channel]?.workspace !== workspace) continue
      const prefix = `${workspace}\u0000`
      if (key.startsWith(prefix)) return key.slice(prefix.length)
    }
    const recent = state.allSessions.find((item) => item.cwd === workspace && item.file)
    return recent?.file ?? null
  }

  /**
   * 宿主上已有通道装着这个会话时返回它（优先正在跑的那条）。
   * 本页面内存不知道别的标签页/切换前留下的 host，发 open-session 前必须先问一次。
   */
  const findHostChannel = async (workspace: string, file: string): Promise<RunningChannel | null> => {
    let live: RunningChannel[] = []
    try {
      live = await window.pi.listChannels()
    } catch {
      return null
    }
    return findLiveChannelForSession(workspace, file, Array.isArray(live) ? live : [])
  }

  /**
   * 把本页面切到宿主上已装着该会话的通道，只发 attach-session 重发快照。
   * 绝不重建会话：原 host 可能正跑着这一轮，重建就等于把它 abort 掉。
   */
  const attachAdoptedChannel = (workspace: string, file: string, channel: string): void => {
    bumpChannelSeq(channel)
    ensureSlice(workspace, channel)
    set((state) => ({
      activeChannels: { ...state.activeChannels, [workspace]: channel },
      channelUsedAt: { ...state.channelUsedAt, [channel]: Date.now() },
      sessionChannels: { ...state.sessionChannels, [sessionKey(workspace, file)]: channel }
    }))
    // 本地这条通道可能是过期状态（或从没见过）：先按加载态占位，
    // 等 attach-session 的快照回来再填内容。
    patchSlice(channel, {
      session: null,
      messages: [],
      streaming: false,
      liveText: '',
      liveThinking: '',
      approvals: [],
      queuedPrompts: [],
      modeId: undefined,
      modeName: undefined,
      pendingOpenFile: file,
      sessionLoading: true
    })
    window.pi.send(workspace, { type: 'attach-session' }, channel)
  }

  /**
   * 把通道序号抬到某个已存在通道之后。
   * 通道键形如 `${workspace}\u0000ch3`，取不到序号就保持原样。
   */
  const bumpChannelSeq = (channel: string): void => {
    const match = /\u0000ch(\d+)$/.exec(channel)
    if (!match) return
    const value = Number(match[1])
    if (Number.isFinite(value) && value > channelSeq) channelSeq = value
  }

  const ensureSlice = (workspace: string, channel?: string): string => {
    const key = channel ?? primaryChannel(workspace)
    if (!get().slices[key]) {
      set((state) => ({ slices: { ...state.slices, [key]: emptySlice(null, workspace) } }))
    }
    return key
  }

  /**
   * 打开会话时决定落到哪条通道：
   * 已经挂着就复用（后台继续跑），否则新开一条并行加载。
   */
  const planChannelFor = (workspace: string, file: string): ChannelPlan => {
    const state = get()
    return planSessionChannel(workspace, file, state.slices, state.sessionChannels, () =>
      allocateChannel(workspace)
    )
  }

  /**
   * 为会话新开一条通道。
   * 通道键以工作区开头并带递增序号，避免和工作区路径、会话文件路径撞车。
   */
  const allocateChannel = (workspace: string): string => {
    channelSeq += 1
    const channel = `${workspace}\u0000ch${channelSeq}`
    ensureSlice(workspace, channel)
    window.pi.send(workspace, { type: 'init', cwd: workspace }, channel)
    return channel
  }

  /** 把某条通道设成这个工作区当前显示的通道 */
  const focusChannel = (workspace: string, channel: string): void => {
    set((state) => ({
      activeChannels:
        state.activeChannels[workspace] === channel
          ? state.activeChannels
          : { ...state.activeChannels, [workspace]: channel },
      channelUsedAt: { ...state.channelUsedAt, [channel]: Date.now() }
    }))
  }

  /** 同时最多留几条后台通道；超出就回收最久没用的那条 host */
  const MAX_IDLE_CHANNELS = 6

  /**
   * 回收多余的通道。
   * 每打开一个会话就开一个 host 进程，不回收的话内存只涨不落；
   * 这里只关掉「没在跑、也不是当前显示」的最久未用通道，会话本身还在磁盘上，
   * 再点开会重新加载。
   */
  const pruneChannels = (workspace: string): void => {
    const state = get()
    const drop = pickRecyclableChannels(
      state.slices,
      workspace,
      state.activeChannels[workspace] ?? null,
      state.channelUsedAt,
      MAX_IDLE_CHANNELS
    )
    if (drop.length === 0) return
    set((s) => {
      const slices = { ...s.slices }
      const activeChannels = { ...s.activeChannels }
      const sessionChannels = { ...s.sessionChannels }
      const channelUsedAt = { ...s.channelUsedAt }
      const droppedFiles = new Set<string>()
      for (const channel of drop) {
        const slice = slices[channel]
        const file = slice?.session?.file
        if (file) droppedFiles.add(sessionKey(workspace, file))
        delete slices[channel]
        delete channelUsedAt[channel]
      }
      // 会话映射只保留还活着的通道，否则下次点开会指向已关闭的 host
      for (const [key, channel] of Object.entries(sessionChannels)) {
        if (!slices[channel]) delete sessionChannels[key]
      }
      // 当前通道一定不会被回收，这里只是防御
      if (activeChannels[workspace] && !slices[activeChannels[workspace]]) {
        activeChannels[workspace] = workspace
      }
      return { slices, activeChannels, sessionChannels, channelUsedAt }
    })
    for (const channel of drop) void window.pi.closeChannel(channel)
  }


  /**
   * 草稿按会话保存：同一个输入框在切换会话时先存后取。
   * 新会话还没有落盘文件，先用 #new 占位，拿到真实 id 后再迁移。
   */
  const draftKeyOf = (workspace: string, id: string | null | undefined): string =>
    `${workspace}\u0000${id ?? '#new'}`

  const writeDraft = (text: string, refs: ComposerRef[]): void => {
    const workspace = get().active
    const session = workspace ? currentSlice()?.session : null
    const key = workspace ? draftKeyOf(workspace, session?.file ?? session?.id) : null
    set((state) => ({
      composerDraft: text,
      composerRefs: refs,
      ...(key
        ? { composerDrafts: { ...state.composerDrafts, [key]: { text, refs } } }
        : {})
    }))
  }

  /** 切走前保存当前会话的输入，切回时恢复 */
  const saveDraft = (): void => {
    const workspace = get().active
    if (!workspace) return
    writeDraft(get().composerDraft, get().composerRefs)
  }

  const restoreDraft = (workspace: string, slice: WsSlice | undefined): void => {
    const session = slice?.session
    const draft = get().composerDrafts[draftKeyOf(workspace, session?.file ?? session?.id)]
    set({ composerDraft: draft?.text ?? '', composerRefs: draft?.refs ?? [] })
  }

  const restoreDraftFor = (workspace: string, file: string | null): void => {
    const draft = get().composerDrafts[draftKeyOf(workspace, file)]
    set({ composerDraft: draft?.text ?? '', composerRefs: draft?.refs ?? [] })
  }

  const saveDraftFor = (workspace: string, id: string | null | undefined): void => {
    const key = draftKeyOf(workspace, id)
    set((state) => ({
      composerDrafts: {
        ...state.composerDrafts,
        [key]: { text: get().composerDraft, refs: get().composerRefs }
      }
    }))
  }

  /** 草稿会话落盘后，把草稿和侧边栏/终端从占位键迁移到真实会话键 */
  const migrateDraftSession = (
    workspace: string,
    previous: SessionMeta | null,
    next: SessionMeta | null
  ): void => {
    const previousId = previous?.file ?? previous?.id ?? null
    const nextId = next?.file ?? next?.id ?? null
    if (!nextId || nextId === previousId) return
    // 两个已有会话之间切换时各自保留自己的侧边栏，不能互相覆盖
    if (previous && !previous.draft && previousId !== null) return
    const fromDraft = draftKeyOf(workspace, previousId)
    const toDraft = draftKeyOf(workspace, nextId)
    if (fromDraft !== toDraft) {
      set((state) => {
        const pending = state.composerDrafts[fromDraft]
        if (!pending) return {}
        const drafts = { ...state.composerDrafts, [toDraft]: pending }
        delete drafts[fromDraft]
        return { composerDrafts: drafts }
      })
    }
    const fromPanel = panelKeyOf(workspace, previousId)
    const toPanel = panelKeyOf(workspace, nextId)
    if (fromPanel === toPanel) return
    set((state) => {
      const panels = { ...state.panels }
      if (panels[fromPanel]) {
        panels[toPanel] = panels[fromPanel]
        delete panels[fromPanel]
      }
      return {
        panels,
        terminalTabs: state.terminalTabs.map((tab) =>
          tab.owner === fromPanel ? { ...tab, owner: toPanel } : tab
        )
      }
    })
  }

  /** 丢弃未落盘的草稿会话时，连同它的侧边栏状态和终端一起清掉 */
  const discardDraftPanel = (workspace: string, session: SessionMeta | null): void => {
    // session 为 null 表示当前还没有活动会话（#new 占位），同样不该带进下一个会话
    if (session && !session.draft) return
    const key = panelKeyOf(workspace, session?.file ?? session?.id ?? null)
    set((state) => {
      const panels = { ...state.panels }
      delete panels[key]
      return {
        panels,
        terminalTabs: state.terminalTabs.filter((tab) => tab.owner !== key)
      }
    })
  }

  /** 把输入框里的文本+引用整理成 host 需要的 prompt 命令 */
  const buildPrompt = (
    text: string,
    refs: ComposerRef[]
  ): { payload: PromptPayload; displayText: string } => {
    const skillMatch = /^\/skill:([\w.-]+)\s*([\s\S]*)$/.exec(text)
    const body = skillMatch ? skillMatch[2] : text
    const images = refs
      .filter((ref) => ref.kind === 'image' && ref.dataUrl && !ref.error)
      .map((ref) => ({
        data: (ref.dataUrl ?? '').replace(/^data:[^;]+;base64,/, ''),
        mimeType: ref.mimeType ?? 'image/png'
      }))
      .filter((image) => image.data.length > 0)
    const attachments = refs
      .filter((ref) => ref.kind === 'file' && ref.content !== undefined && !ref.error)
      // 浏览器里选的文件没有磁盘路径，用文件名占位，模型至少知道这段内容叫什么
      .map((ref) => ({ path: ref.path ?? ref.label, name: ref.label, content: ref.content ?? '' }))
    const payload: PromptPayload = {
      text: body,
      ...(skillMatch ? { skill: skillMatch[1] } : {}),
      ...(images.length > 0 ? { images } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(refs.length > 0 ? { refs } : {})
    }
    return { payload, displayText: text || '（引用）' }
  }

  /** 真正发出去：先在对话里回显用户消息，再交给 host */
  const dispatchPrompt = (
    workspace: string,
    text: string,
    refs: ComposerRef[],
    options?: { behavior?: 'steer'; channel?: string }
  ): void => {
    const channel = options?.channel ?? currentChannelFor()
    const { payload, displayText } = buildPrompt(text, refs)
    const userItem = {
      kind: 'user' as const,
      id: nextId('u'),
      text: displayText,
      at: Date.now(),
      ...(refs.length > 0 ? { refs } : {})
    }
    updateSlice(channel, (s) => ({
      messages: [...s.messages, userItem],
      errorText: null,
      traceTurn: s.traceTurn + 1,
      trace: pushTrace(s.trace, {
        id: traceId(),
        turn: s.traceTurn + 1,
        kind: 'user',
        at: userItem.at,
        label: plainTextForTrace(displayText),
        itemId: userItem.id
      })
    }))
    // 新会话在首条消息发出前只是草稿，不进侧栏；发出后再显示并置顶
    const activeSession = get().slices[channel]?.session
    if (activeSession?.draft) {
      const now = Date.now()
      set(() => ({
        allSessions: mergeSessionMeta(get().allSessions, {
          ...activeSession,
          created: activeSession.created ?? now,
          modified: now,
          messageCount: get().slices[channel]?.messages.length ?? 1
        })
      }))
    } else {
      // 刚发过言的会话排到最前面：列表按 modified 倒序，先把本地时间顶上去，
      // 等这一轮跑完宿主返回真实时间再覆盖
      bumpSessionActivity(channel)
    }
    // 必须带上通道：不带就会落到主通道，把消息发到这个项目的另一个会话里
    window.pi.send(
      workspace,
      {
        type: 'prompt',
        promptSeq: ++promptSeq,
        ...payload,
        ...(options?.behavior ? { behavior: options.behavior } : {})
      },
      channel
    )
  }

  /** 把指定会话的修改时间更新为现在，让侧栏立即置顶 */
  const bumpSessionActivity = (channel = currentChannelFor()): void => {
    const slice = get().slices[channel]
    const key = slice?.session?.file ?? slice?.session?.id
    if (!key) return
    set((state) => ({
      allSessions: sortSessions(
        state.allSessions.map((item) =>
          (item.file ?? item.id) === key ? { ...item, modified: Date.now() } : item
        )
      )
    }))
  }

  /**
   * 所有宿主事件都在这里落到「通道切片」上。
   * 旧的 handleEvent 主体原样保留，只是把切片键从工作区换成通道，
   * 这样同一个项目的多个会话各自有独立的消息流、运行状态与审批队列。
   */
  const handleChannelEvent = (workspace: string, channel: string, event: HostEvent): void => {
    if (!get().slices[channel]) ensureSlice(workspace, channel)
    const slice = get().slices[channel]
    /** 回给宿主的命令要沿同一条通道走，否则会落到这个项目的另一个会话上 */
    const sendHost = (command: HostCommand): void => window.pi.send(workspace, command, channel)

      switch (event.type) {
        case 'ready':
          patchSlice(channel, { booted: true, mode: event.mode, nodeVersion: event.node, errorText: null })
          // bootstrap 收的是通道：它会用切片记下的工作区去发命令
          bootstrap(channel)
          break
        case 'models':
          patchSlice(channel, { models: event.models, currentModel: event.current ?? slice.currentModel })
          break
        case 'sessions': {
          // 空白的“新会话”不放进侧栏；只有已经发过消息的草稿才保留，
          // 等宿主把它写盘并出现在列表里后再换成正式条目。
          const listedIds = new Set(event.sessions.map((item) => item.id))
          const listedFiles = new Set(
            event.sessions.map((item) => item.file).filter((file): file is string => Boolean(file))
          )
          const drafts = get().allSessions.filter((item) => {
            if (!item.draft) return false
            if (listedIds.has(item.id) || (item.file && listedFiles.has(item.file))) return false
            if ((item.messageCount ?? 0) > 0) return true
            // 切片键是通道：按会话所在的通道找，不能直接拿 cwd 当下标
            const slice = Object.values(get().slices).find(
              (candidate) => candidate.workspace === item.cwd
            )
            const current = slice?.session
            const same =
              current !== null &&
              current !== undefined &&
              (current.file ?? current.id) === (item.file ?? item.id)
            return Boolean(same && (slice?.messages.length ?? 0) > 0)
          })
          set({
            allSessions: sortSessions([...event.sessions, ...drafts]),
            sessionsLoaded: true
          })
          patchSlice(channel, { sessions: event.sessions, sessionsLoading: false, sessionsError: null })
          // 草稿已经写盘：换成正式条目，标题和修改时间跟着更新
          const draftSession = get().slices[channel]?.session
          const persisted = draftSession?.draft
            ? event.sessions.find(
                (item) =>
                  item.id === draftSession.id ||
                  (Boolean(draftSession.file) && item.file === draftSession.file)
              )
            : undefined
          if (draftSession && persisted) {
            patchSlice(channel, { session: { ...draftSession, ...persisted, draft: undefined } })
          }
          const current = get().slices[channel]
          if (pendingNewWorkspace.delete(workspace)) {
            forceNewWorkspace = null
            patchSlice(channel, { pendingOpenFile: null })
            get().newSession(workspace)
            break
          }
          // 多个客户端会同时请求会话列表，列表事件也会广播给每个客户端。
          // 第一次事件已经发起 open-session 后，后续事件不能再重复打开，
          // 否则晚到的旧会话事件会覆盖用户刚创建的新会话。
          if (current.session || current.streaming || current.sessionLoading) break
          if (forceNewWorkspace === workspace) {
            forceNewWorkspace = null
            patchSlice(channel, { pendingOpenFile: null })
            const forcedMode = get().modes.find((item) => item.id === get().currentModeId) ?? PRESET_MODES[0]
            sendHost({
              type: 'new-session',
              cwd: workspace,
              tools: forcedMode.tools,
              all: forcedMode.all,
              auto: forcedMode.auto,
              modeId: forcedMode.id,
              modeName: forcedMode.name
            })
            break
          }
          const candidates = event.sessions.filter((item) => item.cwd === workspace)
          const target = current.pendingOpenFile
          const wanted = target && candidates.some((item) => item.file === target) ? target : candidates[0]?.file
          if (wanted) {
            const openMode = get().modes.find((item) => item.id === get().currentModeId) ?? PRESET_MODES[0]
            patchSlice(channel, { sessionLoading: true })
            const openFresh = (): void => {
              sendHost({
                type: 'open-session',
                file: wanted,
                tools: openMode.tools,
                all: openMode.all,
                auto: openMode.auto,
                modeId: openMode.id,
                modeName: openMode.name
              })
            }
            // 宿主上可能已经有别的通道开着这个会话（另一个标签页、切换项目前留下的
            // host）：先认回它，别再为同一个会话文件开第二份 host。
            void findHostChannel(workspace, wanted)
              .then((live) => {
                if (get().active !== workspace) return
                if (get().slices[channel]?.sessionLoading !== true) return
                if ((channelFor(workspace) ?? primaryChannel(workspace)) !== channel) {
                  // 等待期间用户已经切到别的会话：这条通道没人看，但加载态必须撤掉，
                  // 否则之后再点回来会一直停在「加载会话…」，且不会再发 open-session。
                  patchSlice(channel, { sessionLoading: false })
                  return
                }
                if (live && live.channel !== channel) {
                  attachAdoptedChannel(workspace, wanted, live.channel)
                  return
                }
                // 就在本通道上直接 open-session 也安全：同一 host 已开着这个文件时
                // 只会重发快照，不会重建会话。
                openFresh()
              })
              .catch(() => openFresh())
          } else {
            const freshMode = get().modes.find((item) => item.id === get().currentModeId) ?? PRESET_MODES[0]
            sendHost({
              type: 'new-session',
              cwd: workspace,
              tools: freshMode.tools,
              all: freshMode.all,
              auto: freshMode.auto,
              modeId: freshMode.id,
              modeName: freshMode.name
            })
          }
          break
        }
        case 'session': {
          // 会话 -> 通道登记：之后点这个会话时直接切到这条通道，不再重开 host。
          // 一条通道同一时刻只装一个会话，所以登记新会话时要把它之前指过的
          // 会话一并摘掉——分支、导入、归档重开都会让 host 换会话，
          // 留下旧映射就会让用户点回上一会话时误判「已经在这个会话上」。
          if (event.session?.file) {
            const key = sessionKey(workspace, event.session.file)
            set((state) => {
              const sessionChannels: Record<string, string> = {}
              for (const [entryKey, entryChannel] of Object.entries(state.sessionChannels)) {
                if (entryChannel !== channel || entryKey === key) sessionChannels[entryKey] = entryChannel
              }
              if (sessionChannels[key] !== channel) sessionChannels[key] = channel
              const unchanged =
                Object.keys(sessionChannels).length === Object.keys(state.sessionChannels).length &&
                Object.entries(sessionChannels).every(([entryKey, entryChannel]) => state.sessionChannels[entryKey] === entryChannel)
              return unchanged ? {} : { sessionChannels }
            })
          }
          // 新会话落盘后，把「#new」占位的草稿迁移到真实会话键下
          migrateDraftSession(workspace, slice.session, event.session)
          if (event.session && event.session.file && !event.session.draft) {
            const session = event.session
            const known = get().allSessions.some(
              (item) => item.id === session.id || item.file === session.file
            )
            if (!known) {
              // 分支出来的会话还没进过列表：让宿主重新扫一遍，补上标题和时间
              sendHost({ type: 'list-sessions' })
            }
          }
          patchSlice(channel, {
            session: event.session,
            messages: event.messages,
            currentModel: event.model ?? slice.currentModel,
            thinking: event.thinking,
            permission: event.permission ?? slice.permission,
            plan: event.plan ?? null,
            todos: event.todos ?? null,
            contextCheckpoint: event.contextCheckpoint ?? null,
            context: event.context ?? null,
            // 恢复历史会话时用宿主算好的累计用量，否则状态栏要等到下一轮才有数
            sessionTokens: event.usage?.totalTokens ?? 0,
            turns: 0,
            steps: 0,
            tokensPerSec: 0,
            cacheReadTokens: event.usage?.cacheRead ?? 0,
            inputTokens: event.usage?.input ?? 0,
            outputTokens: event.usage?.output ?? 0,
            lastOutputTokens: 0,
            // 运行中的会话重新下发快照时保留本端未决的审批，
            // 否则另一个客户端连入就会把这里的审批清空，等审批的轮次直接卡住
            approvals: event.running === true ? slice.approvals : [],
            // 宿主重发正在运行中的会话快照时，这一轮并没有结束：
            // 按快照带的实况接着显示，别把界面拉回静止状态
            streaming: event.running === true,
            liveText: event.liveText ?? '',
            liveThinking: event.liveThinking ?? '',
            ...(event.running === true && !slice.streaming
              ? { runStartedAt: Date.now(), runStartTokens: slice.sessionTokens, runStartIndex: slice.messages.length }
              : {}),
            pendingOpenFile: null,
            sessionLoading: false,
            // 历史会话用宿主重建的轨迹；轮次序号取轨迹里最大的那个
            trace: event.trace ?? [],
            traceTurn: (event.trace ?? []).reduce((max, item) => Math.max(max, item.turn), 0),
            // 宿主还原会话时会告诉我们这个会话实际用的工具模式，
            // 再用全局默认模式显示就会「标签说全部、实际只有默认工具」
            ...(event.modeId !== undefined || event.modeName !== undefined
              ? { modeId: event.modeId, modeName: event.modeName }
              : {})
          })
          if (event.session.file) {
            workspaceLastSession[workspace] = event.session.file
            if (workspace === get().active) {
              void window.pi.updateSettings({ lastSessionFile: event.session.file })
            }
          }
          if (
            devAutoprompt &&
            workspace === devAutopromptWorkspace &&
            workspace === get().active &&
            !autopromptSent.has(workspace)
          ) {
            autopromptSent.add(workspace)
            const text = devAutoprompt
            setTimeout(() => {
              if (get().active === workspace) get().sendPrompt(text)
            }, 700)
          }
          break
        }
        case 'settings':
          set({
            settings: event.snapshot,
            settingsLoading: false,
            settingsBusy: false,
            installingSource: null,
            removingSource: null,
            settingsError: null
          })
          break
        case 'model-test-result':
          set(state => ({ modelTests: { ...state.modelTests, [JSON.stringify([event.provider, event.id])]: { pending: false, error: event.error } } }))
          break
        case 'package-updates':
          set({
            packageUpdates: event.updates,
            packageUpdateError: event.error ?? null,
            checkingPackageUpdates: false,
            updatingPackage: null
          })
          break
        case 'archived':
          set({ archived: event.sessions, archivedLoading: false })
          break
        case 'settings-error':
          set({
            settingsBusy: false,
            installingSource: null,
            removingSource: null,
            checkingPackageUpdates: false,
            updatingPackage: null,
            settingsError: event.message
          })
          break
        case 'tools':
          patchSlice(channel, {
            activeTools: event.active,
            ...('modeId' in event || 'modeName' in event
              ? { modeId: event.modeId, modeName: event.modeName }
              : {})
          })
          break
        case 'files':
          // 文件面板/补全是全局单实例：只接受当前工作区的事件
          if (workspace !== get().active) break
          set({ files: event.files })
          break
        case 'dir-entries':
          if (workspace !== get().active) break
          set({ dirPath: event.path, dirEntries: event.entries })
          break
        case 'file-preview': {
          // 切项目后旧工作区的读文件响应才回来时，不能覆盖新项目的预览
          if (workspace !== get().active) break
          const key = fileKey(workspace, event.path)
          set((state) => ({
            filePreviews: {
              ...state.filePreviews,
              [key]: {
                path: event.path,
                content: event.content,
                size: event.size,
                truncated: event.truncated,
                binary: event.binary,
                error: event.error
              }
            },
            filePreviewLoading: { ...state.filePreviewLoading, [key]: false }
          }))
          break
        }
        case 'tree-entries':
          // 关键：目录树是全局状态。切项目时旧工作区的 list-tree 可能还在路上，
          // 不校验归属就会把新项目的树覆盖成旧项目的文件列表。
          if (workspace !== get().active) break
          set((state) => ({
            treeEntries: { ...state.treeEntries, [event.path]: event.entries },
            treeLoading: { ...state.treeLoading, [event.path]: false }
          }))
          break
        case 'context-details':
          patchSlice(channel, { contextDetails: event.details })
          break
        case 'session-meta':
          // 草稿会话写盘后先以 session-meta 上报，这里同样迁移侧边栏
          migrateDraftSession(workspace, get().slices[channel]?.session ?? null, event.session)
          patchSlice(channel, { session: event.session })
          // 空白草稿不进侧栏；写盘后的会话才合并进列表
          if (event.session && !event.session.draft) {
            set({ allSessions: mergeSessionMeta(get().allSessions, event.session) })
          }
          break
        case 'run-start':
          updateSlice(channel, (s) => ({
            streaming: true,
            liveText: '',
            liveThinking: '',
            approvals: [],
            turns: s.turns + 1,
            // agent_start 每次 LLM 调用都会触发（工具调用后还会续跑），
            // 所以只在真正开始新一轮时才记起点，否则最终耗时会只剩最后一段
            runStartedAt: s.streaming ? s.runStartedAt : Date.now(),
            runStartTokens: s.streaming ? s.runStartTokens : s.sessionTokens,
            runStartIndex: s.streaming ? s.runStartIndex : s.messages.length,
            lastOutputTokens: 0
          }))
          break
        case 'user-entry':
          updateSlice(channel, (s) => {
            const messages = [...s.messages]
            for (let index = messages.length - 1; index >= 0; index--) {
              const message = messages[index]
              if (message.kind === 'user' && !message.entryId) {
                messages[index] = { ...message, entryId: event.entryId }
                break
              }
            }
            return { messages }
          })
          // 首条消息写入磁盘后草稿才有正式文件，刷新一次把标题换成真实内容
          if (get().slices[channel]?.session?.draft) {
            sendHost({ type: 'list-sessions' })
          }
          break
        case 'text-delta':
          updateSlice(channel, (s) => ({ liveText: s.liveText + event.delta }))
          break
        case 'thinking-delta':
          updateSlice(channel, (s) => ({ liveThinking: s.liveThinking + event.delta }))
          break
        case 'assistant-end': {
          const text = event.text || ''
          const thinking = event.thinking || ''
          if (!text.trim() && !thinking.trim()) {
            patchSlice(channel, { liveText: '', liveThinking: '' })
            break
          }
          updateSlice(channel, (s) => {
            const at = Date.now()
            const itemId = nextId('a')
            let trace = s.trace
            if (thinking.trim()) {
              trace = pushTrace(trace, {
                id: traceId(),
                turn: s.traceTurn,
                kind: 'thinking',
                at,
                label: '思考',
                detail: plainTextForTrace(thinking),
                itemId
              })
            }
            if (text.trim()) {
              trace = pushTrace(trace, {
                id: traceId(),
                turn: s.traceTurn,
                kind: 'assistant',
                at,
                label: '模型回复',
                detail: plainTextForTrace(text),
                tokens: s.lastOutputTokens || undefined,
                itemId
              })
            }
            return {
              messages: [...s.messages, { kind: 'assistant' as const, id: itemId, text, thinking, at }],
              liveText: '',
              liveThinking: '',
              trace
            }
          })
          break
        }
        case 'tool-start':
          updateSlice(channel, (s) => {
            const itemId = nextId('t')
            const subagent = isSubagentTool(event.toolName)
            const info = subagent ? subagentTraceInfo(event.args) : { agent: '', task: '' }
            return {
              steps: s.steps + 1,
              messages: [
                ...s.messages,
                {
                  kind: 'tool' as const,
                  id: itemId,
                  toolCallId: event.toolCallId,
                  toolName: event.toolName,
                  args: event.args,
                  status: 'running' as const,
                  startedAt: event.at,
                  ...(subagent && info.agent ? { subagentAgent: info.agent } : {}),
                  trace: [{ phase: 'start' as const, at: event.at, offsetMs: 0 }]
                }
              ],
              trace: pushTrace(s.trace, {
                id: traceId(),
                turn: s.traceTurn,
                kind: subagent ? 'subagent' : 'tool',
                at: event.at,
                running: true,
                label: subagent ? info.agent || event.toolName : event.toolName,
                detail: subagent ? info.task || summarizeArgs(event.args) : summarizeArgs(event.args),
                ...(subagent && info.agent ? { subagentAgent: info.agent } : {}),
                toolCallId: event.toolCallId,
                itemId
              })
            }
          })
          break
        case 'tool-update':
          updateSlice(channel, (s) => ({
            messages: s.messages.map((item) =>
              item.kind === 'tool' && item.toolCallId === event.toolCallId
                ? {
                    ...item,
                    output: event.text,
                    trace: appendTrace(item, {
                      phase: 'update',
                      at: event.at,
                      offsetMs: Math.max(0, event.at - item.startedAt),
                      bytes: event.bytes
                    })
                  }
                : item
            )
          }))
          break
        case 'tool-end':
          updateSlice(channel, (s) => {
            const run =
              event.subagentRunId && event.subagentAgent
                ? { runId: event.subagentRunId, agent: event.subagentAgent }
                : subagentRunOf(event.output)
            const prev = s.trace.find(
              (item) => item.toolCallId === event.toolCallId && item.running === true
            )
            return {
              messages: s.messages.map((item) =>
                item.kind === 'tool' && item.toolCallId === event.toolCallId
                  ? {
                      ...item,
                      status: 'done' as const,
                      output: event.output,
                      isError: event.isError,
                      durationMs: event.durationMs,
                      diff: event.diff ?? item.diff,
                      ...(run ? { subagentRunId: run.runId, subagentAgent: run.agent } : {}),
                      trace: appendTrace(item, {
                        phase: 'end',
                        at: event.at,
                        offsetMs: Math.max(0, event.at - item.startedAt),
                        detail: event.isError ? '执行失败' : '执行完成'
                      })
                    }
                  : item
              ),
              trace: settleTrace(
                s.trace,
                (item) => item.toolCallId === event.toolCallId && item.running === true,
                {
                  at: event.at,
                  durationMs: event.durationMs,
                  isError: event.isError,
                  detail:
                    prev?.kind === 'subagent' && prev.detail
                      ? prev.detail
                      : summarizeResult(event.output, event.isError),
                  ...(run
                    ? {
                        kind: 'subagent' as const,
                        label: run.agent,
                        subagentRunId: run.runId,
                        subagentAgent: run.agent
                      }
                    : {})
                }
              )
            }
          })
          break
        case 'approval-required': {
          updateSlice(channel, (s) => ({
            approvals: [
              ...s.approvals,
              {
                requestId: event.requestId,
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                args: event.args,
                canAlwaysAllow: event.canAlwaysAllow,
                alwaysLabel: event.alwaysLabel,
                canAllowTool: event.canAllowTool,
                toolAllowLabel: event.toolAllowLabel,
                canAllowWrite: event.canAllowWrite,
                writeAllowLabel: event.writeAllowLabel,
                at: Date.now()
              }
            ]
          }))
          // 审批也是调用轨迹里的一环：等授权多久、结论是什么
          const now = Date.now()
          updateSlice(channel, (s) => ({
            messages: s.messages.map((item) =>
              item.kind === 'tool' && item.toolCallId === event.toolCallId
                ? {
                    ...item,
                    trace: appendTrace(item, {
                      phase: 'approval',
                      at: now,
                      offsetMs: Math.max(0, now - item.startedAt),
                      detail: `等待授权：${event.toolName}`
                    })
                  }
                : item
            )
          }))
          const file = get().slices[channel]?.session?.file ?? null
          if (file) {
            set((state) => ({
              pendingApprovalSessions: { ...state.pendingApprovalSessions, [sessionKey(workspace, file)]: true }
            }))
            // 正看着这个会话时审批卡片就在眼前，否则交给系统通知 + Dock 角标
            if (!isLookingAt(workspace, file)) {
              notifyDesktop({
                kind: 'approval',
                title: get().locale === 'en' ? 'Approval needed' : '等待授权',
                body:
                  get().locale === 'en'
                    ? `${workspaceName(workspace)} · ${event.toolName} needs your confirmation`
                    : `${workspaceName(workspace)} · ${event.toolName} 需要你的确认`,
                workspace,
                sessionFile: file
              })
            }
          }
          if (devAutoApprove) {
            const requestId = event.requestId
            const target = workspace
            setTimeout(() => get().decide(requestId, 'once', target), 1500)
          }
          break
        }
        case 'tool-permission':
          updateSlice(channel, (s) => ({
            messages: s.messages.map((item) =>
              item.kind === 'tool' && item.toolCallId === event.toolCallId
                ? {
                    ...item,
                    trace: appendTrace(item, {
                      phase: event.decision === 'approved' || event.decision === 'auto' || event.decision === 'full' ? 'decision' : 'end',
                      at: event.at,
                      offsetMs: Math.max(0, event.at - item.startedAt),
                      detail:
                        event.detail ??
                        (event.decision === 'auto'
                          ? '自动放行'
                          : event.decision === 'full'
                            ? '完全权限放行'
                            : event.decision === 'approved'
                              ? '用户已允许'
                              : '已拦截')
                    })
                  }
                : item
            )
          }))
          break
        case 'approval-resolved': {
          // 先把 toolCallId 找出来，审批结论要记到对应工具的轨迹上
          const pending = get().slices[channel]?.approvals.find((item) => item.requestId === event.requestId)
          updateSlice(channel, (s) => ({
            approvals: s.approvals.filter((item) => item.requestId !== event.requestId)
          }))
          if (pending?.toolCallId) {
            const now = Date.now()
            const label =
              event.decision === 'deny'
                ? '已拒绝'
                : event.decision === 'always-write'
                  ? '本会话写入工作区放行'
                  : event.decision === 'always-tool'
                    ? '本会话后续都允许'
                    : event.decision === 'always'
                      ? '本会话始终允许'
                      : '已允许一次'
            updateSlice(channel, (s) => ({
              messages: s.messages.map((item) =>
                item.kind === 'tool' && item.toolCallId === pending.toolCallId
                  ? {
                      ...item,
                      trace: appendTrace(item, {
                        phase: 'decision',
                        at: now,
                        offsetMs: Math.max(0, now - item.startedAt),
                        detail: label
                      })
                    }
                  : item
              )
            }))
          }
          const file = get().slices[channel]?.session?.file ?? null
          // 还有别的待审批就不清标记，否则会话会看起来「已处理」
          if (file && (get().slices[channel]?.approvals.length ?? 0) === 0) {
            const key = sessionKey(workspace, file)
            set((state) => {
              if (!state.pendingApprovalSessions[key]) return {}
              const next = { ...state.pendingApprovalSessions }
              delete next[key]
              return { pendingApprovalSessions: next }
            })
          }
          break
        }
        case 'subagents-changed':
          updateSlice(channel, (s) => ({ subagentRevision: s.subagentRevision + 1 }))
          break
        case 'working-state':
          updateSlice(channel, () => ({ plan: event.plan, todos: event.todos }))
          break
        case 'context-checkpoint':
          updateSlice(channel, () => ({ contextCheckpoint: event.checkpoint }))
          break
        case 'run-end':
          if (get().suppressRunEnd) {
            set({ suppressRunEnd: false })
            if (event.aborted) break
          }
          updateSlice(channel, (s) => {
            const now = Date.now()
            const elapsedMs = s.runStartedAt ? now - s.runStartedAt : 0
            const elapsed = elapsedMs / 1000
            const tokensPerSec = elapsed > 0 ? Math.round(s.lastOutputTokens / elapsed) : 0
            const turnTokens = Math.max(0, s.sessionTokens - s.runStartTokens)
            const fileMap = new Map()
            for (const item of s.messages.slice(s.runStartIndex)) {
              if (item.kind !== 'tool' || !item.diff?.path) continue
              const diff = item.diff
              const prev = fileMap.get(diff.path) ?? {
                path: diff.path,
                additions: 0,
                deletions: 0,
                status: diff.status ?? 'modified',
                patch: diff.patch
              }
              prev.additions += diff.additions
              prev.deletions += diff.deletions
              prev.patch = diff.patch
              if (diff.status === 'added') prev.status = 'added'
              fileMap.set(diff.path, prev)
            }
            const leftover = s.liveText.trim()
              ? [
                  {
                    kind: 'assistant' as const,
                    id: nextId('a'),
                    text: s.liveText,
                    thinking: s.liveThinking,
                    at: Date.now()
                  }
                ]
              : []
            return {
              streaming: false,
              liveText: '',
              liveThinking: '',
              approvals: [],
              tokensPerSec,
              messages: [
                ...s.messages,
                ...leftover,
                ...(turnTokens > 0 || elapsedMs > 0
                  ? [
                      {
                        kind: 'turn' as const,
                        id: nextId('turn'),
                        tokens: turnTokens,
                        durationMs: elapsedMs,
                        at: now,
                        entryId: event.entryId,
                        files:
                          Array.isArray(event.files)
                            ? // 宿主已经按忽略规则筛过一遍：空数组就是「这一轮没有变更」，
                              // 不能退回用工具 diff 自己拼，否则被忽略的文件又会被算进来
                              event.files
                            : fileMap.size > 0
                              ? [...fileMap.values()]
                              : undefined
                      }
                    ]
                  : [])
              ]
            }
          })
          // 队列里的下一条：当前一轮正常结束后自动发送。
          // 手动停止（aborted）或编辑消息引发的截断不自动继续，队列留在界面上由用户决定。
          let continued = false
          if (!event.aborted) {
            const next = get().slices[channel]?.queuedPrompts[0]
            if (next) {
              continued = true
              updateSlice(channel, (s) => ({
                queuedPrompts: s.queuedPrompts.filter((item) => item.id !== next.id)
              }))
              dispatchPrompt(workspace, next.text, next.refs, { channel })
            }
          }
          // 一轮结束后刷新会话列表，让新会话立刻出现在侧栏
          sendHost({ type: 'list-sessions' })
          // agent 可能改过文件：刷新已打开文件的预览与目录树，避免看到旧内容
          if (!event.aborted) get().refreshAfterRun(workspace, event.files)
          // 会话跑完：标未读 + 弹通知。正看着这个会话就不用提醒了
          {
            const slice = get().slices[channel]
            const file = slice?.session?.file ?? null
            if (file && !event.aborted && !continued && !isLookingAt(workspace, file)) {
              const reply = lastAssistantNotification(slice?.messages ?? [], slice?.runStartIndex ?? 0)
              get().markSessionUnread(workspace, file)
              notifyDesktop({
                kind: 'run-end',
                title: get().locale === 'en' ? 'Session finished' : '会话已完成',
                body:
                  get().locale === 'en'
                    ? `${workspaceName(workspace)} · ${reply || slice?.session?.name || 'Session finished'}`
                    : `${workspaceName(workspace)} · ${reply || slice?.session?.name || '会话已跑完'}`,
                workspace,
                sessionFile: file
              })
            }
          }
          break
        case 'notice':
          updateSlice(channel, (s) => {
            const at = Date.now()
            const itemId = nextId('n')
            return {
              messages: [...s.messages, { kind: 'notice' as const, id: itemId, level: event.level, text: event.text, at }],
              // 子代理完成、压缩上下文这类提示也算对话里发生的事，进轨迹
              trace: pushTrace(s.trace, {
                id: traceId(),
                turn: s.traceTurn,
                kind: 'notice',
                at,
                label: event.level === 'info' ? '提示' : event.level === 'warn' ? '警告' : '错误',
                detail: plainTextForTrace(event.text),
                isError: event.level === 'error',
                itemId
              })
            }
          })
          break
        case 'extension-ui-request':
          set({ extensionUi: { ...event.request, workspace, channel } })
          break
        case 'auth-flow':
          set({ authFlow: event.flow })
          break
        case 'discovered-models':
          set({
            modelDiscovery: event.ok
              ? { loading: false, models: event.models ?? [], endpoint: event.endpoint }
              : { loading: false, models: null, error: event.error }
          })
          break
        case 'share-result':
          set({ shareResult: event })
          break
        case 'smart-rename': {
          // 会话可能不属于当前项目（侧栏「最近」里改名），以会话自己的 cwd 为准
          const target = get().allSessions.find((item) => item.file === event.file)
          const key = sessionKey(target?.cwd ?? workspace, event.file)
          set((state) => {
            if (!state.renamingSessions[key]) return {}
            const next = { ...state.renamingSessions }
            delete next[key]
            return { renamingSessions: next }
          })
          if (!event.ok) {
            get().showToast(
              event.error || (get().locale === 'en' ? 'Smart rename failed' : '智能重命名失败'),
              'error'
            )
          }
          break
        }
        case 'composer-text':
          if (workspace === get().active) set({ composerDraft: event.text })
          break
        case 'bash-start':
          updateSlice(channel, (s) => ({
            messages: [
              ...s.messages,
              {
                kind: 'bash' as const,
                id: event.id,
                command: event.command,
                output: '',
                excludeFromContext: event.excludeFromContext,
                streaming: true,
                at: event.at
              }
            ],
            trace: pushTrace(s.trace, {
              id: traceId(),
              turn: s.traceTurn,
              kind: 'tool',
              at: event.at,
              label: `! ${event.command}`.slice(0, 120),
              detail: event.excludeFromContext ? '!! 不进入上下文' : '输出会进入上下文',
              running: true,
              itemId: event.id
            })
          }))
          break
        case 'bash-update':
          updateSlice(channel, (s) => ({
            messages: s.messages.map((item) =>
              item.kind === 'bash' && item.id === event.id
                ? { ...item, output: item.output + event.chunk }
                : item
            )
          }))
          break
        case 'bash-end':
          updateSlice(channel, (s) => ({
            messages: s.messages.map((item) =>
              item.kind === 'bash' && item.id === event.id
                ? {
                    ...item,
                    output: event.output,
                    exitCode: event.exitCode,
                    cancelled: event.cancelled,
                    truncated: event.truncated,
                    excludeFromContext: event.excludeFromContext,
                    streaming: false,
                    ...(event.files && event.files.length > 0 ? { files: event.files } : {})
                  }
                : item
            ),
            trace: s.trace.map((entry) =>
              entry.itemId === event.id
                ? {
                    ...entry,
                    running: false,
                    durationMs: Math.max(0, event.at - entry.at),
                    isError: typeof event.exitCode === 'number' && event.exitCode !== 0,
                    detail: `exit ${event.exitCode ?? '?'}`
                  }
                : entry
            )
          }))
          break
        case 'session-tree':
          set({ sessionTree: event.entries, sessionTreeLoading: false })
          break
        case 'export-result':
          updateSlice(channel, (s) => ({
            messages: [
              ...s.messages,
              {
                kind: 'notice' as const,
                id: nextId('n'),
                level: 'info' as const,
                text: `已导出 ${event.format.toUpperCase()}：${event.path}`,
                at: Date.now()
              }
            ]
          }))
          break
        case 'project-trust':
          set({
            projectTrust: {
              cwd: event.cwd,
              hasResources: event.hasResources,
              trusted: event.trusted
            }
          })
          break
        case 'status': {
          const patch: Partial<WsSlice> = {}
          if (event.model) patch.currentModel = event.model
          if (event.thinking) patch.thinking = event.thinking
          if (event.permission) patch.permission = event.permission
          if (event.usage) {
            patch.usage = event.usage
            updateSlice(channel, (s) => ({
              sessionTokens: s.sessionTokens + event.usage!.totalTokens,
              inputTokens: s.inputTokens + event.usage!.input,
              cacheReadTokens: s.cacheReadTokens + event.usage!.cacheRead,
              outputTokens: s.outputTokens + event.usage!.output,
              lastOutputTokens: event.usage!.output
            }))
          }
          if (event.context) patch.context = event.context
          patchSlice(channel, patch)
          break
        }
        case 'compact-result': {
          const state = get()
          const pinned = state.settings?.pinnedContext ?? []
          const redact = state.settings?.compactRedactSecrets ?? true
          const summary = redact ? redactCompactSecrets(event.summary) : event.summary
          const pinnedText = pinned.map((item) => `${item.label}:\n${item.text}`).join('\n\n')
          const customInstructions = [
            summary ? `上一轮压缩摘要：\n${summary}` : '',
            pinnedText ? `必须保留的固定上下文：\n${pinnedText}` : ''
          ]
            .filter(Boolean)
            .join('\n\n')
          if (customInstructions) {
            sendHost({
              type: 'compact',
              strategy: event.strategy,
              customInstructions,
              redactSecrets: false,
              skipResultAugmentation: true
            })
          }
          break
        }
        case 'error': {
          // login-start / mcp-login 在宿主发出 auth-flow 之前就可能失败（供应商不存在等），
          // 此时只有本地占位流程，需要把它标成失败，否则弹窗会一直停在“等待授权”。
          const pendingAuth = get().authFlow
          if (
            pendingAuth &&
            /^(local|mcp)-/.test(pendingAuth.id) &&
            (pendingAuth.phase === 'running' || pendingAuth.phase === 'waiting')
          ) {
            set({
              authFlow: {
                ...pendingAuth,
                phase: 'error',
                prompt: undefined,
                error: event.message
              }
            })
          }
          const failedSlice = get().slices[channel]
          const wasRunning = failedSlice?.streaming === true
          const failedFile = failedSlice?.session?.file ?? null
          set({
            settingsBusy: false,
            installingSource: null,
            removingSource: null,
            treeLoading: {},
            filePreviewLoading: {}
          })
          updateSlice(channel, (s) => ({
            errorText: event.message,
            streaming: false,
            sessionLoading: false,
            // 打开失败后不能继续替这个会话「占位」：认领字段留着，
            // planSessionChannel 会认为这条通道已经在开它，用户再点就不发命令了。
            pendingOpenFile: null,
            ...(s.sessionsLoading ? { sessionsLoading: false, sessionsError: event.message } : {}),
            messages: [
              ...s.messages,
              { kind: 'notice', id: nextId('n'), level: 'error', text: event.message, at: Date.now() }
            ]
          }))
          if (wasRunning && failedFile && !isLookingAt(workspace, failedFile)) {
            notifyDesktop({
              kind: 'failure',
              title: get().locale === 'en' ? 'Run failed' : '运行失败',
              body: `${workspaceName(workspace)} · ${event.message}`,
              workspace,
              sessionFile: failedFile
            })
          }
          break
        }
        default:
          break
      }
  }

  return {
    slices: {},
    activeChannels: {},
    sessionChannels: {},
    channelUsedAt: {},
    active: null,
    allSessions: [],
    sessionsLoaded: false,
    archived: [],
    archivedLoading: false,
    archiveUndo: null,
    unreadSessions: {},
    pendingApprovalSessions: {},
    pinnedSessions: {},
    renamingSessions: {},
    recentWorkspaces: [],
    defaultWorkspace: null,
    scratchWorkspace: null,
    theme: 'system',
    themePreset: 'default',
    locale: 'en',
    notificationsEnabled: true,
    notificationPreferences: { completion: true, approval: true, failure: true },
    devExpandTools: false,
    initialized: false,
    settingsOpen: false,
    settingsTab: 'general',
    settings: null,
    settingsLoading: false,
    settingsBusy: false,
    modelTests: {},
    testModel(provider, id) {
      const workspace = get().active
      if (!workspace) return
      set(state => ({ modelTests: { ...state.modelTests, [JSON.stringify([provider, id])]: { pending: true } } }))
      window.pi.send(workspace, { type: 'test-model', provider, id }, currentChannelFor())
    },
    installingSource: null,
    removingSource: null,
    packageUpdates: [],
    packageUpdateError: null,
    checkingPackageUpdates: false,
    updatingPackage: null,
    settingsError: null,
    modes: DEFAULT_MODES,
    currentModeId: 'auto',
    toolsOpen: false,
    files: [],
    dirPath: '',
    dirEntries: [],
    panels: {},
    terminalTabs: [],
    terminalSeq: 0,
    terminalHeight: DEFAULT_TERMINAL_HEIGHT,
    filePanelWidth: DEFAULT_FILE_PANEL_WIDTH,
    fileOpener: 'system',
    uiFontFamily: '',
    uiFontSize: DEFAULT_FONT_SIZE,
    codeFontFamily: '',
    codeFontSize: DEFAULT_FONT_SIZE,
    sidebarMode: 'grouped' as const,
    sidebarCollapsed: false,
    sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
    mainView: 'chat' as const,
    sessionTree: [],
    sessionTreeLoading: false,
    extensionUi: null,
    authFlow: null,
    shareResult: null,
    toast: null,
    modelDiscovery: { loading: false, models: null },
    projectTrust: null,
    subagentFocusRunId: null,
    artifactsUntrackedOnly: false,
    filePreviews: {},
    filePreviewLoading: {},
    treeEntries: {},
    treeLoading: {},
    treeError: null,
    composerDraft: '',
    composerRefs: [],
    composerDrafts: {},
    composerFocusToken: 0,
    editingMessage: null,
    suppressRunEnd: false,
    sessionTarget: EMPTY_TARGET,

    async init() {
      if (initialized) return
      initialized = true
      const settings: DesktopSettings = await window.pi.getSettings()
      const mobileTheme = isMobileWeb() ? readMobileTheme() : null
      const theme = isMobileWeb() ? (mobileTheme ?? 'system') : settings.theme
      const themePreset = settings.themePreset ?? 'default'
      devAutoprompt = settings.devAutoprompt ?? null
      devAutoApprove = settings.devAutoApprove ?? false
      devAutopromptWorkspace = settings.workspace
      forceNewWorkspace = settings.devFreshSession ? settings.workspace : null
      applyTheme(theme, themePreset)
      // 字体在首帧就把变量铺到 :root，避免先按默认字号渲染再跳一下
      applyFonts({
        uiFontFamily: settings.uiFontFamily ?? '',
        uiFontSize: settings.uiFontSize ?? DEFAULT_FONT_SIZE,
        codeFontFamily: settings.codeFontFamily ?? '',
        codeFontSize: settings.codeFontSize ?? DEFAULT_FONT_SIZE
      })

      const workspace = settings.workspace
      if (workspace && settings.lastSessionFile) {
        workspaceLastSession[workspace] = settings.lastSessionFile
      }
      // 内置草稿目录由主进程创建，路径不落盘，启动时取一次
      const scratch = await window.pi.scratchWorkspace().catch(() => '')
      // 上次存的宽度可能来自更大的窗口，按当前窗口重新钳制，否则一打开就把对话区挤没
      const savedWidth = settings.filePanelWidth ?? DEFAULT_FILE_PANEL_WIDTH
      const sidebar = document.querySelector('.sidebar')?.getBoundingClientRect().width ?? 0
      const maxWidth = Math.max(
        MIN_FILE_PANEL_WIDTH,
        window.innerWidth - sidebar - FILE_PANEL_MIN_CHAT
      )
      set({
        theme,
        themePreset,
        locale: settings.locale ?? 'en',
        notificationsEnabled: settings.notificationsEnabled ?? true,
        notificationPreferences: {
          completion: settings.notificationPreferences?.completion ?? true,
          approval: settings.notificationPreferences?.approval ?? true,
          failure: settings.notificationPreferences?.failure ?? true
        },
        pinnedSessions: Object.fromEntries(
          (settings.pinnedSessions ?? []).map((key) => [key, true as const])
        ),
        devExpandTools: settings.devExpandTools ?? false,
        filePanelWidth: Math.round(Math.min(Math.max(savedWidth, MIN_FILE_PANEL_WIDTH), maxWidth)),
        fileOpener: settings.fileOpener ?? 'system',
        uiFontFamily: settings.uiFontFamily ?? '',
        uiFontSize: settings.uiFontSize ?? DEFAULT_FONT_SIZE,
        codeFontFamily: settings.codeFontFamily ?? '',
        codeFontSize: settings.codeFontSize ?? DEFAULT_FONT_SIZE,
        sidebarMode: settings.sidebarMode ?? 'grouped',
        sidebarCollapsed: isMobileWeb() ? true : (settings.sidebarCollapsed ?? false),
        sidebarWidth: Math.round(
          Math.min(Math.max(settings.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH), MAX_SIDEBAR_WIDTH)
        ),
        terminalHeight: Math.round(
          Math.min(Math.max(settings.terminalHeight ?? DEFAULT_TERMINAL_HEIGHT, MIN_TERMINAL_HEIGHT), MAX_TERMINAL_HEIGHT)
        ),
        modes: [...PRESET_MODES, ...(settings.modes ?? [])],
        // 模式已从界面移除，统一固定使用「自动」
        currentModeId: 'auto',
        recentWorkspaces: settings.recentWorkspaces,
        // 落点必须指向启动时真正打开的项目：旧设置里可能钉在别的目录上，
        // 直接沿用会让用户切过去以后新建的会话仍旧开在旧目录。
        defaultWorkspace: reconcileLanding(settings.defaultWorkspace, scratch || null, workspace),
        scratchWorkspace: scratch || null,
        active: workspace,
        initialized: true,
        // 这两个是纯内存态：上次运行留下的待审批/未读没有意义，
        // 不清掉就会出现「角标有数、点进去却什么都没有」
        unreadSessions: {},
        pendingApprovalSessions: {},
        renamingSessions: {},
        panels: settings.panelStates
          ? Object.fromEntries(
              Object.entries(settings.panelStates).map(([key, panel]) => [
                key,
                {
                  ...panel,
                  // 终端进程不会跨启动恢复，回到文件视图避免打开一个空终端
                  view: panel.view === 'terminal' ? (panel.openFiles.length ? 'files' : 'home') : panel.view,
                  viewTabs: panel.viewTabs ?? [],
                  activeTerminalId: null
                }
              ])
            )
          : {},
        slices: workspace
          ? {
              [workspace]: emptySlice(
                settings.devFreshSession ? null : settings.lastSessionFile,
                // 切片必须记住自己属于哪个工作区：通道键不再等于工作区路径
                workspace
              )
            }
          : {},
        // 主通道沿用工作区路径作为键，单会话行为与旧版完全一致
        activeChannels: workspace ? { [workspace]: workspace } : {},
      })
      document.documentElement.style.setProperty('--sidebar-width', `${get().sidebarWidth}px`)

      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        applyTheme(get().theme, get().themePreset)
      })
      // 窗口变小后，原来的面板宽度可能把对话区挤没，跟着重新钳制一次
      window.addEventListener('resize', () => {
        if (!get().panelState().open) return
        get().setFilePanelWidth(get().filePanelWidth)
      })
      window.pi.onEvent(({ workspace: ws, event, channel }) => get().handleEvent(ws, event, channel))

      for (const step of settings.devSwitchPlan ?? []) {
        setTimeout(() => {
          if (get().active !== step.workspace) void get().switchWorkspace(step.workspace)
        }, step.afterMs)
      }

      if (workspace) {
        // 先尝试认回宿主上仍在跑的通道；接上了就只发 attach-session，
        // 会话继续生成，不会因为刷新被 abort。
        // devFreshSession 是自动化用的「强制新会话」，接管会让它失效。
        const adopted = settings.devFreshSession
          ? false
          : await adoptRunningChannels(workspace, settings.lastSessionFile ?? null)
        if (!adopted) startWorkspace(workspace)
      }
    },

    handleEvent(workspace: string, event: HostEvent, channel?: string) {
      const target = channel ?? primaryChannel(workspace)
      return handleChannelEvent(workspace, target, event)
    },

    async switchWorkspace(workspace) {
      const current = get()
      if (current.active === workspace) return
      // 快速连点多个项目时，只有最后一次切换应该落地
      const seq = ++switchSeq
      ensureSlice(workspace)
      // 先记住当前会话还没发出去的输入，切过去后再取目标会话的草稿
      saveDraft()
      // 默认工作区不属于任何项目，不进入项目列表，侧栏单独一组展示
      const isScratch = workspace === current.scratchWorkspace
      // 已有项目一律不动位置：顺序是用户拖出来的，切过去不该改变它。
      // 新项目追加到末尾，避免把用户排好的顺序整体推移。
      const recent = isScratch
        ? current.recentWorkspaces
        : current.recentWorkspaces.includes(workspace)
          ? current.recentWorkspaces
          : [...current.recentWorkspaces, workspace].slice(-12)
      // 切项目同时把「新建会话的落点」搬过来：落点还钉在上一个项目（或默认
      // 工作区）上时，切过去新建会话又跳回去，看着就像切换没生效。
      const landing = normalizeLanding(workspace, current.scratchWorkspace)
      await window.pi.updateSettings({
        workspace,
        ...(isScratch ? {} : { recentWorkspaces: recent }),
        ...(landing !== current.defaultWorkspace ? { defaultWorkspace: landing } : {})
      })
      // await 期间用户可能又点了别的项目：这次切换已过期，直接放弃
      if (seq !== switchSeq) return
      set({
        active: workspace,
        recentWorkspaces: recent,
        ...(landing !== get().defaultWorkspace ? { defaultWorkspace: landing } : {})
      })
      // 切回一个本页面还没启动过的项目前，先认回宿主上已有的通道：
      // 直接 startWorkspace 会给上次的会话再开一个 host，同一个会话文件被两个
      // 进程各开一份，新 host 不在流式，界面就显示成「会话自己停了」。
      let adopted = false
      try {
        adopted = await adoptRunningChannels(workspace, lastSessionFileFor(workspace), () => seq === switchSeq)
      } catch {
        adopted = false
      }
      if (seq !== switchSeq) return
      const slice = currentSlice()
      if (!adopted && !slice?.booted) {
        patchSlice(currentChannelFor(), { sessionsLoading: true })
        startWorkspace(workspace)
      }
      // 切项目等于换一批会话，轨迹视图也跟着回对话
      set({
        editingMessage: null,
        mainView: 'chat',
        sessionTree: [],
        sessionTreeLoading: false,
        extensionUi: null,
        authFlow: null,
        shareResult: null,
        toast: null,
        projectTrust: null
      })
      restoreDraft(workspace, currentSlice() ?? undefined)
      // 文件预览缓存和目录树属于当前项目：切项目必须清空，否则会残留上一个项目的树。
      // 侧边栏的打开状态与标签按会话保存在 panels 里，不受这里影响。
      const panel = get().panelState()
      const wasPanelOpen = panel.open
      set({
        filePreviews: {},
        filePreviewLoading: {},
        treeEntries: {},
        treeLoading: {},
        treeError: null
      })
      if (wasPanelOpen && panel.view === 'files') get().loadTree('')
    },

    async closeWorkspace(workspace) {
      await window.pi.closeWorkspace(workspace)
      const state = get()
      const recent = state.recentWorkspaces.filter((item) => item !== workspace)
      // 关项目要把它名下所有通道一起丢掉，不能只删同名的那一个
      const slices = { ...state.slices }
      for (const [channel, slice] of Object.entries(slices)) {
        if (slice.workspace === workspace) delete slices[channel]
      }
      const wasActive = state.active === workspace
      const next = recent[0] ?? null
      const prefix = `${workspace}\u0000`
      // 指已关闭通道的指针和会话映射要一起清掉，否则下次点开指向不存在的 host
      const activeChannels = { ...state.activeChannels }
      delete activeChannels[workspace]
      const sessionChannels = Object.fromEntries(
        Object.entries(state.sessionChannels).filter(([, channel]) => slices[channel])
      )
      const channelUsedAt = Object.fromEntries(
        Object.entries(state.channelUsedAt).filter(([channel]) => slices[channel])
      )
      set({
        recentWorkspaces: recent,
        slices,
        activeChannels,
        sessionChannels,
        channelUsedAt,
        // 关掉的项目里未落盘的草稿已经没有对应 host，不能继续挂在侧栏
        allSessions: state.allSessions.filter((item) => !(item.draft && item.cwd === workspace)),
        // 项目关掉后它的终端和侧边栏状态都不再需要保留
        terminalTabs: state.terminalTabs.filter((tab) => tab.workspace !== workspace),
        panels: Object.fromEntries(
          Object.entries(state.panels).filter(([key]) => !key.startsWith(prefix))
        ),
        active: wasActive ? null : state.active
      })
      if (wasActive && next) await get().switchWorkspace(next)
    },

    async chooseWorkspace() {
      const path = await window.pi.pickWorkspace()
      if (!path) return null
      await get().switchWorkspace(path)
      return path
    },

    setRecentWorkspaces(workspaces) {
      // 默认工作区不进项目列表，过滤掉防止拖动逻辑把它带进来
      const scratch = get().scratchWorkspace
      const next = workspaces.filter((item) => item !== scratch).slice(0, 12)
      set({ recentWorkspaces: next })
      void window.pi.updateSettings({ recentWorkspaces: next })
    },

    /** ⌘N / 侧栏「新建会话」：按输入框上方的选择新建 */
    async openNewSession() {
      set({
        editingMessage: null,
        ...(isMobileWeb() ? { sidebarCollapsed: true } : {})
      })
      const ok = await get().applySessionTarget()
      if (ok) {
        // 工作树/新分支只用一次，避免下次误建
        set({ sessionTarget: { ...get().sessionTarget, worktree: false, newBranch: '' } })
      }
    },

    setSessionTarget(patch) {
      set({ sessionTarget: { ...get().sessionTarget, ...patch } })
    },


    /**
     * 按输入框上方的选择创建会话：
     * - 勾了 worktree 且是 git 项目：新建工作树目录并在那里开会话
     * - 选了别的分支：先 checkout 再新建会话
     * - 否则就在目标项目里新建会话
     */
    async applySessionTarget() {
      const { sessionTarget, defaultWorkspace } = get()
      // 落点：切项目时已搬到当前项目；只有默认工作区会被单独钉住
      const workspace = resolveLanding(defaultWorkspace, get().scratchWorkspace, get().active)
      if (!workspace) return false
      // 默认工作区不属于任何项目，没有分支/工作树概念
      const isScratch = workspace === get().scratchWorkspace
      const branchName = isScratch ? '' : (sessionTarget.newBranch.trim() || sessionTarget.branch).trim()

      /** 失败原因直接留在对话里，避免「点了没反应」 */
      const fail = (text: string): false => {
        patchSlice(currentChannelFor(), {
          messages: [
            ...(currentSlice()?.messages ?? []),
            { kind: 'notice', id: nextId('n'), level: 'error', text, at: Date.now() }
          ]
        })
        return false
      }

      if (sessionTarget.worktree) {
        if (!branchName) return fail('请先选择或填写分支名')
        const result = await window.pi.createWorktree({
          repo: workspace,
          branch: branchName,
          existing: !sessionTarget.newBranch.trim()
        })
        if (!result.path) return fail(result.error ?? '创建工作树失败')
        await get().createSession({ workspace: result.path })
        return true
      }

      if (branchName) {
        const info = await window.pi.gitInfo(workspace)
        if (info.repo && branchName !== info.branch) {
          const result = await window.pi.gitCheckout({ repo: workspace, branch: branchName })
          if (!result.ok) return fail(`切换到 ${branchName} 失败：${result.error ?? '未知原因'}`)
        }
      }

      await get().createSession({ workspace })
      return true
    },

    /** 在指定项目里新建会话；项目不同则先切换过去 */
    async createSession({ workspace }) {
      if (isMobileWeb()) set({ sidebarCollapsed: true })
      ensureSlice(workspace)
      const slice = currentSlice()
      const booted = slice?.booted === true
      const hasSessionList = slice?.sessionsLoading === false
      if (get().active !== workspace) await get().switchWorkspace(workspace)
      // switchWorkspace may intentionally yield to a later click. The project
      // plus action is still explicit, so retry this target after that switch
      // settles instead of creating a draft in whichever project won the race.
      if (get().active !== workspace) {
        await get().switchWorkspace(workspace)
        if (get().active !== workspace) return
      }
      // Never send new-session before init and the first session list have
      // completed: an early command can be handled while the host cwd is empty.
      if (!booted || !hasSessionList) {
        pendingNewWorkspace.add(workspace)
        forceNewWorkspace = null
        if (!booted) {
          if (currentSlice()?.sessionsLoading !== true) {
            patchSlice(currentChannelFor(), { sessionsLoading: true })
            startWorkspace(workspace)
          }
        }
        return
      }
      pendingNewWorkspace.delete(workspace)
      get().newSession(workspace)
    },

    newSession(target) {
      const workspace = target ?? get().active
      if (!workspace) return
      // 先把旧会话的输入存到它自己的键下。新建会话本身用 #new 占位，
      // 这里不能把待创建的 #new 草稿当成旧会话存起来。
      const previous = currentSlice()?.session ?? null
      if (previous) saveDraftFor(workspace, previous.file ?? previous.id)
      discardDraftPanel(workspace, previous)
      // 上一个会话如果还是没发过消息的草稿，换会话后就不该继续留在侧栏；
      // 已经发过消息的草稿要等宿主列表替换成正式条目。
      set((state) => ({
        allSessions: state.allSessions.filter(
          (item) => !(item.draft && item.cwd === workspace && (item.messageCount ?? 0) === 0)
        )
      }))
      // 新会话没有轨迹可看，回到对话；顺带把 active 对齐到目标项目，
      // 否则界面顶部还显示上一个项目
      set({
        editingMessage: null,
        mainView: 'chat',
        sessionTree: [],
        extensionUi: null,
        ...(target ? { active: target } : {})
      })
      // 新建会话从空白输入开始；旧会话的草稿已经按会话键存好
      set({ composerDraft: '', composerRefs: [] })
      // 新会话的侧边栏也从空白开始，不继承上一个新会话的标签
      set((state) => {
        const panels = { ...state.panels }
        delete panels[panelKeyOf(workspace, null)]
        return { panels }
      })
      if (!previous) {
        set((state) => {
          const drafts = { ...state.composerDrafts }
          delete drafts[draftKeyOf(workspace, null)]
          return { composerDrafts: drafts }
        })
      }
      const mode = get().modes.find((item) => item.id === get().currentModeId) ?? PRESET_MODES[0]
      // 新建会话单独占一条通道：原来那条可能还在跑，重建 host 会把它打断。
      // 必须先分配通道再重置状态——否则会把正在跑的那个会话清空。
      // 复用条件：这个工作区只有一条通道，且它已经启动、还没有会话。
      // 不能直接看 slices[workspace]——那条键可能已经被别的会话占用。
      const ownedChannels = Object.keys(get().slices).filter(
        (key) => get().slices[key]?.workspace === workspace
      )
      const reusable =
        ownedChannels.length === 1 &&
        get().slices[ownedChannels[0]]?.booted === true &&
        !get().slices[ownedChannels[0]]?.session
      const channel = reusable ? workspace : allocateChannel(workspace)
      // 新通道的 init 是异步的，它自己会拉到模型列表；在那之前先用已有的，
      // 否则新会话的模型芯片会短暂空着，看起来像“没加载模型”。
      const knownModels = get().slices[ownedChannels[0]]?.models ?? []
      const knownModel = get().slices[ownedChannels[0]]?.currentModel ?? null
      patchSlice(channel, {
        session: null,
        // 复用一条空通道开新会话时，旧的认领跟着一起清掉：
        // 留着它这条通道会继续拒绝打开原来那个会话。
        pendingOpenFile: null,
        ...(knownModels.length > 0 && (get().slices[channel]?.models.length ?? 0) === 0
          ? { models: knownModels, currentModel: knownModel }
          : {}),
        messages: [],
        sessionLoading: true,
        approvals: [],
        queuedPrompts: [],
        liveText: '',
        liveThinking: '',
        streaming: false,
        turns: 0,
        steps: 0,
        tokensPerSec: 0,
        sessionTokens: 0,
        cacheReadTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        lastOutputTokens: 0,
        modeId: mode.id,
        modeName: mode.name
      })
      focusChannel(workspace, channel)
      window.pi.send(
        workspace,
        {
          type: 'new-session',
          cwd: workspace,
          tools: mode.tools,
          all: mode.all,
          auto: mode.auto,
          modeId: mode.id,
          modeName: mode.name
        },
        channel
      )
      if (!reusable) pruneChannels(workspace)
      if (isMobileWeb()) set({ sidebarCollapsed: true })
    },

    selectMode(mode) {
      const workspace = get().active
      set({ currentModeId: mode.id })
      void window.pi.updateSettings({ defaultModeId: mode.id })
      if (!workspace) return
      patchSlice(currentChannelFor(), { modeId: mode.id, modeName: mode.name })
      window.pi.send(
        workspace,
        {
          type: 'set-active-tools',
          tools: mode.tools,
          all: mode.all,
          auto: mode.auto,
          modeId: mode.id,
          modeName: mode.name
        },
        currentChannelFor()
      )
    },

    openTools() {
      set({ toolsOpen: true })
      const workspace = get().active
      if (workspace) window.pi.send(workspace, { type: 'settings-snapshot' })
    },

    closeTools() {
      set({ toolsOpen: false })
    },

    setActiveTools(tools) {
      const workspace = get().active
      if (!workspace) return
      // 手动勾选不再对应任何预设模式，标签显示「自定义」
      patchSlice(currentChannelFor(), { activeTools: tools, modeId: undefined, modeName: '自定义' })
      window.pi.send(workspace, { type: 'set-active-tools', tools, modeName: '自定义' }, currentChannelFor())
    },

    saveMode(mode) {
      const custom = get().modes.filter((item) => !PRESET_MODES.some((preset) => preset.id === item.id))
      const exists = custom.some((item) => item.id === mode.id)
      const nextCustom = exists ? custom.map((item) => (item.id === mode.id ? mode : item)) : [...custom, mode]
      set({ modes: [...PRESET_MODES, ...nextCustom] })
      void window.pi.updateSettings({ modes: nextCustom })
    },

    deleteMode(id) {
      const custom = get()
        .modes.filter((item) => !PRESET_MODES.some((preset) => preset.id === item.id))
        .filter((item) => item.id !== id)
      set({ modes: [...PRESET_MODES, ...custom] })
      void window.pi.updateSettings({ modes: custom })
    },

    updateModel(input) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true })
      window.pi.send(workspace, { type: 'update-model', ...input })
    },

    installSkill(source) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true })
      window.pi.send(workspace, { type: 'install-skill', source })
    },

    async openSession(file) {
      const workspace = get().active
      if (!workspace) return false
      const openKey = sessionKey(workspace, file)
      const pendingOpen = openingSessions.get(openKey)
      if (pendingOpen) return pendingOpen
      const intent = openIntents.begin(workspace)
      const task = (async (): Promise<boolean> => {
        // 本页面内存不知道的存活通道（另一个标签页、切换项目前的 host）：
        // 先问宿主有没有已经开着这个会话的通道，有就接回，不再新开第二份 host。
        const local = findSessionChannel(workspace, file, get().slices, get().sessionChannels)
        if (!local) {
          const host = await findHostChannel(workspace, file)
          if (get().active !== workspace) return false
          // await 期间用户又点了别的会话：这次点击已经过期，交给后点的那次落地。
          // 不能拿「当前通道有没有变」判断——先点的那次会因此把后点的顶掉。
          if (!openIntents.isLatest(workspace, intent)) return false
          if (host) {
            const currentNow = currentSlice()?.session ?? null
            saveDraft()
            if (!currentNow || currentNow.draft) discardDraftPanel(workspace, currentNow)
            set({ editingMessage: null, mainView: 'chat', sessionTree: [], extensionUi: null })
            restoreDraftFor(workspace, file)
            attachAdoptedChannel(workspace, file, host.channel)
            rememberThreadUse(openKey)
            if (isMobileWeb()) set({ sidebarCollapsed: true })
            return true
          }
        }
        // 打开会话不再被「当前会话还在跑」挡住：
        // 会话已经挂着通道就直接切过去（它在后台继续跑），没挂才新开一条并行加载。
        const plan = planChannelFor(workspace, file)
        const channel = plan.channel
        const shownChannel = channelFor(workspace) ?? primaryChannel(workspace)
        // 判断「已经在看这个会话」必须同时看「哪条通道」和「通道里是哪个会话」：
        // 分支、导入、归档重开会把同一个 host 换到另一个会话上，映射过期时
        // 只看 file 会误判成已经在看，于是点回旧会话一条命令都不发。
        const current = get().slices[shownChannel]?.session
        const target = get().slices[channel]
        if (!plan.created && channel === shownChannel && channelHoldsSession(target, file)) {
          rememberThreadUse(openKey)
          if (isMobileWeb()) set({ sidebarCollapsed: true })
          return true
        }
        // 换会话前先存当前输入，再恢复目标会话的草稿
        saveDraft()
        // 当前是全新会话占位时，它的侧边栏不能被带进要打开的历史会话
        if (!current || current.draft) discardDraftPanel(workspace, current ?? null)
        if (plan.created) {
          // 打开历史会话意味着放弃空白的新会话草稿；已经发过消息的条目保留
          set((state) => ({
            allSessions: state.allSessions.filter(
              (item) => !(item.draft && item.cwd === workspace && (item.messageCount ?? 0) === 0)
            )
          }))
        }
        // 轨迹是「看这个会话」的临时视图，换会话就回到对话，
        // 否则会拿上一个会话的轨迹页去配新会话的内容
        set({ editingMessage: null, mainView: 'chat', sessionTree: [], extensionUi: null })
        restoreDraftFor(workspace, file)
        focusChannel(workspace, channel)
        // 已在后台跑着的会话不重发 open-session：那会重建 host，把这一轮打断
        if (plan.created) {
          // 会话快照回来之前先认领目标会话：连点同一个会话时 planSessionChannel
          // 靠它认出这条通道已经在开了，不会再分配一条新的 host。
          patchSlice(channel, {
            approvals: [],
            modeId: undefined,
            modeName: undefined,
            pendingOpenFile: file,
            sessionLoading: true,
            queuedPrompts: []
          })
          set((state) => ({
            sessionChannels: { ...state.sessionChannels, [sessionKey(workspace, file)]: channel }
          }))
          const mode = get().modes.find((item) => item.id === get().currentModeId) ?? PRESET_MODES[0]
          window.pi.send(
            workspace,
            {
              type: 'open-session',
              file,
              tools: mode.tools,
              all: mode.all,
              auto: mode.auto,
              modeId: mode.id,
              modeName: mode.name
            },
            channel
          )
        }
        rememberThreadUse(openKey)
        if (plan.created) pruneChannels(workspace)
        if (isMobileWeb()) set({ sidebarCollapsed: true })
        return true
      })()
      openingSessions.set(openKey, task)
      try {
        return await task
      } finally {
        if (openingSessions.get(openKey) === task) openingSessions.delete(openKey)
      }
    },

    async openSessionAndRead(workspace, file) {
      get().clearSessionUnread(workspace, file)
      if (get().active !== workspace) {
        // 别的项目的会话：先切项目，确认这次切换没有被更晚的点击覆盖后再打开
        await get().switchWorkspace(workspace)
        if (get().active !== workspace) return false
      }
      return get().openSession(file)
    },

    markSessionUnread(workspace, file) {
      set((state) => ({
        unreadSessions: { ...state.unreadSessions, [sessionKey(workspace, file)]: true }
      }))
    },

    clearSessionUnread(workspace, file) {
      set((state) => {
        const key = sessionKey(workspace, file)
        if (!state.unreadSessions[key]) return {}
        const next = { ...state.unreadSessions }
        delete next[key]
        return { unreadSessions: next }
      })
    },

    setSessionPinned(workspace, file, pinned) {
      const key = sessionKey(workspace, file)
      const next = { ...get().pinnedSessions }
      if (pinned) next[key] = true
      else delete next[key]
      set({ pinnedSessions: next })
      void window.pi.updateSettings({ pinnedSessions: Object.keys(next).slice(0, 100) })
    },

    sendPrompt(text) {
      const workspace = get().active
      const trimmed = text.trim()
      const refs = get().composerRefs
      if (!workspace) return
      if (!trimmed && refs.length === 0) return
      // pi 的 ! / !! 直接执行 shell，不进入模型；引用块不参与这种命令
      if (refs.length === 0 && /^!!?/.test(trimmed)) {
        const excludeFromContext = trimmed.startsWith('!!')
        const command = trimmed.slice(excludeFromContext ? 2 : 1).trim()
        if (!command) return
        writeDraft('', [])
        get().runBashCommand(command, excludeFromContext)
        return
      }
      // 扩展命令由 pi 直接执行，不会写入用户消息；不要先在本地伪造一条。
      const extensionName = /^\/([^\s]+)/.exec(trimmed)?.[1]
      if (
        refs.length === 0 &&
        extensionName &&
        (get().settings?.customCommands ?? []).some(
          (command) => command.kind === 'extension' && command.name === extensionName
        )
      ) {
        writeDraft('', [])
        window.pi.send(
          workspace,
          { type: 'prompt', promptSeq: ++promptSeq, text: trimmed },
          currentChannelFor()
        )
        return
      }
      const slice = currentSlice()
      if (!slice) return
      const { payload, displayText } = buildPrompt(trimmed, refs)
      const editing = get().editingMessage
      if (editing) {
        const index = slice.messages.findIndex(
          (message) => message.kind === 'user' && message.id === editing.id
        )
        const keep = index >= 0 ? slice.messages.slice(0, index) : slice.messages
        const userItem = {
          kind: 'user' as const,
          id: nextId('u'),
          text: displayText,
          at: Date.now(),
          ...(refs.length > 0 ? { refs } : {})
        }
        updateSlice(currentChannelFor(), (s) => ({
          messages: [...keep, userItem],
          errorText: null,
          streaming: false,
          liveText: '',
          liveThinking: '',
          approvals: [],
          traceTurn: s.traceTurn + 1,
          trace: pushTrace(s.trace, {
            id: traceId(),
            turn: s.traceTurn + 1,
            kind: 'user',
            at: userItem.at,
            label: plainTextForTrace(displayText),
            itemId: userItem.id
          })
        }))
        set({ editingMessage: null })
        writeDraft('', [])
        window.pi.send(
          workspace,
          {
            type: 'prompt',
            promptSeq: ++promptSeq,
            ...payload,
            ...(editing.entryId ? { editEntryId: editing.entryId } : { replaceLast: true })
          },
          currentChannelFor()
        )
        return
      }
      // 运行中按 Enter：先排进消息队列，不打断当前这一轮
      if (slice.streaming) {
        updateSlice(currentChannelFor(), (s) => ({
          queuedPrompts: [
            ...s.queuedPrompts,
            { id: nextId('q'), text: trimmed, refs, at: Date.now() }
          ]
        }))
        writeDraft('', [])
        return
      }
      if (refs.length > 0) writeDraft(get().composerDraft, [])
      dispatchPrompt(workspace, trimmed, refs)
    },

    removeQueuedPrompt(id) {
      const workspace = get().active
      if (!workspace) return
      updateSlice(currentChannelFor(), (s) => ({
        queuedPrompts: s.queuedPrompts.filter((item) => item.id !== id)
      }))
    },

    editQueuedPrompt(id) {
      const workspace = get().active
      if (!workspace) return
      const item = currentSlice()?.queuedPrompts.find((entry) => entry.id === id)
      if (!item) return
      updateSlice(currentChannelFor(), (s) => ({
        queuedPrompts: s.queuedPrompts.filter((entry) => entry.id !== id)
      }))
      writeDraft(item.text, item.refs)
      set({ composerFocusToken: get().composerFocusToken + 1 })
    },

    sendQueuedPromptNow(id) {
      const workspace = get().active
      if (!workspace) return
      const slice = currentSlice()
      const item = slice?.queuedPrompts.find((entry) => entry.id === id)
      if (!item) return
      updateSlice(currentChannelFor(), (s) => ({
        queuedPrompts: s.queuedPrompts.filter((entry) => entry.id !== id)
      }))
      // 运行中立即发送 = 引导，插入当前这一轮；空闲时就是普通发送
      dispatchPrompt(
        workspace,
        item.text,
        item.refs,
        slice?.streaming ? { behavior: 'steer' } : undefined
      )
    },

    listFiles(query) {
      const workspace = get().active
      if (workspace) window.pi.send(workspace, { type: 'list-files', query })
    },

    listDir(path) {
      const workspace = get().active
      if (workspace) window.pi.send(workspace, { type: 'list-dir', path })
    },

    panelKey() {
      const workspace = get().active
      if (!workspace) return ''
      const session = currentSlice()?.session
      return panelKeyOf(workspace, session?.file ?? session?.id)
    },

    panelState() {
      const key = get().panelKey()
      return (key && get().panels[key]) || EMPTY_PANEL
    },

    sessionTerminalTabs() {
      const key = get().panelKey()
      if (!key) return []
      return get().terminalTabs.filter((tab) => tab.owner === key)
    },

    updatePanel(patch) {
      const key = get().panelKey()
      if (!key) return
      get().updatePanelFor(key, patch)
    },

    updatePanelFor(owner, patch) {
      set((state) => {
        const panels = {
          ...state.panels,
          [owner]: { ...(state.panels[owner] ?? EMPTY_PANEL), ...patch }
        }
        persistPanelStates(panels)
        return { panels }
      })
    },

    toggleFilePanel() {
      if (isMobileWeb()) return
      if (isWebRuntime()) {
        const panel = get().panelState()
        if (panel.open) {
          get().closeSidePanel()
          return
        }
        get().updatePanel({ open: true, view: 'files', filesTabOpen: true, activeFile: null })
        if (get().treeEntries[''] === undefined) get().loadTree('')
        return
      }
      const panel = get().panelState()
      if (panel.open) {
        get().closeSidePanel()
        return
      }
      // 重新打开时保留当前会话上次的视图，避免总是回到新建标签页
      if (panel.view === 'terminal') {
        if (!get().sessionTerminalTabs().length) {
          get().openTerminalTab()
          return
        }
        get().updatePanel({ open: true })
        return
      }
      if (panel.view === 'browser') {
        if (!panel.browserTabOpen) {
          get().openBrowser()
          return
        }
        get().updatePanel({ open: true })
        return
      }
      get().updatePanel({ open: true })
      if (panel.view === 'files' && get().treeEntries[''] === undefined) {
        get().loadTree('')
      }
      if (panel.view === 'tree') get().loadSessionTree()
    },

    toggleTerminal() {
      if (isWebRuntime()) return
      const panel = get().panelState()
      if (panel.open && panel.view === 'terminal') {
        get().closeSidePanel()
        return
      }
      get().openSidePanel('terminal')
    },

    openSidePanel(view = 'home') {
      if (isMobileWeb()) return
      if (SIDE_PANEL_MAIN_VIEWS.includes(view as SidePanelMainView)) {
        const panelView = view as SidePanelMainView
        const panel = get().panelState()
        const viewTabs = panel.viewTabs.includes(panelView) ? panel.viewTabs : [...panel.viewTabs, panelView]
        get().updatePanel({ open: true, view: panelView, viewTabs })
        if (panelView === 'tree') get().loadSessionTree()
        return
      }
      // 工作区变更在 Web 端也有 git 接口，不能落进下面的 files 兜底
      if (view === 'review') {
        get().updatePanel({ open: true, view: 'review', reviewTabOpen: true })
        return
      }
      if (isWebRuntime()) {
        get().updatePanel({ open: true, view: 'files', filesTabOpen: true, activeFile: null })
        if (get().treeEntries[''] === undefined) get().loadTree('')
        return
      }
      if (view === 'home') {
        get().updatePanel({ open: true, view: 'home' })
        return
      }
      if (view === 'terminal') {
        if (!get().sessionTerminalTabs().length) {
          get().openTerminalTab()
          return
        }
        get().updatePanel({ open: true, view: 'terminal' })
        return
      }
      if (view === 'browser') {
        get().updatePanel({ open: true, view: 'browser', browserTabOpen: true })
        return
      }
      get().updatePanel({ open: true, view: 'files', filesTabOpen: true, activeFile: null })
      if (get().treeEntries[''] === undefined) get().loadTree('')
    },

    closeSidePanel() {
      get().updatePanel({ open: false })
    },

    setSidePanelView(view) {
      get().openSidePanel(view)
    },

    openTerminalTab() {
      if (isWebRuntime()) return
      const workspace = get().active
      if (!workspace) return
      const state = get()
      const owner = get().panelKey()
      const terminalSeq = state.terminalSeq + 1
      // 标签序号按当前会话内已有终端递增，避免不同会话互相把序号顶高
      const nextNumber =
        state.terminalTabs
          .filter((tab) => tab.owner === owner)
          .reduce((max, tab) => {
            const matched = /^终端 (\d+)$/.exec(tab.label)
            return matched ? Math.max(max, Number(matched[1])) : max
          }, 0) + 1
      const terminal: SidePanelTerminalTab = {
        id: `terminal-tab-${Date.now()}-${terminalSeq}`,
        label: `终端 ${nextNumber}`,
        workspace,
        owner
      }
      set({
        terminalTabs: [...state.terminalTabs, terminal],
        terminalSeq
      })
      get().updatePanel({ open: true, view: 'terminal', activeTerminalId: terminal.id })
    },

    openBrowser(url) {
      if (isWebRuntime()) {
        if (url) void window.pi.openExternal(url)
        return
      }
      const workspace = get().active
      if (!workspace) {
        if (url) void window.pi.openExternal(url)
        return
      }
      get().updatePanel({ open: true, view: 'browser', browserTabOpen: true })
      void window.pi.browserOpen(url)
    },

    activateTerminalTab(id) {
      const tab = get().terminalTabs.find((item) => item.id === id)
      if (!tab) return
      if (tab.owner !== get().panelKey()) return
      get().updatePanel({ open: true, view: 'terminal', activeTerminalId: id })
    },

    closeTerminalTab(id) {
      const state = get()
      const tab = state.terminalTabs.find((item) => item.id === id)
      if (!tab) return
      const siblings = state.terminalTabs.filter((item) => item.owner === tab.owner)
      const index = siblings.findIndex((item) => item.id === id)
      const terminalTabs = state.terminalTabs.filter((item) => item.id !== id)
      set({ terminalTabs })
      const panel = state.panels[tab.owner] ?? EMPTY_PANEL
      if (panel.activeTerminalId !== id) return
      const rest = siblings.filter((item) => item.id !== id)
      const next = rest[index] ?? rest[index - 1] ?? null
      if (next) {
        state.updatePanelFor(tab.owner, { activeTerminalId: next.id, view: 'terminal' })
        return
      }
      const activeFile = panel.openFiles[0] ?? null
      const lastView = panel.viewTabs[panel.viewTabs.length - 1]
      const view =
        activeFile || panel.filesTabOpen
          ? 'files'
          : panel.reviewTabOpen
            ? 'review'
            : panel.browserTabOpen
              ? 'browser'
              : (lastView ?? 'home')
      state.updatePanelFor(tab.owner, { activeTerminalId: null, activeFile, view })
    },

    closeSidePanelTab(tab) {
      const state = get()
      const panel = state.panelState()
      const owner = state.panelKey()
      const tabs: Array<SidePanelTabTarget | { kind: 'terminal'; id: string }> = [
        ...(panel.filesTabOpen ? [{ kind: 'files' as const }] : []),
        ...(panel.reviewTabOpen ? [{ kind: 'review' as const }] : []),
        ...panel.openFiles.map((path) => ({ kind: 'file' as const, path })),
        ...state.sessionTerminalTabs().map((item) => ({ kind: 'terminal' as const, id: item.id })),
        ...(panel.browserTabOpen ? [{ kind: 'browser' as const }] : []),
        ...panel.viewTabs.map((view) => ({ kind: 'view' as const, view }))
      ]
      const index = tabs.findIndex((item) => {
        if (item.kind !== tab.kind) return false
        if (item.kind === 'file' && tab.kind === 'file') return item.path === tab.path
        if (item.kind === 'terminal' && tab.kind === 'terminal') return item.id === tab.id
        if (item.kind === 'view' && tab.kind === 'view') return item.view === tab.view
        return true
      })
      if (index < 0) return

      const isActive = (() => {
        if (tab.kind === 'files') return panel.view === 'files' && !panel.activeFile
        if (tab.kind === 'review') return panel.view === 'review'
        if (tab.kind === 'file') return panel.view === 'files' && panel.activeFile === tab.path
        if (tab.kind === 'terminal') return panel.view === 'terminal' && panel.activeTerminalId === tab.id
        if (tab.kind === 'view') return panel.view === tab.view
        return panel.view === 'browser'
      })()

      const openFiles =
        tab.kind === 'file' ? panel.openFiles.filter((path) => path !== tab.path) : panel.openFiles
      const filePreviews = { ...state.filePreviews }
      const filePreviewLoading = { ...state.filePreviewLoading }
      if (tab.kind === 'file') {
        delete filePreviews[tab.path]
        delete filePreviewLoading[tab.path]
      }

      let filesTabOpen = panel.filesTabOpen
      if (tab.kind === 'files') filesTabOpen = false
      let reviewTabOpen = panel.reviewTabOpen
      if (tab.kind === 'review') reviewTabOpen = false
      let browserTabOpen = panel.browserTabOpen
      if (tab.kind === 'browser') browserTabOpen = false
      let viewTabs = panel.viewTabs
      if (tab.kind === 'view') viewTabs = panel.viewTabs.filter((view) => view !== tab.view)

      let view = panel.view
      let activeFile = panel.activeFile
      let activeTerminalId = panel.activeTerminalId
      if (isActive) {
        const rest = tabs.filter((_, itemIndex) => itemIndex !== index)
        const next = rest[index] ?? rest[index - 1] ?? null
        activeFile = null
        activeTerminalId = null
        if (!next) view = 'home'
        else if (next.kind === 'terminal') {
          view = 'terminal'
          activeTerminalId = next.id
        } else if (next.kind === 'files') {
          view = 'files'
          filesTabOpen = true
        } else if (next.kind === 'review') {
          view = 'review'
          reviewTabOpen = true
        } else if (next.kind === 'browser') {
          view = 'browser'
        } else if (next.kind === 'view') {
          view = next.view
        } else {
          view = 'files'
          activeFile = next.path
        }
      }

      if (tab.kind === 'terminal') {
        set({ terminalTabs: state.terminalTabs.filter((item) => item.id !== tab.id) })
      }

      set({ filePreviews, filePreviewLoading })
      state.updatePanelFor(owner, {
        filesTabOpen,
        reviewTabOpen,
        browserTabOpen,
        activeTerminalId,
        view,
        viewTabs,
        activeFile,
        openFiles
      })
    },

    setTerminalHeight(height, commit) {
      const next = Math.round(Math.min(Math.max(height, MIN_TERMINAL_HEIGHT), MAX_TERMINAL_HEIGHT))
      set({ terminalHeight: next })
      if (commit) void window.pi.updateSettings({ terminalHeight: next })
    },

    setFilePanelWidth(width, commit) {
      // 上限按窗口宽度算：扣掉左侧栏，再至少给对话区留出 FILE_PANEL_MIN_CHAT。
      // 侧栏宽度直接量 DOM：窄窗口下 CSS 会把它从 280 收到 240，硬编码会算错。
      const sidebar = document.querySelector('.sidebar')?.getBoundingClientRect().width ?? 0
      const max = Math.max(
        MIN_FILE_PANEL_WIDTH,
        window.innerWidth - sidebar - FILE_PANEL_MIN_CHAT
      )
      const next = Math.round(Math.min(Math.max(width, MIN_FILE_PANEL_WIDTH), max))
      set({ filePanelWidth: next })
      // 拖动过程中不写盘，松手才持久化
      if (commit) void window.pi.updateSettings({ filePanelWidth: next })
    },

    setFileOpener(opener) {
      set({ fileOpener: opener })
      void window.pi.updateSettings({ fileOpener: opener })
    },

    setUiFont(patch) {
      const state = get()
      const uiFontFamily = patch.family !== undefined ? patch.family : state.uiFontFamily
      const uiFontSize =
        patch.size !== undefined ? normalizeSize(patch.size) : state.uiFontSize
      applyFonts({
        uiFontFamily,
        uiFontSize,
        codeFontFamily: state.codeFontFamily,
        codeFontSize: state.codeFontSize
      })
      set({ uiFontFamily, uiFontSize })
      void window.pi.updateSettings({ uiFontFamily, uiFontSize })
    },

    setCodeFont(patch) {
      const state = get()
      const codeFontFamily = patch.family !== undefined ? patch.family : state.codeFontFamily
      const codeFontSize =
        patch.size !== undefined ? normalizeSize(patch.size) : state.codeFontSize
      applyFonts({
        uiFontFamily: state.uiFontFamily,
        uiFontSize: state.uiFontSize,
        codeFontFamily,
        codeFontSize
      })
      set({ codeFontFamily, codeFontSize })
      void window.pi.updateSettings({ codeFontFamily, codeFontSize })
    },

    setSidebarMode(mode) {
      set({ sidebarMode: mode })
      void window.pi.updateSettings({ sidebarMode: mode })
    },

    setSidebarWidth(width, commit) {
      const next = Math.round(Math.min(Math.max(width, MIN_SIDEBAR_WIDTH), MAX_SIDEBAR_WIDTH))
      document.documentElement.style.setProperty('--sidebar-width', `${next}px`)
      set({ sidebarWidth: next })
      if (commit) void window.pi.updateSettings({ sidebarWidth: next })
    },

    toggleSidebar() {
      const sidebarCollapsed = !get().sidebarCollapsed
      set({ sidebarCollapsed })
      if (!isMobileWeb()) void window.pi.updateSettings({ sidebarCollapsed })
    },

    setMainView(view) {
      if (view === 'usage' || view === 'memory') {
        get().openSettings(view)
        return
      }
      set({
        mainView: view,
        ...(view === 'subagents' ? {} : { subagentFocusRunId: null }),
        ...(view === 'artifacts' ? {} : { artifactsUntrackedOnly: false })
      })
      if (view === 'tree') get().loadSessionTree()
    },

    openArtifacts(options) {
      set({
        mainView: 'artifacts',
        subagentFocusRunId: null,
        artifactsUntrackedOnly: options?.untrackedOnly === true
      })
    },

    setArtifactsUntrackedOnly(value) {
      set({ artifactsUntrackedOnly: value })
    },

    runBashCommand(command, excludeFromContext) {
      const workspace = get().active
      if (!workspace) return
      window.pi.send(workspace, { type: 'run-bash', command, excludeFromContext }, currentChannelFor())
    },

    respondExtensionUi(value) {
      const request = get().extensionUi
      if (!request) return
      // 扩展弹窗属于发起它的那条通道，回答必须发回同一条，否则会落到别的会话
      window.pi.send(
        request.workspace,
        { type: 'extension-ui-response', id: request.id, value },
        request.channel ?? undefined
      )
      set({ extensionUi: null })
    },

    loadSessionTree() {
      const workspace = get().active
      if (!workspace) return
      set({ sessionTreeLoading: true })
      window.pi.send(workspace, { type: 'session-tree' }, currentChannelFor())
    },

    navigateTree(entryId, summarize = true) {
      const workspace = get().active
      if (!workspace) return
      set({ mainView: 'chat', sessionTreeLoading: true })
      window.pi.send(workspace, { type: 'navigate-tree', entryId, summarize }, currentChannelFor())
    },

    exportSession(format) {
      const workspace = get().active
      if (!workspace) return
      window.pi.send(workspace, { type: 'export-session', format }, currentChannelFor())
    },

    async importSession() {
      const workspace = get().active
      if (!workspace) return
      const files = await window.pi.pickRefFiles()
      const file = files.find((item) => item.path && /\.jsonl$/i.test(item.path))
      if (!file?.path) {
        if (files.length > 0) alert(get().locale === 'en' ? 'Pick a .jsonl session file.' : '请选择 .jsonl 会话文件。')
        return
      }
      window.pi.send(workspace, { type: 'import-session', file: file.path })
    },

    setProjectTrust(trusted) {
      const workspace = get().active
      if (!workspace) return
      set((state) => ({ projectTrust: state.projectTrust ? { ...state.projectTrust, trusted } : null }))
      window.pi.send(workspace, { type: 'set-project-trust', trusted }, currentChannelFor())
    },

    startLogin(provider, authType) {
      const workspace = get().active
      if (!workspace) return
      set({
        authFlow: {
          id: `local-${Date.now()}`,
          kind: 'provider',
          target: provider,
          label: provider,
          phase: 'running'
        }
      })
      window.pi.send(workspace, { type: 'login-start', provider, authType }, currentChannelFor())
    },

    respondAuthPrompt(value) {
      const workspace = get().active
      const prompt = get().authFlow?.prompt
      if (!workspace || !prompt) return
      window.pi.send(workspace, { type: 'auth-prompt-response', id: prompt.id, value }, currentChannelFor())
      set((state) =>
        state.authFlow
          ? { authFlow: { ...state.authFlow, phase: 'running', prompt: undefined } }
          : {}
      )
    },

    cancelAuth() {
      const workspace = get().active
      if (!workspace) return
      window.pi.send(workspace, { type: 'auth-cancel' }, currentChannelFor())
      set((state) =>
        state.authFlow ? { authFlow: { ...state.authFlow, phase: 'cancelled', prompt: undefined } } : {}
      )
    },

    dismissAuthFlow() {
      set({ authFlow: null })
    },

    logoutProvider(provider) {
      const workspace = get().active
      if (!workspace) return
      window.pi.send(workspace, { type: 'logout-provider', provider }, currentChannelFor())
    },

    loginMcp(name) {
      const workspace = get().active
      if (!workspace) return
      set({
        authFlow: {
          id: `mcp-${Date.now()}`,
          kind: 'mcp',
          target: name,
          label: name,
          phase: 'running'
        }
      })
      window.pi.send(workspace, { type: 'mcp-login', name }, currentChannelFor())
    },

    logoutMcp(name) {
      const workspace = get().active
      if (!workspace) return
      window.pi.send(workspace, { type: 'mcp-logout', name }, currentChannelFor())
    },

    reconnectMcp(name) {
      const workspace = get().active
      if (!workspace) return
      window.pi.send(workspace, { type: 'mcp-reconnect', name }, currentChannelFor())
    },

    shareSession() {
      const workspace = get().active
      if (!workspace) return
      window.pi.send(workspace, { type: 'share-session' }, currentChannelFor())
    },

    dismissShareResult() {
      set({ shareResult: null })
    },

    openSubagentRun(runId) {
      set({ mainView: 'subagents', subagentFocusRunId: runId })
    },

    openFilePanel(path) {
      if (path && isHtmlPreviewPath(path) && openWebHtmlPreview(path, get().active)) return
      if (isMobileWeb()) return
      const workspace = get().active
      if (!workspace) return
      if (!path) {
        get().updatePanel({ open: true, filesTabOpen: true, activeFile: null, view: 'files' })
        get().setSidePanelView('files')
        if (get().treeEntries[''] === undefined) get().loadTree('')
        else get().refreshTree()
        return
      }
      const key = fileKey(workspace, path)
      const state = get()
      state.updatePanel({
        open: true,
        filesTabOpen: true,
        view: 'files',
        activeFile: key,
        openFiles: [key]
      })
      set({
        filePreviewLoading: state.filePreviews[key]
          ? state.filePreviewLoading
          : { ...state.filePreviewLoading, [key]: true }
      })
      if (!get().filePreviews[key]) {
        window.pi.send(workspace, { type: 'read-file', path })
      }
    },

    closeFilePanel() {
      get().closeSidePanel()
    },

    activateFile(path) {
      const panel = get().panelState()
      get().updatePanel({
        view: 'files',
        activeFile: path,
        openFiles: panel.openFiles.includes(path) ? panel.openFiles : [path]
      })
    },

    closeFile(path) {
      get().closeSidePanelTab({ kind: 'file', path })
    },

    reloadFile(path) {
      const workspace = get().active
      if (!workspace) return
      set((state) => ({ filePreviewLoading: { ...state.filePreviewLoading, [path]: true } }))
      window.pi.send(workspace, { type: 'read-file', path })
    },

    showTree() {
      get().updatePanel({ filesTabOpen: true, view: 'files', activeFile: null })
      if (get().treeEntries[''] === undefined) get().loadTree('')
    },

    setComposerDraft(text) {
      writeDraft(text, get().composerRefs)
    },

    referenceFiles(paths) {
      if (paths.length === 0) return
      const workspace = get().active
      const root = workspace ?? ''
      const existing = get().composerRefs
      const next: ComposerRef[] = []
      for (const path of paths) {
        const relPath =
          root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
        const id = `file:${relPath}`
        if (existing.some((ref) => ref.id === id)) continue
        next.push({ id, kind: 'file', label: basename(relPath), relPath })
      }
      if (next.length === 0) return
      writeDraft(get().composerDraft, [...existing, ...next])
      set({ composerFocusToken: get().composerFocusToken + 1 })
    },

    referenceSubagent(name, label) {
      const id = `subagent:${name}`
      const existing = get().composerRefs
      if (existing.some((ref) => ref.id === id)) return
      writeDraft(get().composerDraft, [
        ...existing,
        { id, kind: 'subagent', label: label || name, subagent: name }
      ])
      set({ composerFocusToken: get().composerFocusToken + 1 })
    },

    addRefFiles(files) {
      if (files.length === 0) return
      const existing = get().composerRefs
      // 没有磁盘路径的引用（剪贴板截图、浏览器里选的文件）每次都算新的一件，
      // 只有真实路径才按路径去重，否则第二张同名截图会被静默丢掉
      const { added } = planRefFiles(existing, files)
      if (added.length === 0) {
        if (files.length > 0) get().showToast('这些文件已经在引用里了')
        return
      }
      writeDraft(get().composerDraft, [...existing, ...added])
      set({ composerFocusToken: get().composerFocusToken + 1 })
    },

    removeRef(id) {
      writeDraft(
        get().composerDraft,
        get().composerRefs.filter((ref) => ref.id !== id)
      )
    },

    clearRefs() {
      if (get().composerRefs.length === 0) return
      writeDraft(get().composerDraft, [])
    },

    async pickRefFiles() {
      const files = await window.pi.pickRefFiles()
      if (files.length > 0) get().addRefFiles(files)
    },

    quoteText(text) {
      const trimmed = String(text ?? '').trim()
      if (!trimmed) return
      const id = `quote:${Date.now()}-${++idCounter}`
      writeDraft(get().composerDraft, [
        ...get().composerRefs,
        {
          id,
          kind: 'quote',
          label: trimmed.length > 40 ? `${trimmed.slice(0, 40)}…` : trimmed,
          quote: trimmed
        }
      ])
      set({ composerFocusToken: get().composerFocusToken + 1 })
    },

    editUserMessage(itemId) {
      const workspace = get().active
      if (!workspace) return
      const slice = currentSlice()
      const item = slice?.messages.find((message) => message.kind === 'user' && message.id === itemId)
      if (!item || item.kind !== 'user') return
      if (slice?.streaming) {
        set({ suppressRunEnd: true })
        get().abort()
        patchSlice(currentChannelFor(), {
          streaming: false,
          liveText: '',
          liveThinking: '',
          approvals: []
        })
      }
      set({
        editingMessage: { id: item.id, text: item.text, entryId: item.entryId },
        composerFocusToken: get().composerFocusToken + 1
      })
      writeDraft(item.text, item.refs ?? [])
    },

    cancelEdit() {
      set({ editingMessage: null })
      writeDraft('', [])
    },

    loadTree(path) {
      const workspace = get().active
      if (!workspace) return
      const target = path ?? ''
      set((state) => ({
        treeLoading: { ...state.treeLoading, [target]: true },
        treeError: null
      }))
      window.pi.send(workspace, { type: 'list-tree', path: target })
    },

    refreshTree() {
      const workspace = get().active
      if (!workspace) return
      const paths = Object.keys(get().treeEntries)
      const targets = paths.length > 0 ? paths : ['']
      set({
        treeLoading: Object.fromEntries(targets.map((path) => [path, true])),
        treeError: null
      })
      for (const path of targets) window.pi.send(workspace, { type: 'list-tree', path })
    },

    /**
     * 一轮对话结束后刷新文件区：
     * 本轮改过的文件重新读取（含新建文件），并把已展开的目录树刷新一遍。
     */
    refreshAfterRun(workspace, files) {
      if (get().active !== workspace) return
      const changed = new Set((files ?? []).map((file) => fileKey(workspace, file.path)))

      // 本轮改动过、且当前正开着的文件：丢掉缓存重新读
      const open = get().panelState().openFiles
      const stale = open.filter((path) => changed.has(path))
      if (stale.length > 0) {
        set((state) => {
          const filePreviews = { ...state.filePreviews }
          for (const path of stale) delete filePreviews[path]
          return {
            filePreviews,
            filePreviewLoading: {
              ...state.filePreviewLoading,
              ...Object.fromEntries(stale.map((path) => [path, true]))
            }
          }
        })
        for (const path of stale) window.pi.send(workspace, { type: 'read-file', path })
      }

      // 目录树只刷新展开过的层级，避免整棵树重拉
      const paths = Object.keys(get().treeEntries)
      if (paths.length === 0) return
      set({
        treeLoading: { ...get().treeLoading, ...Object.fromEntries(paths.map((path) => [path, true])) }
      })
      for (const path of paths) window.pi.send(workspace, { type: 'list-tree', path })
    },

    fetchContextDetails() {
      const workspace = get().active
      if (workspace) window.pi.send(workspace, { type: 'context-details' }, currentChannelFor())
    },

    requestSettings() {
      const workspace = get().active
      if (workspace) window.pi.send(workspace, { type: 'settings-snapshot' })
    },

    retrySessions() {
      const workspace = get().active
      if (!workspace) return
      set({ sessionsLoaded: false })
      patchSlice(currentChannelFor(), { sessionsLoading: true, sessionsError: null })
      window.pi.send(workspace, { type: 'list-sessions' })
    },

    compactSession(options) {
      const workspace = get().active
      if (!workspace) return
      const state = get()
      const redactSecrets = options?.redactSecrets ?? state.settings?.compactRedactSecrets ?? true
      window.pi.send(workspace, {
        type: 'compact',
        strategy: options?.strategy ?? 'balanced',
        customInstructions: options?.customInstructions,
        redactSecrets
      })
    },

    branchSession(entryId) {
      const workspace = get().active
      if (workspace) window.pi.send(workspace, { type: 'branch-session', entryId }, currentChannelFor())
    },

    abort() {
      send({ type: 'abort' })
    },

    focusComposer() {
      set({ mainView: 'chat', composerFocusToken: get().composerFocusToken + 1 })
    },

    decide(requestId, decision, workspace) {
      // 审批属于发起它的工作区，不能跟着“当前激活的工作区”走
      const target = workspace ?? get().active
      if (!target) return
      // 审批也要回到发起它的通道：同项目里另一个会话可能停着同样的工具请求
      const owner = Object.values(get().slices).find((slice) =>
        slice.approvals.some((item) => item.requestId === requestId)
      )
      const channel =
        owner && owner.workspace === target
          ? Object.keys(get().slices).find((key) => get().slices[key] === owner)
          : currentChannelFor()
      window.pi.send(target, { type: 'approval', requestId, decision }, channel)
      updateSlice(target, (s) => ({
        approvals: s.approvals.filter((item) => item.requestId !== requestId)
      }))
    },

    setModel(model) {
      const workspace = get().active
      if (!workspace) return
      patchSlice(currentChannelFor(), { currentModel: model })
      window.pi.send(workspace, { type: 'set-model', provider: model.provider, modelId: model.id }, currentChannelFor())
      // 设置面板里的“当前会话/默认”标记要立刻跟上
      set((state) => ({
        settings: state.settings ? { ...state.settings, currentModel: model } : state.settings
      }))
    },

    cycleModel(direction = 1) {
      const workspace = get().active
      if (!workspace) return
      const slice = currentSlice()
      const list = slice?.models ?? []
      if (list.length < 2) return
      const next = nextModel(list, slice?.currentModel, direction)
      if (next) get().setModel(next)
    },

    setThinking(level) {
      const workspace = get().active
      if (!workspace) return
      patchSlice(currentChannelFor(), { thinking: level })
      window.pi.send(workspace, { type: 'set-thinking', level }, currentChannelFor())
    },

    setPermission(mode) {
      const workspace = get().active
      if (!workspace) return
      patchSlice(currentChannelFor(), { permission: mode })
      window.pi.send(workspace, { type: 'set-permission', mode }, currentChannelFor())
    },

    renameSession(name) {
      const workspace = get().active
      if (!workspace) return
      const slice = currentSlice()
      if (!slice?.session) return
      const trimmed = name.trim()
      updateSlice(currentChannelFor(), (s) => ({
        session: s.session ? { ...s.session, name: trimmed || undefined } : null,
        sessions: s.sessions.map((item) =>
          item.file === s.session?.file ? { ...item, name: trimmed || undefined } : item
        )
      }))
      window.pi.send(workspace, { type: 'set-session-name', name: trimmed }, currentChannelFor())
    },

    renameSessionFile(file, name) {
      const workspace = get().active
      if (!workspace || !file) return
      const trimmed = name.trim()
      set((state) => {
        const update = (item: SessionMeta): SessionMeta => ({ ...item, name: trimmed || undefined })
        return {
          allSessions: state.allSessions.map((item) => (item.file === file ? update(item) : item)),
          slices: Object.fromEntries(
            Object.entries(state.slices).map(([key, slice]) => [
              key,
              {
                ...slice,
                sessions: slice.sessions.map((item) => (item.file === file ? update(item) : item)),
                session:
                  slice.session?.file === file
                    ? { ...slice.session, name: trimmed || undefined }
                    : slice.session
              }
            ])
          )
        }
      })
      window.pi.send(workspace, { type: 'rename-session-file', file, name: trimmed })
    },

    smartRenameSessionFile(file) {
      if (!file) return
      const state = get()
      const target = state.allSessions.find((item) => item.file === file)
      const ownerEntry = Object.entries(state.slices).find(([, slice]) => slice.session?.file === file)
      // 加载态按会话自己的项目记，和侧栏 sessionKey(item.cwd, item.file) 对齐；
      // 命令则优先落回它自己的通道，项目没开着时借当前通道（会话文件在同一个目录下）
      const owner = target?.cwd ?? ownerEntry?.[1].workspace ?? state.active
      if (!owner) return
      const ownerChannel =
        state.sessionChannels[sessionKey(owner, file)] ??
        ownerEntry?.[0] ??
        state.activeChannels[owner]
      const channel = ownerChannel ?? currentChannelFor()
      if (!channel) return
      const key = sessionKey(owner, file)
      if (state.renamingSessions[key]) return
      set((s) => ({ renamingSessions: { ...s.renamingSessions, [key]: true } }))
      window.pi.send(owner, { type: 'smart-rename-session', file }, channel)
      // 兜底：宿主的 host 挂了或被重启，就收不到 smart-rename 事件了，
      // 不清掉加载态的话这个会话会一直转圈
      window.setTimeout(() => {
        if (!get().renamingSessions[key]) return
        set((s) => {
          const next = { ...s.renamingSessions }
          delete next[key]
          return { renamingSessions: next }
        })
        get().showToast(
          get().locale === 'en' ? 'Smart rename timed out' : '智能重命名超时，请稍后再试',
          'error'
        )
      }, SMART_RENAME_CLIENT_TIMEOUT_MS)
    },

    branchSessionFromFile(file) {
      const workspace = get().active
      if (!workspace || !file) return
      window.pi.send(workspace, { type: 'branch-session', file })
    },

    archiveSession(file) {
      const workspace = get().active
      if (!workspace || !file) return
      const target = get().allSessions.find((item) => item.file === file)
      const title = target?.name || target?.firstMessage || '空会话'
      const ownerEntry = Object.entries(get().slices).find(([, slice]) => slice.session?.file === file)
      const owner = target?.cwd ?? ownerEntry?.[0] ?? workspace
      const panelKey = panelKeyOf(owner, file)
      set((state) => ({
        archiveUndo: { file, title, workspace: owner },
        allSessions: state.allSessions.filter((item) => item.file !== file),
        panels: Object.fromEntries(
          Object.entries(state.panels).filter(([key]) => key !== panelKey)
        ),
        terminalTabs: state.terminalTabs.filter((tab) => tab.owner !== panelKey),
        slices: Object.fromEntries(
          Object.entries(state.slices).map(([key, slice]) => [
            key,
            slice.session?.file === file
              ? {
                  ...slice,
                  sessions: slice.sessions.filter((item) => item.file !== file),
                  session: null,
                  messages: [],
                  approvals: [],
                  liveText: '',
                  liveThinking: '',
                  streaming: false,
                  sessionLoading: true
                }
              : { ...slice, sessions: slice.sessions.filter((item) => item.file !== file) }
          ])
        )
      }))
      window.pi.send(owner, { type: 'archive-session', file })
      const current = get().active
      if (current) window.pi.send(current, { type: 'list-archived' })
    },

    undoArchive() {
      const undo = get().archiveUndo
      if (!undo) return
      set({ archiveUndo: null, archivedLoading: true })
      window.pi.send(undo.workspace, { type: 'unarchive-session', file: undo.file })
    },

    dismissArchiveUndo() {
      set({ archiveUndo: null })
    },

    showToast(text, level = 'info') {
      const body = String(text ?? '').trim()
      if (!body) return
      set((state) => ({ toast: { id: (state.toast?.id ?? 0) + 1, text: body, level } }))
    },

    dismissToast() {
      set({ toast: null })
    },

    deleteSessionFile(file) {
      const workspace = get().active
      if (!workspace || !file) return
      const ownerEntry = Object.entries(get().slices).find(([, slice]) => slice.session?.file === file)
      const owner = ownerEntry?.[0] ?? workspace
      const panelKey = panelKeyOf(owner, file)
      set((state) => ({
        allSessions: state.allSessions.filter((item) => item.file !== file),
        panels: Object.fromEntries(
          Object.entries(state.panels).filter(([key]) => key !== panelKey)
        ),
        terminalTabs: state.terminalTabs.filter((tab) => tab.owner !== panelKey),
        slices: Object.fromEntries(
          Object.entries(state.slices).map(([key, slice]) => [
            key,
            slice.session?.file === file
              ? {
                  ...slice,
                  sessions: slice.sessions.filter((item) => item.file !== file),
                  session: null,
                  messages: [],
                  approvals: [],
                  liveText: '',
                  liveThinking: '',
                  streaming: false,
                  sessionLoading: true
                }
              : { ...slice, sessions: slice.sessions.filter((item) => item.file !== file) }
          ])
        )
      }))
      window.pi.send(owner, { type: 'delete-session', file })
    },

    requestArchived() {
      const workspace = get().active
      if (!workspace) return
      set({ archivedLoading: true })
      window.pi.send(workspace, { type: 'list-archived' })
    },

    restoreArchived(file) {
      const workspace = get().active
      if (!workspace || !file) return
      set({ archivedLoading: true })
      window.pi.send(workspace, { type: 'unarchive-session', file })
    },

    deleteArchived(file) {
      const workspace = get().active
      if (!workspace || !file) return
      set({ archivedLoading: true })
      window.pi.send(workspace, { type: 'delete-archived', file })
    },

    deleteArchivedBatch(files) {
      const workspace = get().active
      if (!workspace || files.length === 0) return
      set({ archivedLoading: true })
      window.pi.send(workspace, { type: 'delete-archived-batch', files })
    },

    setTheme(theme) {
      applyTheme(theme, get().themePreset)
      set({ theme })
      if (isMobileWeb()) writeMobileTheme(theme)
      else void window.pi.updateSettings({ theme })
    },

    setThemePreset(themePreset) {
      applyTheme(get().theme, themePreset)
      set({ themePreset })
      void window.pi.updateSettings({ themePreset })
    },

    setLocale(locale) {
      set({ locale })
      void window.pi.updateSettings({ locale })
    },

    setNotificationsEnabled(enabled) {
      set({ notificationsEnabled: enabled })
      void window.pi.updateSettings({ notificationsEnabled: enabled })
    },

    setNotificationPreferences(patch) {
      const notificationPreferences = { ...get().notificationPreferences, ...patch }
      set({ notificationPreferences })
      void window.pi.updateSettings({ notificationPreferences })
    },

    setDefaultModel(model, applyToCurrent = true) {
      const workspace = get().active
      if (!workspace) return
      const defaultModel = { provider: model.provider, modelId: model.id }
      window.pi.send(workspace, { type: 'set-default-model', provider: model.provider, modelId: model.id, applyToCurrent })
      if (applyToCurrent) patchSlice(currentChannelFor(), { currentModel: model })
      set((state) => ({
        settings: state.settings
          ? { ...state.settings, defaultModel, ...(applyToCurrent ? { currentModel: model } : {}) }
          : state.settings
      }))
    },

    openSettings(tab) {
      if (isMobileWeb()) return
      set({
        settingsOpen: true,
        settingsTab: tab ?? get().settingsTab,
        settingsLoading: true,
        settingsError: null,
        archivedLoading: true
      })
      if (tab === 'plugin-manage') get().checkPackageUpdates()
      const workspace = get().active
      if (workspace) {
        window.pi.send(workspace, { type: 'settings-snapshot' })
        window.pi.send(workspace, { type: 'list-archived' })
      } else {
        set({ settingsLoading: false, archivedLoading: false })
      }
    },

    closeSettings() {
      set({ settingsOpen: false })
    },

    refreshSettings() {
      const workspace = get().active
      if (!workspace) return
      set({ settingsLoading: true })
      window.pi.send(workspace, { type: 'settings-snapshot' })
    },

    setMcpEnabled(name, enabled, scope) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsLoading: true })
      window.pi.send(workspace, { type: 'set-mcp-enabled', name, enabled, scope })
    },

    setModelEnabled(provider, modelId, enabled) {
      const workspace = get().active
      if (!workspace) return
      window.pi.send(workspace, { type: 'set-model-enabled', provider, modelId, enabled })
    },

    setProviderEnabled(provider, enabled) {
      const workspace = get().active
      if (!workspace) return
      window.pi.send(workspace, { type: 'set-provider-enabled', provider, enabled })
    },

    setSkillManual(path, manual) {
      const workspace = get().active
      if (!workspace) return
      window.pi.send(workspace, { type: 'set-skill-manual', path, manual })
    },

    addModel(input) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true })
      window.pi.send(workspace, { type: 'add-model', ...input })
    },

    discoverModels(input) {
      const workspace = get().active
      if (!workspace) return
      set({ modelDiscovery: { loading: true, models: null } })
      window.pi.send(workspace, { type: 'discover-models', ...input }, currentChannelFor())
    },

    addProvider(input) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true })
      window.pi.send(workspace, { type: 'add-provider', ...input })
    },

    updateProvider(provider, patch) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true })
      window.pi.send(workspace, { type: 'update-provider', provider, patch })
    },

    removeProvider(provider) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true })
      window.pi.send(workspace, { type: 'remove-provider', provider })
    },

    removeModel(provider, id) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true })
      window.pi.send(workspace, { type: 'remove-model', provider, id })
    },

    addSkill(input) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true })
      window.pi.send(workspace, { type: 'add-skill', ...input })
    },

    addSubagent(input) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true })
      window.pi.send(workspace, { type: 'add-subagent', ...input })
    },

    installPackage(source) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true, installingSource: source, settingsError: null })
      window.pi.send(workspace, { type: 'install-package', source })
    },

    removePackage(source) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true, removingSource: source, settingsError: null })
      window.pi.send(workspace, { type: 'remove-package', source })
    },

    setPackageEnabled(source, enabled) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true, settingsError: null })
      window.pi.send(workspace, { type: 'set-package-enabled', source, enabled })
    },

    checkPackageUpdates() {
      const workspace = get().active
      if (!workspace) return
      set({ checkingPackageUpdates: true, packageUpdateError: null })
      window.pi.send(workspace, { type: 'check-package-updates' })
    },

    updatePackage(source) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true, updatingPackage: source, settingsError: null })
      window.pi.send(workspace, { type: 'update-package', source })
    },

    addMcpServer(payload) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true })
      window.pi.send(workspace, { type: 'add-mcp-server', ...payload })
    },

    removeMcpServer(name, scope) {
      const workspace = get().active
      if (!workspace) return
      set({ settingsBusy: true })
      window.pi.send(workspace, { type: 'remove-mcp-server', name, scope })
    },

    reloadSession() {
      const workspace = get().active
      if (workspace) window.pi.send(workspace, { type: 'reload-session' })
    }
  }
})

/**
 * 按当前显示通道取切片。组件不要直接写 state.slices[state.active]：
 * 一个工作区可以同时挂多条通道，那个键不一定是用户正在看的那条。
 */
export function currentWorkspaceSlice(state: AppState): WsSlice | undefined {
  const workspace = state.active
  if (!workspace) return undefined
  const channel = state.activeChannels[workspace] ?? workspace
  const direct = state.slices[channel]
  if (direct) return direct
  return Object.values(state.slices).find((slice) => slice.workspace === workspace)
}

/**
 * 订阅当前工作区正在显示的那条通道。
 * 一个工作区可以同时挂多条通道（每个会话一条），这里永远只取用户当前看着的那条。
 */
export function useWorkspace(): WsSlice {
  return useAppStore((state) => {
    const workspace = state.active
    if (!workspace) return EMPTY_SLICE
    const channel = state.activeChannels[workspace]
    const slice = channel ? state.slices[channel] : undefined
    if (slice) return slice
    // 没有登记当前通道时退回该工作区的第一条
    const first = Object.entries(state.slices).find(([, item]) => item.workspace === workspace)
    return first?.[1] ?? EMPTY_SLICE
  })
}

/** 当前显示的通道键；给需要按通道发命令的组件用 */
export function useActiveChannel(): string | null {
  return useAppStore((state) => {
    const workspace = state.active
    if (!workspace) return null
    return state.activeChannels[workspace] ?? null
  })
}

export const workspaceName = (workspace: string | null): string => basename(workspace)

/** 会话级状态（未读/待审批）的键：工作区与会话文件组合，避免同名会话串号 */
export const sessionKey = (workspace: string, file: string): string => `${workspace}\u0000${file}`

/** 按 id 或文件合并一条会话元数据，避免草稿落盘后侧栏出现重复条目 */
export function mergeSessionMeta(list: SessionMeta[], incoming: SessionMeta): SessionMeta[] {
  // 草稿会话落盘后 file 从 null 变成真实路径，但 id 不变；
  // 这里同时按 id 和 file 匹配，避免侧栏出现一条草稿加一条正式会话。
  const index = list.findIndex(
    (item) => item.id === incoming.id || (incoming.file !== null && item.file === incoming.file)
  )
  if (index === -1) return sortSessions([incoming, ...list])
  const next = [...list]
  const previous = next[index]
  const merged = { ...previous, ...incoming }
  // 会话一旦落盘，晚到的草稿元数据不能把文件和正式状态覆盖回去
  if (!previous.draft && incoming.draft) {
    merged.file = previous.file
    merged.draft = previous.draft
  } else if (previous.file && !incoming.file) {
    merged.file = previous.file
  }
  next[index] = merged
  return sortSessions(next)
}

/** 侧栏统一按最近修改时间倒序，新会话草稿排在最前 */
function sortSessions(list: SessionMeta[]): SessionMeta[] {
  return [...list].sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0))
}

/** 当前是否正盯着这个会话：窗口有焦点、没隐藏，且停在这个会话上 */
export function isLookingAt(workspace: string, file: string | null): boolean {
  if (!file) return false
  const state = useAppStore.getState()
  if (state.active !== workspace) return false
  if (state.slices[state.activeChannels[workspace] ?? workspace]?.session?.file !== file) return false
  return !document.hidden && document.hasFocus()
}

/** 弹 macOS 原生系统通知；是否打扰由调用方按「当前是否停在这个会话」判断 */
function notifyDesktop(input: NotifyInput): void {
  try {
    const state = useAppStore.getState()
    if (!state.notificationsEnabled) return
    if (input.kind === 'approval' && !state.notificationPreferences.approval) return
    if (input.kind === 'run-end' && !state.notificationPreferences.completion) return
    if (input.kind === 'failure' && !state.notificationPreferences.failure) return
    window.pi.notify(input)
  } catch {
    // 通知失败不该影响主流程
  }
}

/** 展示用的工作区名称：默认工作区用统一叫法，其余用目录名 */
export function workspaceLabel(workspace: string | null, scratch: string | null): string {
  return workspace && workspace === scratch ? '默认工作区' : workspaceName(workspace)
}
