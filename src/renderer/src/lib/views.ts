/**
 * 主区域的视图目录：顶栏、命令面板、快捷键说明都从这里取，避免三处各写一份。
 *
 * 顶栏按频率分两档：
 * - `primary` 常驻成顶栏的分段控件（宽屏时），高频且随时要切；
 * - 其余收进右上角常驻便签卡，按会话 / 运行 / 产出分组；定时任务只在快捷键与命令面板里。
 *
 * 快捷键沿用已有的 ⌘⇧1–4，只往后补 5、6，不重排，
 * 避免把用惯 ⌘⇧3 打开子代理的人送错页面。
 */
import { viewShortcutLabelFor } from './shortcut-labels'

export type MainView = 'chat' | 'trace' | 'tree' | 'tasks' | 'subagents' | 'artifacts' | 'scheduled' | 'board' | 'usage' | 'memory'

export type MainViewGroup = 'conversation' | 'run' | 'output'

export interface MainViewEntry {
  id: MainView
  label: string
  icon: string
  /** 顶栏常驻（宽屏）的视图 */
  primary: boolean
  group: MainViewGroup
  /** ⌘⇧n 的末位；没有快捷键的视图不写 */
  shortcutDigit?: number
  /** 是否列进顶栏常驻便签卡；定时任务只在快捷键与命令面板里出现 */
  inMenu?: boolean
}

export interface MainViewSection {
  group: MainViewGroup
  title: string
  views: MainViewEntry[]
}

export const MAIN_VIEW_GROUPS: Record<MainViewGroup, string> = {
  conversation: '会话',
  run: '运行',
  output: '产出'
}

export const MAIN_VIEWS: MainViewEntry[] = [
  { id: 'chat', label: '对话', icon: 'message', primary: true, group: 'conversation', shortcutDigit: 1 },
  { id: 'trace', label: '轨迹', icon: 'thought', primary: true, group: 'conversation', shortcutDigit: 2 },
  { id: 'tree', label: '会话树', icon: 'git-branch', primary: false, group: 'conversation' },
  { id: 'subagents', label: '子代理', icon: 'users', primary: false, group: 'run', shortcutDigit: 3 },
  { id: 'tasks', label: '任务', icon: 'list', primary: false, group: 'run', shortcutDigit: 5 },
  { id: 'board', label: '任务中心', icon: 'layers', primary: false, group: 'run', inMenu: false },
  { id: 'usage', label: '全局用量', icon: 'chart', primary: false, group: 'run', inMenu: false },
  { id: 'memory', label: '长期记忆', icon: 'sparkle', primary: false, group: 'conversation', inMenu: false },
  { id: 'artifacts', label: '文件变更', icon: 'layers', primary: false, group: 'output', shortcutDigit: 4 },
  {
    id: 'scheduled',
    label: '定时任务',
    icon: 'clock',
    primary: false,
    group: 'output',
    shortcutDigit: 6,
    inMenu: false
  }
]

export const PRIMARY_VIEWS = MAIN_VIEWS.filter((view) => view.primary)

/** 便签卡里列出的视图：定时任务只在快捷键和命令面板里出现 */
export const MENU_VIEWS = MAIN_VIEWS.filter((view) => view.inMenu !== false)

/** 按分组切段，空组自动不出现 */
export function groupViews(views: MainViewEntry[]): MainViewSection[] {
  const sections: MainViewSection[] = []
  for (const view of views) {
    const last = sections[sections.length - 1]
    if (last && last.group === view.group) last.views.push(view)
    else sections.push({ group: view.group, title: MAIN_VIEW_GROUPS[view.group], views: [view] })
  }
  return sections
}

/** 菜单右侧的快捷键提示，例如 ⌘⇧1；非 Apple 平台会显示成 Ctrl+Shift+1 */
export function viewShortcutLabel(view: MainViewEntry): string | null {
  return viewShortcutLabelFor(view.shortcutDigit)
}

/** ⌘⇧n 的数字键到视图：键盘处理和菜单提示共用同一张表 */
export const VIEW_SHORTCUTS: Record<string, MainView> = Object.fromEntries(
  MAIN_VIEWS.filter((view) => view.shortcutDigit).map((view) => [String(view.shortcutDigit), view.id])
)
