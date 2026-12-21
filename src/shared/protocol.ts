/**
 * Pi Desktop 三端共用协议。
 * 所有消息都是可序列化 JSON，经 Electron IPC（renderer <-> main）和
 * child_process IPC（main <-> agent host）转发，不做二次加工。
 */

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * 工具权限档位：
 * - `ask`：沿用默认策略，bash / edit / write 等敏感工具逐个请求审批
 * - `auto`：先由独立审批模型判断，明确低风险才放行，否则退回人工审批
 * - `full`：不请求审批，Shell 完全放开；文件工具仍保留工作区与受保护目录边界
 */
export type PermissionMode = 'ask' | 'auto' | 'full'

export interface ModelInfo {
  provider: string
  id: string
  name: string
  reasoning: boolean
  contextWindow: number
  maxTokens: number
  thinkingLevels?: string[]
  /** 该 provider 是否已配置凭据 */
  auth?: boolean
  /** 是否出现在模型选择器中（settings.enabledModels） */
  enabled?: boolean
  /** 是否来自 models.json 的显式配置；false 表示 SDK 内置/其他来源 */
  configured?: boolean
}

export interface SkillInfo {
  name: string
  description: string
  path: string
  disableModelInvocation: boolean
}

export interface ExtensionInfo {
  path: string
  /** 扩展说明：优先取首个工具的描述 */
  description?: string
  tools: string[]
  commands: string[]
  hidden?: boolean
}

/** 扩展注册的命令或文件型提示模板，用于输入框 / 命令面板补全 */
export interface CustomCommandInfo {
  name: string
  description?: string
  kind: 'extension' | 'prompt'
  /** 扩展文件或模板文件路径，仅用于展示与排查 */
  source?: string
}

/** 扩展通过 ctx.ui 发起的交互请求；由渲染端弹窗回答 */
export interface ExtensionUiRequest {
  id: string
  kind: 'select' | 'confirm' | 'input' | 'editor'
  title: string
  message?: string
  options?: string[]
  placeholder?: string
  defaultValue?: string
  secret?: boolean
}

export interface SessionTreeEntryInfo {
  id: string
  parentId: string | null
  kind:
    | 'system'
    | 'user'
    | 'assistant'
    | 'tool'
    | 'compaction'
    | 'branch_summary'
    | 'custom'
    | 'custom_message'
    | 'label'
    | 'session_info'
    | 'model_change'
    | 'thinking_level_change'
    | 'usage'
    | 'context_edit'
    | 'other'
  text?: string
  label?: string
  at: number
  /** 是否在当前活动分支上 */
  active: boolean
  /** 是否是当前 leaf */
  current: boolean
  /** 工具结果行的工具名；提问读参数时用来区分 bash / edit / read */
  toolName?: string
  /** 助手消息里的工具调用名；没有正文时用来显示「这一步调用了什么」 */
  tools?: string[]
  /** 工具失败或这一轮出错、被中断 */
  isError?: boolean
  children: SessionTreeEntryInfo[]
}

export interface ContextDetails {
  tokens: number
  contextWindow: number
  percent: number
  systemTokens: number
  toolTokens: number
  messageTokens: number
}

/** 压缩上下文时保留的侧重点；传给 pi SDK 的 compact(customInstructions) */
export type CompactStrategy = 'balanced' | 'decisions' | 'code' | 'recent'

/** 需要在压缩摘要中固定保留的上下文片段 */
export interface PinnedContext {
  id: string
  label: string
  text: string
}

export interface WorkspaceFile {
  path: string
  name: string
}

export interface ToolInfo {
  name: string
  description: string
  source: 'builtin' | 'mcp' | 'subagent' | 'extension' | 'other'
}

export interface ChatMode {
  id: string
  name: string
  description?: string
  /** 空数组 + all=false 表示不使用工具 */
  tools: string[]
  /** true 表示全部工具 */
  all?: boolean
  /** 自动模式：首屏只挂核心工具，其余工具由模型用 find_tools + use_tools 按需激活 */
  auto?: boolean
}

export interface McpServerInfo {
  name: string
  enabled: boolean
  transport: 'stdio' | 'http' | 'unknown'
  source: string
  scope: 'global' | 'project'
  toolCount: number
  description?: string
  /** 这个 HTTP 服务是否配置了 OAuth 客户端参数 */
  oauth?: boolean
}

export interface DirEntry {
  name: string
  path: string
  type: 'dir' | 'file'
}

/** 项目目录的 git 状态（新建会话时用于选分支/工作树） */
export interface GitRepoInfo {
  /** 是否是 git 仓库 */
  repo: boolean
  /** 当前分支名；detached HEAD 时为 null */
  branch: string | null
  /** 本地分支列表 */
  branches: string[]
  /** 仓库根目录 */
  root?: string
  /** 工作区是否是 git 工作树（.git 是文件） */
  worktree?: boolean
  /** 工作区是否有未提交修改 */
  dirty?: boolean
  /** 当前工作区变更文件数 */
  changedFiles?: number
  /** 相对默认上游的 ahead / behind 数量 */
  ahead?: number
  behind?: number
  /** 失败原因（例如 git 不可用） */
  error?: string
}

/** 新建工作树的结果 */
export interface WorktreeResult {
  /** 新工作树的绝对路径；失败时为 null */
  path: string | null
  branch?: string
  error?: string
}

/** 文件内容里可折叠的一段（按语言解析出的方法/函数/类） */
export interface CodeFold {
  /** 折叠块的起始行（1 基） */
  start: number
  /** 折叠块的结束行（1 基，含） */
  end: number
  /** 展示的签名 */
  label: string
  kind: 'function' | 'class' | 'block' | 'import' | 'comment'
}

export interface SubagentProfileInfo {
  name: string
  path: string
  description: string
  model: string
  tools: string[]
  /** 自动模式：工具由子代理自己按需搜索并激活 */
  auto?: boolean
  /** 是否继承父会话已加载的技能 */
  inheritSkills: boolean
  /** 是否继承父会话的项目上下文 */
  inheritProjectContext: boolean
  thinking?: string
  /** 默认以后台任务启动 */
  async: boolean
  promptMode: 'append' | 'replace'
  /** builtin 来自随应用打包的 pi-subagents，只读 */
  scope: 'global' | 'project' | 'builtin'
}

export interface SubagentSettingsInfo {
  profiles: SubagentProfileInfo[]
}

export interface ComputerUsePermissions {
  accessibility: boolean
  screenRecording: boolean
  supported: boolean
}

export interface ComputerUseSettingsInfo {
  /** helper 是否随包提供并在当前平台可用 */
  enabled: boolean
  /** helper 未启动或查询失败时为 null */
  permissions: ComputerUsePermissions | null
  /** 本进程内已允许观察的应用 bundle ID */
  allowedApps: string[]
  /** 系统设置里要授权的 App 名称（helper 是独立 bundle，不是 Pi Desktop 本体） */
  appName?: string
}

export interface SettingsSnapshot {
  cwd: string
  agentDir: string
  models: ModelInfo[]
  /** models.json 里已配置的供应商（含基础地址与凭据状态，不含 apiKey 明文） */
  providers: ProviderInfo[]
  /** 支持 /login 的供应商与可用登录方式 */
  authProviders: AuthProviderInfo[]
  currentModel?: ModelInfo
  defaultModel?: { provider: string; modelId: string }
  /** settings.json 里的 enabledModels；undefined 表示全部启用 */
  enabledModels?: string[]
  skills: SkillInfo[]
  /** 扩展命令与文件型提示模板；输入框和命令面板用它们做补全 */
  customCommands: CustomCommandInfo[]
  skillDiagnostics: string[]
  packages: PackageInfo[]
  extensions: ExtensionInfo[]
  extensionErrors: string[]
  extensionWarnings: string[]
  subagentTools: Array<{ name: string; description: string }>
  subagents: SubagentSettingsInfo
  computerUse?: ComputerUseSettingsInfo
  tools: ToolInfo[]
  activeTools: string[]
  mcpServers: McpServerInfo[]
  mcpErrors: string[]
  paths: Record<string, string>
  pinnedContext?: PinnedContext[]
  compactRedactSecrets?: boolean
}

/** 从供应商模型接口自动发现的模型 */
export interface DiscoveredModelInfo {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
}

export interface ProviderInfo {
  id: string
  /** 供应商标识名；内置 supplier 未提供时为空 */
  name?: string
  api: string
  baseUrl: string
  /** models.json 中是否写入了 apiKey；不回显明文 */
  hasApiKey: boolean
  /** runtime 是否认为该 provider 已配置凭据（models.json 或 auth.json） */
  auth: boolean
  modelCount: number
  /** 该供应商下模型的启用状态：全部启用 / 全部关闭 / 部分启用 */
  enabled: 'on' | 'off' | 'partial'
}

export type AuthType = 'oauth' | 'api_key'

export interface AuthMethodInfo {
  type: AuthType
  label: string
  /** 该方式是否来自订阅账号 */
  subscription?: boolean
}

/** 可登录的供应商及其凭据状态 */
export interface AuthProviderInfo {
  id: string
  name: string
  methods: AuthMethodInfo[]
  configured: boolean
  credentialType?: AuthType
  /** 凭据实际存放位置：auth.json（登录）还是 models.json（手填 apiKey） */
  credentialSource?: 'auth' | 'models' | null
  source?: string
  /** auth.json 里存有凭据，但当前无法解析（例如密钥命令失败） */
  unresolved?: boolean
}

export interface AuthEventInfo {
  type: 'info' | 'auth_url' | 'device_code' | 'progress'
  message?: string
  links?: Array<{ url: string; label?: string }>
  url?: string
  instructions?: string
  userCode?: string
  verificationUri?: string
  openBrowserOnConfirm?: boolean
  copyCodeOnConfirm?: boolean
  intervalSeconds?: number
  expiresInSeconds?: number
}

export interface AuthPromptInfo {
  id: string
  type: 'text' | 'secret' | 'select' | 'manual_code'
  message: string
  placeholder?: string
  options?: Array<{ id: string; label: string; description?: string }>
}

export interface AuthFlowInfo {
  id: string
  kind: 'provider' | 'mcp'
  /** 供应商 id 或 MCP 服务名 */
  target: string
  label: string
  phase: 'running' | 'waiting' | 'success' | 'error' | 'cancelled'
  event?: AuthEventInfo
  prompt?: AuthPromptInfo
  error?: string
}

export interface PackageInfo {
  source: string
  enabled: boolean
}

export interface PackageUpdateInfo {
  source: string
  displayName: string
  type: 'npm' | 'git'
  scope: 'user' | 'project'
}

export interface UsageInfo {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
  cost: number
}

export interface WorkbenchMemory {
  id: string
  scope: 'user' | 'workspace'
  workspace?: string
  content: string
  source?: string
  sourceWorkspace?: string
  updatedAt: number
}
export interface WorkbenchSnapshot {
  memories: WorkbenchMemory[]
  useMemories: boolean
}
export type WorkbenchAction =
  | { type: 'save-memory'; memory: Pick<WorkbenchMemory, 'scope' | 'workspace' | 'content' | 'source' | 'sourceWorkspace'> & { id?: string } }
  | { type: 'delete-memory'; id: string }
  | { type: 'use-memories'; enabled: boolean }
export interface UsageReportRow extends UsageInfo {
  date: string
  provider: string
  model: string
  requests: number
}

export interface ContextInfo {
  tokens: number | null
  contextWindow: number | null
  percent: number | null
}

/** 压缩后保留的结构化工作记忆，不替代原始消息 */
export interface ContextCheckpoint {
  id: string
  previousId?: string
  strategy: 'model' | 'fallback'
  beforeTokens: number
  afterTokens: number
  sourceMessageCount: number
  compactedMessageCount: number
  createdAt: number
  objective: string
  constraints: string[]
  decisions: string[]
  completed: string[]
  pending: string[]
  blockers: string[]
  nextAction: string
  criticalContext?: string[]
}

export interface SessionMeta {
  /** 会话 JSONL 绝对路径；新会话可能暂时为空（尚未落盘） */
  file: string | null
  id: string
  cwd: string
  /** 新会话在首条消息写入磁盘前还没有文件，此时为 true */
  draft?: boolean
  name?: string
  firstMessage?: string
  created?: number
  modified?: number
  messageCount?: number
}

/** 定时任务的重复方式；时间按本机时区计算 */
export type ScheduledTaskSchedule =
  | { kind: 'once'; at: string }
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekly'; days: number[]; hour: number; minute: number }

export type ScheduledTaskStatus = 'active' | 'paused' | 'completed'

export interface ScheduledTaskTarget {
  /** 任务运行的工作区绝对路径 */
  workspace: string
  /** 指定会话文件；null 表示每次新建会话 */
  sessionFile: string | null
}

export interface ScheduledTaskRun {
  id: string
  firedAt: string
  workspace: string
  sessionFile: string | null
  outcome: 'started' | 'failed'
  error?: string
}

export interface ScheduledTaskRecord {
  id: string
  title: string
  instruction: string
  status: ScheduledTaskStatus
  schedule: ScheduledTaskSchedule
  target: ScheduledTaskTarget
  createdAt: string
  updatedAt: string
  nextRunAt?: string
  lastRunAt?: string
  lastError?: string
  runs: ScheduledTaskRun[]
}

export interface CreateScheduledTaskInput {
  title: string
  instruction: string
  schedule: ScheduledTaskSchedule
  target: ScheduledTaskTarget
}

export interface UpdateScheduledTaskInput {
  title?: string
  instruction?: string
  schedule?: ScheduledTaskSchedule
  target?: ScheduledTaskTarget
  status?: ScheduledTaskStatus
}

export interface ScheduledTaskUpdate {
  id: string
  patch: UpdateScheduledTaskInput
}

/** 已归档的会话（从侧栏移出，可在设置里恢复或永久删除） */
export interface ArchivedSession {
  file: string
  id: string
  cwd: string
  name?: string
  firstMessage?: string
  messageCount?: number
  archivedAt: number
}

export interface FilePreview {
  path: string
  content: string | null
  size: number
  truncated: boolean
  binary: boolean
  error?: string
}

/** 主进程读到的引用文件（来自文件选择器或拖拽） */
export interface RefFileData {
  path: string
  name: string
  size: number
  kind: 'image' | 'text' | 'binary'
  mimeType?: string
  /** 图片预览用的 data URL */
  dataUrl?: string
  /** 文本文件内容（超限时为空，error 说明原因） */
  content?: string
  error?: string
}

/** 输入框里引用的一项：项目文件、本机文件、图片、对话片段或子代理 */
export interface ComposerRef {
  id: string
  kind: 'file' | 'image' | 'quote' | 'subagent'
  /** 展示名，文件用文件名 */
  label: string
  /** kind=subagent 时对应的子代理名 */
  subagent?: string
  /** 本机绝对路径（图片与外部文件有值） */
  path?: string
  /** 工作区相对路径；有值时按 @ 引用交给模型自己读 */
  relPath?: string
  /** 引用的对话文本 */
  quote?: string
  /** 图片预览 data URL */
  dataUrl?: string
  mimeType?: string
  /** 外部文本文件内容，发送时内联给模型 */
  content?: string
  size?: number
  error?: string
}

export interface ToolDiff {
  path: string | null
  patch: string
  additions: number
  deletions: number
  status?: 'added' | 'modified'
  truncated?: boolean
  /** 命中了 .gitignore：界面上不作为「变更文件」统计与展示 */
  ignored?: boolean
}

/** Review 面板里的一个变更文件 */
export interface ReviewFile {
  path: string
  /** 相对仓库根目录的路径 */
  relativePath: string
  /**
   * 这个文件所在工作树的绝对路径。
   * 同一仓库的其它工作树（新建 worktree 会话、子代理隔离目录）里的改动
   * 也要出现在「变更」里，读 diff / 暂存都要落到它自己那个工作树上。
   */
  root: string
  /** 该工作树当前分支；主检出之外的条目用它标注来源 */
  branch?: string | null
  /** 索引区状态：M/A/D/R/C/U/? */
  indexStatus: string
  /** 工作区状态：M/A/D/R/C/U/? */
  worktreeStatus: string
  additions: number
  deletions: number
  binary: boolean
  /** 是否有已暂存改动 */
  staged: boolean
  /** 是否有未暂存改动（含未跟踪文件） */
  unstaged: boolean
}

export interface ReviewState {
  repo: boolean
  root: string | null
  branch: string | null
  files: ReviewFile[]
  /** 只统计未暂存 + 已暂存，不把忽略文件算进来 */
  changedFiles: number
  /** 参与汇总的工作树数量（含主检出）；大于 1 时界面提示来源 */
  worktrees?: number
  error?: string
}

export interface ReviewFileDiff {
  path: string
  /** 工作区相对索引区的 diff */
  patch: string
  /** 索引区相对 HEAD 的 diff */
  stagedPatch: string
  additions: number
  deletions: number
  binary: boolean
  /** 这份 diff 来自哪个工作树；主检出时不填 */
  root?: string
  error?: string
}

export interface TurnFile {
  path: string
  additions: number
  deletions: number
  status: 'added' | 'modified'
  patch: string
  /** 命中 .gitignore：仍算产物（会展示在产物面板），但不计入「变更文件」 */
  ignored?: boolean
  /**
   * 文件字节数。来自文件快照的产物（脚本生成的 Excel/PDF）没有 patch，
   * 只有这个数能证明它确实变了——没有 patch 也没有大小的条目是旧版本
   * 留下的误报（只比了 mtime），界面按噪音丢弃。
   */
  size?: number
}

export type PlanStepStatus = 'pending' | 'in_progress' | 'completed'

export interface PlanStep {
  step: string
  status: PlanStepStatus
}

export interface PlanState {
  plan: PlanStep[]
  explanation?: string
  updatedAt: number
}

export type TodoStatus = 'pending' | 'in_progress' | 'completed' | 'blocked' | 'cancelled'

export interface TodoItem {
  id: string
  content: string
  status: TodoStatus
  planStepId?: string
  evidence?: string[]
}

export interface TodoState {
  todos: TodoItem[]
  updatedAt: number
}

/**
 * 一次工具调用的轨迹节点。
 * 只记「发生了什么、什么时候」，具体内容放到 ToolItem 的字段里，
 * 避免同一份输出在状态里存两遍。
 */
export interface ToolTraceEvent {
  /** 阶段：调用发起 / 流式输出 / 等待审批 / 审批结果 / 执行结束 */
  phase: 'start' | 'update' | 'approval' | 'decision' | 'end'
  at: number
  /** 距离调用开始的毫秒数，展示时直接用 */
  offsetMs: number
  /** 该阶段的一句话说明，例如审批决定、错误摘要 */
  detail?: string
  /** 该阶段输出内容的字节数，用来体现「流式增长」 */
  bytes?: number
}

/**
 * 整段对话的轨迹事件。
 * 和 ToolTraceEvent 的区别：这个跨整个会话，用来画时间轴；
 * ToolTraceEvent 只描述单次工具调用内部的阶段。
 */
export interface TraceEvent {
  id: string
  /** 所属轮次（第几轮对话），用于分组 */
  turn: number
  kind:
    | 'user' // 用户消息
    | 'assistant' // 模型回复
    | 'thinking' // 思考过程
    | 'tool' // 工具调用
    | 'subagent' // 子代理委派
    | 'context' // 上下文注入（系统提示变更、技能目录刷新等）
    | 'notice' // 系统提示
  /** 起始时间戳 */
  at: number
  /** 持续时长；进行中时为 undefined */
  durationMs?: number
  /** 仍在进行中 */
  running?: boolean
  /** 主标签，例如工具名、消息摘要 */
  label: string
  /** 副标签，例如参数摘要、结果摘要 */
  detail?: string
  /** 工具调用的成败 */
  isError?: boolean
  /** 关联的 toolCallId，用于跳转定位 */
  toolCallId?: string
  /** 子代理委派对应的 runId，可跳转子代理面板 */
  subagentRunId?: string
  /** 子代理名称 */
  subagentAgent?: string
  /** 关联的 UI 条目 id，点击轨迹可滚到对应消息 */
  itemId?: string
  /** token 用量（模型调用才有） */
  tokens?: number
}

/** 子代理产物列表项：来自 subagent-artifacts/<runId>_<agent>_meta.json */
export interface SubagentRun {
  runId: string
  agent: string
  task: string
  status: 'ok' | 'failed' | 'unknown' | 'running' | 'queued' | 'paused' | 'stopped'
  exitCode: number | null
  model?: string
  startedAt: number
  endedAt: number
  durationMs: number
  /** 直接来自 pi-subagents 的实时状态文件；运行中的条目没有终态产物 */
  state?: string
  live?: boolean
  currentStep?: number
  stepCount?: number
  lastUpdate?: number
  parentRunId?: string
  childCount?: number
  /** 子代理状态文件里的总 token；终态产物则回退到 usage 求和 */
  totalTokens?: number
  usage?: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    cost: number
    turns: number
  }
  changedFiles: string[]
  commandsRun: Array<{ command: string; result: string; summary?: string }>
  residualRisks: string[]
  reviewFindings: string[]
  diffSummary?: string
  manualNotes?: string
  hasTranscript: boolean
}

/** 子代理详情：按需读取，避免列表阶段把大段 transcript 带进内存 */
export interface SubagentRunDetail {
  input: string
  output: string
  transcript: Array<{
    role: string
    at: number
    text: string
    toolCalls?: Array<{ name: string; args: string }>
  }>
}

export interface ToolItem {
  kind: 'tool'
  id: string
  toolCallId: string
  toolName: string
  args: unknown
  output?: string
  isError?: boolean
  status: 'running' | 'done'
  durationMs?: number
  startedAt: number
  diff?: ToolDiff
  /** 调用轨迹：展开时可看到完整执行过程 */
  trace?: ToolTraceEvent[]
  /** 子代理委派：对应的运行 ID 与代理名，用于在会话里直接看子代理结果 */
  subagentRunId?: string
  subagentAgent?: string
}

export interface UserItem {
  kind: 'user'
  id: string
  text: string
  at: number
  /** 会话文件里的 entry id，用于编辑后截断重发 */
  entryId?: string
  /** 这条消息附带的引用（文件/图片/片段），仅用于回显 */
  refs?: ComposerRef[]
}

export interface AssistantItem {
  kind: 'assistant'
  id: string
  text: string
  thinking: string
  at: number
  /** 是否仍在流式输出 */
  streaming?: boolean
}

export interface TurnItem {
  kind: 'turn'
  id: string
  tokens: number
  durationMs: number
  at: number
  /** 该轮结束时的 session entry id，用于从这一轮分支 */
  entryId?: string
  /** 本轮新增/修改的文件 */
  files?: TurnFile[]
}

export interface NoticeItem {
  kind: 'notice'
  id: string
  level: 'info' | 'warn' | 'error'
  text: string
  at: number
}

/** 用户在输入框用 ! / !! 直接执行的 shell 命令 */
export interface BashItem {
  kind: 'bash'
  id: string
  command: string
  output: string
  exitCode?: number
  cancelled?: boolean
  truncated?: boolean
  excludeFromContext?: boolean
  streaming?: boolean
  /** 这条命令新增或改动过的文件，会进产物列表 */
  files?: TurnFile[]
  at: number
}

/** 会话启动时实际注入的上下文（由宿主上报） */
export interface ContextInjection {
  /** 系统提示、AGENTS.md 这类提示词上下文，带正文供 UI 展示 */
  instructions: Array<{ name: string; content: string }>
  skills: string[]
  prompts: string[]
  extensions: string[]
  tools: string[]
}

export type UiItem = UserItem | AssistantItem | ToolItem | TurnItem | NoticeItem | BashItem

/**
 * 审批结论：
 * - once：只放行这一次
 * - always：按收窄后的范围放行（命令前缀 / 单文件 / 相同参数）
 * - always-tool：本会话内该工具的后续调用全部放行
 * - always-write：本会话内所有文件写入都放行（仍限定在工作区内）
 * - deny：拒绝
 */
export type ApprovalDecision = 'once' | 'always' | 'always-tool' | 'always-write' | 'deny'

export interface ApprovalRequest {
  requestId: string
  toolCallId: string
  toolName: string
  args: unknown
  /** 该请求能否收窄成“命令前缀 / 单文件 / 相同参数”的会话内授权 */
  canAlwaysAllow?: boolean
  /** 收窄后的完整按钮文案；不能收窄时为空 */
  alwaysLabel?: string
  /** 该请求能否整类放行：本会话内这个工具的后续调用都不再询问 */
  canAllowTool?: boolean
  /** 整类放行按钮的文案 */
  toolAllowLabel?: string
  /** 该请求能否升级成「本会话内文件写入都不再询问」 */
  canAllowWrite?: boolean
  /** 文件写入放行按钮的文案 */
  writeAllowLabel?: string
  at: number
}

export type HostCommand =
  | { type: 'init'; cwd: string; model?: { provider: string; modelId: string } }
  | {
      type: 'new-session'
      cwd?: string
      tools?: string[]
      all?: boolean
      auto?: boolean
      modeId?: string
      modeName?: string
    }
  | {
      type: 'open-session'
      file: string
      /** 会话自己没有存过工具模式时的兜底：沿用当前模式 */
      tools?: string[]
      all?: boolean
      auto?: boolean
      modeId?: string
      modeName?: string
    }
  | { type: 'list-sessions' }
  /**
   * 认领一条已经在跑的通道：不重建会话，只让它把当前会话快照再发一遍。
   * 刷新页面后用它把新页面的状态接回那条正在生成的通道。
   */
  | { type: 'attach-session' }
  | { type: 'list-models' }
  | {
      type: 'prompt'
      text: string
      /** 每次用户提交递增；用于把异步到达的 user-entry 和 agent_start 配成同一轮 */
      promptSeq?: number
      /** 运行中立即发送：作为引导插入当前这一轮，而不是等当前轮结束 */
      behavior?: 'steer'
      skill?: string
      /** 编辑消息：截断到该用户消息之前再重新发送 */
      editEntryId?: string
      /** 编辑最新一条用户消息（没有 entry id 时使用） */
      replaceLast?: boolean
      /** 附带的本机图片（base64，不含 data: 前缀） */
      images?: Array<{ data: string; mimeType: string }>
      /** 需要内联进消息的外部文本文件 */
      attachments?: Array<{ path: string; name: string; content: string }>
      /** 仅用于回显的引用摘要 */
      refs?: ComposerRef[]
    }
  | { type: 'list-files'; query?: string }
  | { type: 'list-dir'; path?: string }
  | { type: 'read-file'; path: string }
  | { type: 'list-tree'; path?: string }
  | { type: 'context-details' }
  | {
      type: 'compact'
      strategy?: CompactStrategy
      customInstructions?: string
      redactSecrets?: boolean
      /** 内部二次压缩：把脱敏摘要与固定上下文写回后，不再产生新的 compact-result */
      skipResultAugmentation?: boolean
    }
  | { type: 'run-bash'; command: string; excludeFromContext?: boolean }
  | { type: 'extension-ui-response'; id: string; value: string | boolean | null }
  | { type: 'session-tree' }
  | { type: 'navigate-tree'; entryId: string; summarize?: boolean }
  | { type: 'export-session'; format: 'html' | 'jsonl'; path?: string }
  | { type: 'import-session'; file: string }
  | { type: 'share-session' }
  | { type: 'set-project-trust'; trusted: boolean }
  | { type: 'login-start'; provider: string; authType: AuthType }
  | { type: 'auth-prompt-response'; id: string; value: string }
  | { type: 'auth-cancel' }
  | { type: 'logout-provider'; provider: string }
  | { type: 'mcp-login'; name: string; scope?: 'global' | 'project' }
  | { type: 'mcp-logout'; name: string; scope?: 'global' | 'project' }
  | { type: 'mcp-reconnect'; name: string; scope?: 'global' | 'project' }
  | { type: 'abort' }
  | { type: 'set-model'; provider: string; modelId: string }
  | { type: 'set-thinking'; level: ThinkingLevel }
  | { type: 'set-permission'; mode: PermissionMode }
  | { type: 'approval'; requestId: string; decision: ApprovalDecision }
  | { type: 'set-session-name'; name: string }
  | { type: 'settings-snapshot' }
  | { type: 'computer-use-permission'; permission: 'accessibility' | 'screenRecording' }
  | { type: 'computer-use-refresh' }
  | { type: 'computer-use-forget-app'; app: string }
  | { type: 'set-mcp-enabled'; name: string; enabled: boolean; scope: 'global' | 'project' }
  | { type: 'set-model-enabled'; provider: string; modelId: string; enabled: boolean }
  | { type: 'set-provider-enabled'; provider: string; enabled: boolean }
  | { type: 'set-default-model'; provider: string; modelId: string; applyToCurrent?: boolean }
  | { type: 'test-model'; provider: string; id: string }
  | {
      type: 'add-model'
      provider: string
      id: string
      name?: string
      contextWindow?: number
      maxTokens?: number
      reasoning?: boolean
      baseUrl?: string
      api?: string
      apiKey?: string
    }
  | {
      /** 只读探测供应商有哪些模型；不写配置 */
      type: 'discover-models'
      baseUrl: string
      api?: string
      apiKey?: string
    }
  | {
      type: 'add-provider'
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
    }
  | { type: 'add-skill'; name: string; description: string; body: string }
  | {
      type: 'update-provider'
      provider: string
      patch: { api?: string; baseUrl?: string; apiKey?: string }
    }
  | { type: 'remove-provider'; provider: string }
  | { type: 'remove-model'; provider: string; id: string }
  | {
      type: 'add-subagent'
      name: string
      description?: string
      tools?: string[]
      /** 自动模式：子代理自动挂内置工具，扩展工具用 find_tools/use_tools 按需激活 */
      auto?: boolean
      inheritSkills?: boolean
      inheritProjectContext?: boolean
      model?: string
      thinking?: string
      async?: boolean
      prompt?: string
    }
  | {
      type: 'set-active-tools'
      tools: string[]
      all?: boolean
      auto?: boolean
      modeId?: string
      modeName?: string
    }
  | {
      type: 'update-model'
      provider: string
      id: string
      name?: string
      contextWindow?: number
      maxTokens?: number
      reasoning?: boolean
    }
  | { type: 'install-skill'; source: string }
  | { type: 'set-skill-manual'; path: string; manual: boolean }
  | { type: 'install-package'; source: string }
  | { type: 'remove-package'; source: string }
  | { type: 'set-package-enabled'; source: string; enabled: boolean }
  | { type: 'check-package-updates' }
  | { type: 'update-package'; source: string }
  | { type: 'add-mcp-server'; scope: 'global' | 'project'; json: string; name?: string }
  | { type: 'remove-mcp-server'; name: string; scope: 'global' | 'project' }
  | { type: 'reload-session' }
  | { type: 'branch-session'; entryId?: string; file?: string }
  | { type: 'rename-session-file'; file: string; name: string }
  /** 让模型读一遍会话内容，自动起一个标题；结果走 smart-rename 事件 */
  | { type: 'smart-rename-session'; file: string }
  | { type: 'archive-session'; file: string }
  | { type: 'delete-session'; file: string }
  | { type: 'list-archived' }
  | { type: 'unarchive-session'; file: string }
  | { type: 'delete-archived'; file: string }
  | { type: 'delete-archived-batch'; files: string[] }
  | { type: 'shutdown' }

export type HostEvent =
  | { type: 'model-test-result'; provider: string; id: string; error?: string }
  | { type: 'ready'; node: string; mode: 'pi' | 'mock'; pi?: string; cwd: string }
  | {
      type: 'session'
      session: SessionMeta
      messages: UiItem[]
      /** 历史会话的执行轨迹（从消息时间戳重建） */
      trace?: TraceEvent[]
      model?: ModelInfo
      thinking: ThinkingLevel
      context?: ContextInfo
      /** 恢复历史会话时的累计用量，让状态栏直接有数而不是等下一轮 */
      usage?: UsageInfo
      /** 这个会话实际使用的工具模式；自定义选择时 modeId 为空 */
      modeId?: string
      modeName?: string
      /** 这个会话实际使用的工具权限档位 */
      permission?: PermissionMode
      /** 当前执行计划与 Todo，随会话恢复 */
      plan?: PlanState | null
      todos?: TodoState | null
      /** 最近一次上下文压缩得到的结构化工作记忆 */
      contextCheckpoint?: ContextCheckpoint | null
      /** 本次会话启动时实际注入的上下文（AGENTS.md、技能、提示模板、扩展、工具） */
      injection?: ContextInjection
      /** 快照发出时这一轮是否仍在进行：后连入的客户端据此接上实况 */
      running?: boolean
      /** 运行中已经产出的文本与思考 */
      liveText?: string
      liveThinking?: string
    }
  | { type: 'session-meta'; session: SessionMeta }
  | { type: 'sessions'; sessions: SessionMeta[] }
  | { type: 'models'; models: ModelInfo[]; current?: ModelInfo }
  | {
      type: 'discovered-models'
      ok: boolean
      models?: DiscoveredModelInfo[]
      /** 实际请求的地址，失败时用来判断是不是地址拼错了 */
      endpoint?: string
      error?: string
    }
  | { type: 'run-start'; startsRun?: boolean; promptSeq?: number; text?: string }
  | { type: 'run-end'; aborted: boolean; entryId?: string; files?: TurnFile[] }
  | { type: 'user-entry'; entryId: string; promptSeq?: number; startsRun?: boolean; text?: string }
  | { type: 'text-delta'; delta: string }
  | { type: 'thinking-delta'; delta: string }
  | { type: 'assistant-end'; text: string; thinking: string }
  | { type: 'tool-start'; toolCallId: string; toolName: string; args: unknown; at: number }
  | { type: 'tool-update'; toolCallId: string; text: string; bytes: number; at: number }
  | {
      type: 'tool-end'
      toolCallId: string
      toolName: string
      output: string
      isError: boolean
      durationMs?: number
      diff?: ToolDiff
      /** 子代理工具异步返回的运行 ID，用于直接对上子代理面板 */
      subagentRunId?: string
      subagentAgent?: string
      at: number
    }
  | ({ type: 'approval-required' } & Omit<ApprovalRequest, 'at'>)
  | { type: 'approval-resolved'; requestId: string; decision: ApprovalDecision }
  | { type: 'working-state'; plan: PlanState | null; todos: TodoState | null }
  | { type: 'context-checkpoint'; checkpoint: ContextCheckpoint | null }
  | { type: 'subagents-changed'; runId?: string; state?: string }
  | {
      type: 'tool-permission'
      toolCallId: string
      toolName: string
      decision: 'auto' | 'approved' | 'full' | 'blocked'
      detail?: string
      at: number
    }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; text: string }
  | { type: 'extension-ui-request'; request: ExtensionUiRequest }
  | { type: 'composer-text'; text: string }
  | { type: 'bash-start'; id: string; command: string; excludeFromContext?: boolean; at: number }
  | { type: 'bash-update'; id: string; chunk: string }
  | {
      type: 'bash-end'
      id: string
      output: string
      exitCode?: number
      cancelled?: boolean
      truncated?: boolean
      excludeFromContext?: boolean
      /** 这条命令新增或改动过的文件，用于产物列表（Excel/PDF 等脚本产物） */
      files?: TurnFile[]
      at: number
    }
  | { type: 'session-tree'; entries: SessionTreeEntryInfo[] }
  | {
      type: 'export-result'
      format: 'html' | 'jsonl'
      path: string
    }
  | {
      type: 'project-trust'
      cwd: string
      hasResources: boolean
      trusted: boolean
    }
  | { type: 'auth-flow'; flow: AuthFlowInfo }
  | {
      /** 智能重命名的结果：成功带 name，失败带 error，两者都没有表示没有活会话 */
      type: 'smart-rename'
      file: string
      ok: boolean
      name?: string
      error?: string
    }
  | {
      type: 'share-result'
      ok: boolean
      destination?: 'radius' | 'gist'
      url?: string
      error?: string
    }
  | { type: 'settings'; snapshot: SettingsSnapshot }
  | { type: 'package-updates'; updates: PackageUpdateInfo[]; error?: string }
  | { type: 'archived'; sessions: ArchivedSession[] }
  | { type: 'settings-error'; message: string }
  | { type: 'tools'; active: string[]; modeId?: string; modeName?: string }
  | { type: 'files'; files: WorkspaceFile[] }
  | { type: 'dir-entries'; path: string; entries: DirEntry[] }
  | ({ type: 'file-preview' } & FilePreview)
  | { type: 'tree-entries'; path: string; entries: DirEntry[] }
  | { type: 'context-details'; details: ContextDetails }
  | {
      type: 'compact-result'
      strategy: CompactStrategy
      tokensBefore: number
      estimatedTokensAfter?: number
      summary: string
    }
  | {
      type: 'status'
      model?: ModelInfo
      thinking?: ThinkingLevel
      permission?: PermissionMode
      usage?: UsageInfo
      context?: ContextInfo
    }
  | { type: 'error'; message: string }

/**
 * 带通道标识的 IPC 信封。
 * 通道 = 一个 agent host 进程，进程内只跑一个会话；同一个工作区可以同时挂多条通道，
 * 所以「工作区」和「通道」必须分开传：workspace 用于校验与文件归属，channel 用于路由。
 */
export interface CommandEnvelope {
  workspace: string
  /** 缺省时等同于 workspace（兼容旧客户端与自动化脚本） */
  channel?: string
  command: HostCommand
}

export interface HostEnvelope {
  workspace: string
  /** 事件来自哪条通道；缺省时等同于 workspace */
  channel?: string
  event: HostEvent
}

/**
 * 一条存活的通道：一个 host 进程正装着某个会话。
 *
 * 刷新页面后渲染层的内存状态全丢了，但宿主侧的 host 进程还在跑。
 * 页面凭这份清单把「我以为的会话」重新对回「服务器上真在跑的那条通道」，
 * 否则同一个会话文件会被两个 host 各开一份：旧的那份继续跑，
 * 新的那份没有流式，界面就显示成「回复停住、会话空闲」。
 */
export interface RunningChannel {
  channel: string
  workspace: string
  /** 这条通道当前装着的会话文件；还没落盘的草稿为 null */
  sessionFile: string | null
  /** 这一轮是否正在跑 */
  streaming: boolean
}

/** preload 暴露给 renderer 的 API */
export interface PiBridge {
  workbench(): Promise<WorkbenchSnapshot>
  updateWorkbench(action: WorkbenchAction): Promise<WorkbenchSnapshot>
  usageReport(days: number): Promise<UsageReportRow[]>
  /** 当前渲染宿主：Electron 桌面窗口或手机浏览器 */
  runtime: 'desktop' | 'web'
  send(workspace: string, command: HostCommand, channel?: string): void
  onEvent(listener: (envelope: HostEnvelope) => void): () => void
  terminalStart(input: { workspace: string; cols: number; rows: number }): Promise<string>
  terminalWrite(id: string, data: string): void
  terminalResize(id: string, cols: number, rows: number): void
  terminalStop(id: string): void
  onTerminalData(listener: (input: { id: string; data: string }) => void): () => void
  onTerminalExit(listener: (input: { id: string; code: number }) => void): () => void
  pickWorkspace(): Promise<string | null>
  closeWorkspace(workspace: string): Promise<void>
  /** 关掉一条会话通道（一个会话的 host 进程），不影响同项目其他会话 */
  closeChannel(channel: string): Promise<void>
  /**
   * 宿主上仍存活的通道清单。
   * 刷新页面后渲染层靠它认回原来那条通道，不必为同一个会话再开一个 host。
   */
  listChannels(): Promise<RunningChannel[]>
  openPath(path: string): Promise<string | null>
  showInFolder(path: string): Promise<string | null>
  /** 选一个本地目录：只返回路径，不会注册成工作区 */
  pickDirectory(): Promise<string | null>
  /** 本机可用字体族名，用于字体选择器 */
  listSystemFonts(): Promise<string[]>
  /** 可选的「用其他应用打开」目标，只含本机已安装的 */
  listOpeners(): Promise<OpenerOption[]>
  /** 选择本机文件（支持图片），返回可直接引用的数据 */
  pickRefFiles(): Promise<RefFileData[]>
  /** 读取拖入或粘贴的本机文件 */
  readRefFiles(paths: string[]): Promise<RefFileData[]>
  /** 从剪贴板读取全部图片（截图粘贴，可一次粘贴多张） */
  readClipboardImages(): Promise<RefFileData[]>
  /**
   * 拖入的 File 对应的磁盘路径。
   * Electron 从 32 起不再给 File 挂 path 属性，只能让主进程侧用 webUtils 换；
   * 浏览器运行时没有本地路径，返回空串。
   */
  pathForFile(file: File): string
  /** 读取项目目录的 git 状态：是否仓库、当前分支、本地分支 */
  gitInfo(path: string): Promise<GitRepoInfo>
  /** 为项目创建 git 工作树，返回新目录 */
  createWorktree(input: {
    repo: string
    branch: string
    /** true 表示基于现有分支新建工作树，false 表示新建分支 */
    existing: boolean
    /** 新工作树目录；留空由主进程生成 */
    target?: string
  }): Promise<WorktreeResult>
  /** 在当前项目里切换分支（会执行 git checkout） */
  gitCheckout(input: { repo: string; branch: string }): Promise<{ ok: boolean; error?: string }>
  /** 读取工作区变更：文件列表、暂存状态与 unified diff */
  gitReview(path: string): Promise<ReviewState>
  /** 读取单个变更文件的 diff（按需加载，避免大仓库一次拉全部补丁） */
  gitReviewFile(input: {
    repo: string
    path: string
    staged: boolean
    unstaged: boolean
  }): Promise<ReviewFileDiff>
  /** 暂存或取消暂存一个文件（路径相对仓库根目录） */
  gitStage(input: {
    repo: string
    path: string
    staged: boolean
  }): Promise<{ ok: boolean; error?: string }>
  /** 内置默认工作区路径：不属于任何项目的草稿目录 */
  scratchWorkspace(): Promise<string>
  getSettings(): Promise<DesktopSettings>
  updateSettings(patch: Partial<DesktopSettings>): Promise<DesktopSettings>
  openExternal(url: string): Promise<void>
  /** 在内置浏览器中打开页面；不传 url 时只聚焦现有页面 */
  browserOpen(url?: string): Promise<void>
  browserNavigate(url: string): Promise<void>
  browserAction(action: BrowserAction): Promise<void>
  /** 同步内置浏览器在窗口中的位置与可见性 */
  browserLayout(layout: BrowserLayout): void
  browserGetState(): Promise<BrowserState>
  onBrowserState(listener: (state: BrowserState) => void): () => void
  /** 主进程请求展开右侧浏览器面板（插件或外部入口导航时使用） */
  onBrowserOpenRequest(listener: () => void): () => void
  appInfo(): Promise<{ version: string; electron: string; node: string; pi: string | null }>
  /** 导出脱敏后的运行诊断信息，返回生成的本地文件路径 */
  exportDiagnostics(): Promise<{ path: string | null; error?: string }>
  /** 弹系统通知；是否打扰由渲染进程按「当前停在该会话」判断 */
  notify(input: NotifyInput): void
  /** 点通知后回到对应会话：主进程把目标回传给渲染进程 */
  onNotifyClick(listener: (target: NotifyTarget) => void): () => void
  /** 同步 macOS Dock 角标数量（未读 + 待审批的会话数）；传 0 清除 */
  setBadgeCount(count: number): void
  /** 手动检查更新 */
  checkForUpdates(): Promise<UpdateState>
  /** 下载已发现的更新 */
  downloadUpdate(): Promise<void>
  /** 退出并安装已下载的更新 */
  installUpdate(): void
  /** 当前更新状态（渲染进程挂载时取一次） */
  getUpdateState(): Promise<UpdateState>
  /** 在线插件目录；force 为 true 时跳过缓存 */
  marketCatalog(force?: boolean): Promise<MarketCatalogResult>
  /** 订阅更新状态变化 */
  onUpdateState(listener: (state: UpdateState) => void): () => void
  /** 列出某个会话派出的子代理运行记录 */
  listSubagentRuns(input: {
    workspace: string
    sessionFile: string | null
    sessionId: string | null
  }): Promise<SubagentRun[]>
  /** 读取一次子代理运行的输入、输出与对话记录 */
  readSubagentRun(input: {
    workspace: string
    sessionFile: string | null
    sessionId: string | null
    runId: string
    agent: string
  }): Promise<SubagentRunDetail | null>
  /** 停止或给一个仍在运行的后台子代理插话 */
  controlSubagentRun(input: {
    workspace: string
    sessionFile: string | null
    sessionId: string | null
    runId: string
    action: 'stop' | 'steer'
    message?: string
  }): Promise<{ ok: boolean; error?: string; state?: string }>
  /** 桌面端手机访问服务状态；Web 端不读取配对码 */
  getMobileAccessInfo(): Promise<MobileAccessInfo>
  /** 开启、关闭或调整桌面端手机访问服务 */
  configureMobileAccess(input: {
    enabled: boolean
    port?: number
    remoteEnabled?: boolean
  }): Promise<MobileAccessInfo>
  /** 重新生成配对码，现有手机会话立即失效 */
  rotateMobileAccessCode(): Promise<MobileAccessInfo>
  /** 本机定时任务：应用打开时按计划在独立后台会话中执行 */
  scheduledTasks(): Promise<ScheduledTaskRecord[]>
  createScheduledTask(input: CreateScheduledTaskInput): Promise<ScheduledTaskRecord[]>
  updateScheduledTask(input: ScheduledTaskUpdate): Promise<ScheduledTaskRecord[]>
  deleteScheduledTask(id: string): Promise<ScheduledTaskRecord[]>
}

export interface MobileAccessInfo {
  enabled: boolean
  running: boolean
  port: number
  urls: string[]
  code: string | null
  /** 是否通过公网隧道开放访问 */
  remoteEnabled: boolean
  /** 公网隧道是否已经连接并取得地址 */
  remoteRunning: boolean
  /** 当前公网地址；隧道未运行时为 null */
  remoteUrl: string | null
  /** 当前公网隧道提供方 */
  remoteProvider: 'cloudflare' | null
  /** 临时公网地址预计失效时间（Unix 毫秒） */
  remoteExpiresAt: number | null
  error?: string
  remoteError?: string
  remoteWarning?: string
}

export interface NotifyInput {
  kind: 'run-end' | 'approval' | 'failure'
  title: string
  body: string
  /** 点击通知时要打开的会话 */
  workspace: string
  sessionFile: string | null
}

export interface NotifyTarget {
  kind: 'run-end' | 'approval' | 'failure'
  workspace: string
  sessionFile: string | null
}

/** 右侧边栏承载的便签卡视图：会话树 / 子代理 / 任务 / 文件变更 */
export type SidePanelMainView = 'tree' | 'subagents' | 'tasks' | 'artifacts'

export const SIDE_PANEL_MAIN_VIEWS: SidePanelMainView[] = ['tree', 'subagents', 'tasks', 'artifacts']

export type SidePanelView = 'home' | 'files' | 'terminal' | 'browser' | 'review' | SidePanelMainView

/** 侧栏面板持久化到设置里的最小状态 */
export interface PersistedPanelState {
  open: boolean
  view: SidePanelView
  /** 已打开的便签卡视图标签 */
  viewTabs: SidePanelMainView[]
  filesTabOpen: boolean
  reviewTabOpen: boolean
  browserTabOpen: boolean
  openFiles: string[]
  activeFile: string | null
}

/** 内置浏览器当前页面状态 */
export interface BrowserState {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  error?: string
}

export type BrowserAction = 'back' | 'forward' | 'reload' | 'stop'

/** 内置浏览器在窗口内容区中的位置（CSS 像素） */
export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

/** 渲染进程同步给主进程的浏览器布局；不可见时只传 visible=false */
export interface BrowserLayout {
  visible: boolean
  bounds?: BrowserBounds
}

/** 自动更新状态：主进程单向推给渲染进程 */
export interface UpdateState {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'latest' | 'error'
  /** 当前安装的版本 */
  currentVersion: string
  /** 远端可用的版本（available / downloading / downloaded 时存在） */
  version?: string
  /** 下载进度百分比 */
  percent?: number
  /** 已下载字节数 */
  transferred?: number
  /** 总字节数 */
  total?: number
  /** 发布说明 */
  notes?: string
  /** 未签名构建：改为下载 dmg 手动安装，不走 Squirrel */
  manual?: boolean
  /** 出错时的说明 */
  error?: string
}

/** 插件市场里的一项 pi package */
export interface MarketPackageInfo {
  /** 安装源，形如 npm:pi-memory */
  source: string
  name: string
  description: string
  tags: string[]
  featured?: boolean
}

/** 在线插件目录；packages 为空时渲染进程回退到内置精选列表 */
export interface MarketCatalogResult {
  packages: MarketPackageInfo[]
  /** 目录拉取时间（毫秒）；来自本地缓存时是上次成功拉取的时间 */
  fetchedAt: number | null
  /** 是否直接命中的本地缓存 */
  cached: boolean
  error?: string
}

/** `defaultWorkspace` 取这个哨兵值时，表示内置草稿目录（不属于任何项目） */
export const SCRATCH_WORKSPACE = 'scratch'

/** 可选的「用其他应用打开」目标 */
export interface OpenerOption {
  id: string
  label: string
  /** app 图标（PNG data URL），取不到时省略 */
  icon?: string
}

export interface DesktopSettings {
  workspace: string | null
  recentWorkspaces: string[]
  /**
   * 新建会话的落点：
   * - `'scratch'`：内置默认工作区（不属于任何项目），切换到它时会记住
   * - `null` / 缺省：跟随当前打开的项目（默认，也是切换项目后的取值）
   *
   * 不再接受项目绝对路径：那会把「无论切到哪都开回这个目录」写死，
   * 表现为「切了项目、新建的会话却没跟过去」。旧设置里的路径会被读成 `null`。
   */
  defaultWorkspace?: string | null
  theme: 'light' | 'dark' | 'system'
  /** 主题配色预设：默认中性、石墨暖灰、海洋蓝 */
  themePreset?: 'default' | 'graphite' | 'ocean'
  /** 界面语言，默认英文 */
  locale?: 'en' | 'zh'
  /** 是否发送会话结束 / 等待审批的系统通知，默认开启 */
  notificationsEnabled?: boolean
  /** 系统通知的细分开关；缺省时跟随 notificationsEnabled */
  notificationPreferences?: {
    completion: boolean
    approval: boolean
    failure: boolean
  }
  lastSessionFile: string | null
  modes?: ChatMode[]
  defaultModeId?: string
  windowBounds?: { x?: number; y?: number; width: number; height: number }
  /** 新建会话时使用的默认模型 */
  defaultModel?: { provider: string; modelId: string }
  /** 仅开发/自动化使用：启动后自动发送这条消息 */
  devAutoprompt?: string
  /** 仅开发/自动化使用：忽略上次会话，强制新建 */
  devFreshSession?: boolean
  /** 仅开发/自动化使用：自动同意一次工具审批 */
  devAutoApprove?: boolean
  /** 仅开发/自动化使用：默认展开所有工具卡片 */
  devExpandTools?: boolean
  /** 仅开发/自动化使用：按时间点自动切换工作区 */
  devSwitchPlan?: Array<{ workspace: string; afterMs: number }>
  /** 右侧文件面板宽度（像素）；缺省用默认值 */
  filePanelWidth?: number
  /**
   * 打开文件时使用的编辑器：
   * - 缺省 / `'system'`：交给系统默认程序
   * - `'vscode'` / `'cursor'` / `'phpstorm'` 等：用对应 app 打开
   */
  fileOpener?: string
  /** 页面（界面骨架）字体族；缺省用内置系统字体栈 */
  uiFontFamily?: string
  /** 页面字体大小（px），默认 14 */
  uiFontSize?: number
  /** 代码（代码块、行内代码等等宽文本）字体族；缺省用内置等宽字体栈 */
  codeFontFamily?: string
  /** 代码字体大小（px），默认 14 */
  codeFontSize?: number
  /** 侧栏会话列表：按项目分组，或全部会话合并显示 */
  sidebarMode?: 'grouped' | 'flat'
  /** 侧栏是否收起（只留最左侧主导航栏） */
  sidebarCollapsed?: boolean
  /** 左侧会话栏宽度（像素） */
  sidebarWidth?: number
  /** 底部终端面板高度（像素） */
  terminalHeight?: number
  /** 压缩上下文时固定保留的片段 */
  pinnedContext?: PinnedContext[]
  /** 压缩摘要中是否要求过滤疑似密钥 */
  compactRedactSecrets?: boolean
  /** 置顶会话，键为 `${cwd}\u0000${file}` */
  pinnedSessions?: string[]
  /** 各会话右侧面板上次的打开状态，重启后恢复 */
  panelStates?: Record<string, PersistedPanelState>
  /** 是否在局域网内启动手机浏览器访问服务 */
  mobileAccessEnabled?: boolean
  /** 手机访问服务监听端口，默认 3188 */
  mobileAccessPort?: number
  /** 是否通过 Cloudflare Quick Tunnel 提供无域名公网访问 */
  mobileRemoteAccessEnabled?: boolean
}
