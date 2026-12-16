import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  SIDE_PANEL_MAIN_VIEWS,
  type DesktopSettings,
  type PersistedPanelState,
  type PinnedContext,
  type SidePanelMainView
} from '../shared/protocol'
import { normalizeLanding } from '../shared/session-landing'
import { scratchWorkspacePath } from './scratch'

/**
 * 内置草稿目录（~/.pi/desktop-workspace）是虚拟工作区，不是「项目」。
 * 它只能作为「上次打开的目录」记住，绝不能进入 recentWorkspaces，
 * 否则用户把它从项目列表删掉之后，一开草稿会话又会被写回去，表现为「删了又出现」。
 */
function isScratchWorkspace(path: string | null | undefined): boolean {
  if (!path) return false
  return resolve(path) === resolve(scratchWorkspacePath())
}

const DEFAULTS: DesktopSettings = {
  workspace: null,
  recentWorkspaces: [],
  defaultWorkspace: null,
  theme: 'system',
  lastSessionFile: null
}

let cached: DesktopSettings | null = null
let userDataDir: string | null = null

/** 由宿主（Electron 主进程或 web server）指定设置目录，避免本模块依赖 Electron */
export function initSettings(dir: string): void {
  userDataDir = dir
  cached = null
}

/** dev* 是当前进程的自动化开关，不落盘，也不从磁盘恢复 */
function withoutDevFields(settings: DesktopSettings): DesktopSettings {
  const copy = { ...settings }
  delete copy.devAutoprompt
  delete copy.devAutoApprove
  delete copy.devFreshSession
  delete copy.devExpandTools
  delete copy.devSwitchPlan
  return copy
}

function settingsPath(): string {
  if (!userDataDir) throw new Error('settings dir is not initialized: call initSettings() first')
  return join(userDataDir, 'settings.json')
}

export function getSettings(): DesktopSettings {
  if (cached) return cached
  try {
    const raw = readFileSync(settingsPath(), 'utf8')
    cached = withoutDevFields({ ...DEFAULTS, ...(JSON.parse(raw) as Partial<DesktopSettings>) })
  } catch {
    cached = { ...DEFAULTS }
  }
  // 开发/自动化场景可直接指定工作区，优先级高于已保存的设置
  const envWorkspace = process.env.PI_HARNESS_WORKSPACE ?? process.env.PI_DESKTOP_WORKSPACE
  if (envWorkspace && existsSync(envWorkspace)) {
    cached = {
      ...cached,
      workspace: envWorkspace,
      recentWorkspaces: [envWorkspace, ...cached.recentWorkspaces.filter((item) => item !== envWorkspace)]
    }
  }
  const envAutoprompt = process.env.PI_HARNESS_AUTOPROMPT ?? process.env.PI_DESKTOP_AUTOPROMPT
  if (envAutoprompt) {
    cached = { ...cached, devAutoprompt: envAutoprompt }
  }
  if ((process.env.PI_HARNESS_FRESH ?? process.env.PI_DESKTOP_FRESH) === '1') {
    cached = { ...cached, devFreshSession: true, lastSessionFile: null }
  }
  if ((process.env.PI_HARNESS_AUTOAPPROVE ?? process.env.PI_DESKTOP_AUTOAPPROVE) === '1') {
    cached = { ...cached, devAutoApprove: true }
  }
  if ((process.env.PI_HARNESS_EXPAND_TOOLS ?? process.env.PI_DESKTOP_EXPAND_TOOLS) === '1') {
    cached = { ...cached, devExpandTools: true }
  }
  const switchPlan = process.env.PI_HARNESS_SWITCH_PLAN ?? process.env.PI_DESKTOP_SWITCH_PLAN
  if (switchPlan) {
    const parsed = switchPlan
      .split(';')
      .map((entry) => {
        const [after, ...rest] = entry.split(':')
        return { afterMs: Number(after), workspace: rest.join(':') }
      })
      .filter((item) => item.workspace && Number.isFinite(item.afterMs))
    if (parsed.length) cached = { ...cached, devSwitchPlan: parsed }
  }
  const envTheme = process.env.PI_HARNESS_THEME ?? process.env.PI_DESKTOP_THEME
  if (envTheme === 'light' || envTheme === 'dark' || envTheme === 'system') {
    cached = { ...cached, theme: envTheme }
  }
  // 读的时候也过滤一次：历史设置里可能已经混进了草稿目录，这里保证它不会再以「项目」出现
  if (cached.recentWorkspaces.some((item) => isScratchWorkspace(item))) {
    cached = { ...cached, recentWorkspaces: cached.recentWorkspaces.filter((item) => !isScratchWorkspace(item)) }
  }
  // 旧版把落点存成某个项目的路径，那个值会一直压过「当前打开的项目」。
  // 读的时候收敛成「跟随当前项目」，升级后不会再出现「切了项目却开回老目录」。
  const landing = normalizeLanding(cached.defaultWorkspace, scratchWorkspacePath())
  if (landing !== cached.defaultWorkspace) cached = { ...cached, defaultWorkspace: landing }
  return cached
}

export function updateSettings(patch: Partial<DesktopSettings>): DesktopSettings {
  const next = { ...getSettings(), ...patch }
  // 草稿目录是虚拟工作区：存在性校验会误判，且它不属于项目列表
  if (next.workspace && !isScratchWorkspace(next.workspace) && !existsSync(next.workspace)) next.workspace = null
  // 落点只记内置默认工作区：项目路径写进设置就会「无论切到哪都开回这个目录」，
  // 这正是「切了项目、新会话却没跟过去」的成因，读回时一并收敛掉旧值。
  next.defaultWorkspace = normalizeLanding(next.defaultWorkspace, scratchWorkspacePath())
  next.recentWorkspaces = [
    ...new Set(next.recentWorkspaces.filter((item) => !isScratchWorkspace(item) && existsSync(item)))
  ].slice(0, 12)
  // 面板宽度只接受合理数字，手改坏了就退回默认
  if (next.filePanelWidth !== undefined) {
    const width = Number(next.filePanelWidth)
    if (!Number.isFinite(width) || width < 240 || width > 2000) delete next.filePanelWidth
    else next.filePanelWidth = Math.round(width)
  }
  // 编辑器只接受字符串 id；空串按「系统默认」处理
  if (next.fileOpener !== undefined && typeof next.fileOpener !== 'string') delete next.fileOpener
  // 字体：家族名只留非空字符串，空串表示「跟随默认」；字号限制在可读范围
  for (const key of ['uiFontFamily', 'codeFontFamily'] as const) {
    const value = next[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || !value.trim()) delete next[key]
    else next[key] = value.trim()
  }
  for (const key of ['uiFontSize', 'codeFontSize'] as const) {
    const value = next[key]
    if (value === undefined) continue
    const size = Number(value)
    if (!Number.isFinite(size) || size < 10 || size > 28) delete next[key]
    else next[key] = Math.round(size)
  }
  if (next.sidebarMode !== undefined && next.sidebarMode !== 'grouped' && next.sidebarMode !== 'flat') {
    delete next.sidebarMode
  }
  if (next.sidebarCollapsed !== undefined && typeof next.sidebarCollapsed !== 'boolean') {
    delete next.sidebarCollapsed
  }
  if (next.notificationsEnabled !== undefined && typeof next.notificationsEnabled !== 'boolean') {
    delete next.notificationsEnabled
  }
  if (next.themePreset !== undefined && !['default', 'graphite', 'ocean'].includes(next.themePreset)) {
    delete next.themePreset
  }
  if (next.notificationPreferences !== undefined) {
    const prefs = next.notificationPreferences
    if (!prefs || typeof prefs !== 'object') delete next.notificationPreferences
    else {
      next.notificationPreferences = {
        completion: prefs.completion !== false,
        approval: prefs.approval !== false,
        failure: prefs.failure !== false
      }
    }
  }
  if (next.mobileAccessEnabled !== undefined && typeof next.mobileAccessEnabled !== 'boolean') {
    delete next.mobileAccessEnabled
  }
  if (next.mobileAccessPort !== undefined) {
    const port = Number(next.mobileAccessPort)
    if (!Number.isInteger(port) || port < 1024 || port > 65535) delete next.mobileAccessPort
    else next.mobileAccessPort = port
  }
  if (
    next.mobileRemoteAccessEnabled !== undefined &&
    typeof next.mobileRemoteAccessEnabled !== 'boolean'
  ) {
    delete next.mobileRemoteAccessEnabled
  }
  if (next.sidebarWidth !== undefined) {
    const width = Number(next.sidebarWidth)
    if (!Number.isFinite(width) || width < 200 || width > 520) delete next.sidebarWidth
    else next.sidebarWidth = Math.round(width)
  }
  if (next.terminalHeight !== undefined) {
    const height = Number(next.terminalHeight)
    if (!Number.isFinite(height) || height < 140 || height > 520) delete next.terminalHeight
    else next.terminalHeight = Math.round(height)
  }
  if (next.compactRedactSecrets !== undefined && typeof next.compactRedactSecrets !== 'boolean') {
    delete next.compactRedactSecrets
  }
  if (next.pinnedSessions !== undefined) {
    if (Array.isArray(next.pinnedSessions)) {
      next.pinnedSessions = [
        ...new Set(
          next.pinnedSessions.filter(
            (item): item is string => typeof item === 'string' && item.includes('\u0000')
          )
        )
      ].slice(0, 100)
    } else {
      delete next.pinnedSessions
    }
  }
  if (next.panelStates !== undefined) {
    if (!next.panelStates || typeof next.panelStates !== 'object') delete next.panelStates
    else {
      const views = new Set(['home', 'files', 'terminal', 'browser', 'review', ...SIDE_PANEL_MAIN_VIEWS])
      const mainViews = new Set<string>(SIDE_PANEL_MAIN_VIEWS)
      const panelStates: Record<string, PersistedPanelState> = {}
      for (const [key, value] of Object.entries(next.panelStates).slice(0, 100)) {
        if (!key.includes('\u0000') || !value || typeof value !== 'object') continue
        const panel = value as Partial<PersistedPanelState>
        panelStates[key] = {
          open: panel.open === true,
          view: views.has(String(panel.view)) ? (panel.view as PersistedPanelState['view']) : 'home',
          viewTabs: Array.isArray(panel.viewTabs)
            ? [...new Set(panel.viewTabs.filter((item): item is SidePanelMainView => mainViews.has(String(item))))]
            : [],
          filesTabOpen: panel.filesTabOpen === true,
          reviewTabOpen: panel.reviewTabOpen === true,
          browserTabOpen: panel.browserTabOpen === true,
          openFiles: Array.isArray(panel.openFiles)
            ? panel.openFiles.filter((item): item is string => typeof item === 'string').slice(0, 20)
            : [],
          activeFile: typeof panel.activeFile === 'string' ? panel.activeFile : null
        }
      }
      next.panelStates = panelStates
    }
  }
  if (next.pinnedContext !== undefined) {
    if (Array.isArray(next.pinnedContext)) {
      next.pinnedContext = next.pinnedContext
        .filter((item): item is PinnedContext => {
          if (!item || typeof item !== 'object') return false
          return (
            typeof item.id === 'string' &&
            Boolean(item.id.trim()) &&
            typeof item.label === 'string' &&
            Boolean(item.label.trim()) &&
            typeof item.text === 'string' &&
            Boolean(item.text.trim())
          )
        })
        .slice(0, 12)
    }
  }
  cached = next
  try {
    writeFileSync(settingsPath(), JSON.stringify(withoutDevFields(next), null, 2), 'utf8')
  } catch {
    // 设置写失败不阻塞主流程
  }
  return next
}

/**
 * 记录「当前项目」，但绝不打乱用户手动拖出来的项目顺序。
 *
 * 之前这里会把打开的项目挪到 recentWorkspaces 最前面，导致拖动调整顺序后，
 * 只要客户端再发一条命令（页面加载就会发）顺序就被改回去了。
 * 已有项目的顺序完全交给用户的拖拽结果；只有新项目才追加到末尾。
 */
export function rememberWorkspace(path: string): DesktopSettings {
  const current = getSettings()
  // 草稿目录只记「上次打开的目录」，绝不进入项目列表：
  // 否则用户删掉它之后，下次在草稿工作区开会话又会被追加回来。
  if (isScratchWorkspace(path)) {
    return updateSettings({ workspace: path })
  }
  const known = current.recentWorkspaces.includes(path)
  const recent = known
    ? current.recentWorkspaces
    : [...current.recentWorkspaces, path].slice(-12)
  return updateSettings({ workspace: path, recentWorkspaces: recent })
}
