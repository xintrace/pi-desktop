import { useEffect, useRef, useState, type ReactElement } from 'react'
import { startI18n } from './lib/i18n'
import { currentWorkspaceSlice, useAppStore, useWorkspace, workspaceName, type ThemeMode } from './store/app-store'
import { ChatView } from './components/ChatView'
import { Icon } from './components/Icon'
import { ToolsDialog } from './components/ToolsDialog'
import { SettingsPanel } from './components/SettingsPanel'
import { Sidebar } from './components/Sidebar'
import { AppRail } from './components/AppRail'
import { FilePanel } from './components/FilePanel'
import { SelectionQuote } from './components/SelectionQuote'
import { TracePanel } from './components/TracePanel'
import { SessionTreePanel } from './components/SessionTreePanel'
import { SubagentsPanel } from './components/SubagentsPanel'
import { TasksPanel } from './components/TasksPanel'
import { ArtifactsPanel } from './components/ArtifactsPanel'
import { ScheduledTasksPanel } from './components/ScheduledTasksPanel'
import { UpdateNotice } from './components/UpdateNotice'
import { ArchiveUndoNotice } from './components/ArchiveUndoNotice'
import { Toast } from './components/Toast'
import { CommandPalette } from './components/CommandPalette'
import { ThreadSwitcher } from './components/ThreadSwitcher'
import { ApprovalDock } from './components/ApprovalDock'
import { PiLogo } from './components/PiLogo'
import { WorkspacePicker } from './components/WorkspacePicker'
import { ExtensionPrompt } from './components/ExtensionPrompt'
import { AuthFlowDialog, ShareResultDialog } from './components/AuthFlowDialog'
import { ProjectTrustBanner } from './components/ProjectTrustBanner'
import { ConnectionBanner } from './components/ConnectionBanner'
import { collectArtifacts } from './lib/artifacts'
import {
  MAIN_VIEWS,
  PRIMARY_VIEWS,
  VIEW_SHORTCUTS,
  groupViews,
  viewShortcutLabel,
  type MainView
} from './lib/views'

const MOBILE_THEME_SEQUENCE: ThemeMode[] = ['system', 'light', 'dark']
const MOBILE_THEME_LABELS: Record<ThemeMode, string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色'
}
const MOBILE_THEME_ICONS: Record<ThemeMode, string> = {
  system: 'monitor',
  light: 'sun',
  dark: 'moon'
}

function Header(): ReactElement {
  const webRuntime = window.pi.runtime === 'web'
  const toggleFilePanel = useAppStore((state) => state.toggleFilePanel)
  const filePanelOpen = useAppStore((state) => state.panelState().open)
  const openBrowser = useAppStore((state) => state.openBrowser)
  const closeSidePanel = useAppStore((state) => state.closeSidePanel)
  const browserPanelOpen = useAppStore((state) => {
    const panel = state.panelState()
    return panel.open && panel.view === 'browser'
  })
  const toggleSidebar = useAppStore((state) => state.toggleSidebar)
  const { session, messages, streaming } = useWorkspace()
  const mainView = useAppStore((state) => state.mainView)
  const setMainView = useAppStore((state) => state.setMainView)
  const theme = useAppStore((state) => state.theme)
  const setTheme = useAppStore((state) => state.setTheme)
  const traceRunning = useAppStore((state) =>
    state.active ? (currentWorkspaceSlice(state)?.trace ?? []).some((item) => item.running) : false
  )
  const subagentRunning = useAppStore((state) =>
    state.active
      ? (currentWorkspaceSlice(state)?.trace ?? []).some((item) => item.kind === 'subagent' && item.running)
      : false
  )
  const subagentSeen = useAppStore((state) =>
    state.active ? (currentWorkspaceSlice(state)?.trace ?? []).some((item) => item.kind === 'subagent') : false
  )
  const hasPlan = useAppStore((state) => {
    if (!state.active) return false
    const slice = currentWorkspaceSlice(state)
    return Boolean(slice?.plan?.plan.length || slice?.todos?.todos.length)
  })
  const artifactCount = useAppStore((state) =>
    state.active ? collectArtifacts(currentWorkspaceSlice(state)?.messages ?? []).length : 0
  )
  const [viewMenuOpen, setViewMenuOpen] = useState(false)
  const viewMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!viewMenuOpen) return
    const onDown = (event: MouseEvent): void => {
      if (viewMenuRef.current?.contains(event.target as Node)) return
      setViewMenuOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setViewMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [viewMenuOpen])

  const firstUser = messages.find((item) => item.kind === 'user')
  const fallback = firstUser && firstUser.kind === 'user' ? firstUser.text.replace(/\s+/g, ' ') : '新会话'
  const title = session?.name || (fallback.length > 42 ? `${fallback.slice(0, 42)}…` : fallback)
  // 空态降权：菜单项仍在，只是不抢注意力
  const isEmpty = (id: MainView): boolean => {
    if (id === 'artifacts') return artifactCount === 0
    if (id === 'tasks') return !hasPlan
    if (id === 'subagents') return !subagentSeen
    return false
  }
  // 菜单始终收全 7 项；宽屏时「对话 / 轨迹」已常驻在分段控件里，由 CSS 把这两行藏掉。
  // 显隐只走一处，避免 JS 断点和 CSS 断点对不齐时某个视图在两个入口里都消失。
  const menuSections = groupViews(MAIN_VIEWS).map((section) => ({
    ...section,
    views: section.views.map((view) => ({
      ...view,
      empty: isEmpty(view.id),
      running: view.id === 'subagents' ? subagentRunning : view.id === 'trace' ? traceRunning : false,
      count: view.id === 'artifacts' ? artifactCount : undefined
    }))
  }))

  return (
    <header className="main-header">
      <button
        className="icon-button mobile-menu-button"
        type="button"
        title="打开会话列表"
        onClick={toggleSidebar}
      >
        <Icon name="sidebar" size={18} />
      </button>
      <div className="header-title">
        <span className="header-name" title={title}>
          {title}
        </span>
      </div>
      {/* 宽屏：对话 / 轨迹常驻成分段控件；窄屏由 CSS 整块隐藏 */}
      <div className="header-segment" role="tablist" aria-label="主视图">
        {PRIMARY_VIEWS.map((view) => (
          <button
            key={view.id}
            type="button"
            role="tab"
            aria-selected={mainView === view.id}
            className={mainView === view.id ? 'is-active' : ''}
            title={viewShortcutLabel(view) ? `${view.label} ${viewShortcutLabel(view)}` : view.label}
            onClick={() => setMainView(view.id)}
          >
            <Icon name={view.icon} size={13} />
            <span>{view.label}</span>
            {view.id === 'trace' && traceRunning ? <span className="header-segment-dot" /> : null}
          </button>
        ))}
      </div>
      <div className="header-actions">
        {streaming ? (
          <span className="run-badge">
            <span className="spinner" />
            运行中
          </span>
        ) : null}
        {webRuntime ? null : (
          <button
            className={`icon-button header-browser-button ${browserPanelOpen ? 'is-active' : ''}`}
            type="button"
            title="内置浏览器"
            onClick={() => {
              if (browserPanelOpen) closeSidePanel()
              else openBrowser()
            }}
          >
            <Icon name="globe" size={18} />
          </button>
        )}
        {/* 低频视图：宽屏时是 / 任务 / 子代理 / 产物 / 定时任务；窄屏连对话和轨迹也在这里 */}
        <div className="header-view" ref={viewMenuRef}>
          <button
            className={`icon-button header-view-button ${viewMenuOpen ? 'is-open' : ''}`}
            data-view={mainView}
            type="button"
            title="切换视图"
            aria-haspopup="menu"
            aria-expanded={viewMenuOpen}
            onClick={() => setViewMenuOpen((open) => !open)}
          >
            <Icon name="more" size={16} />
            {subagentRunning ? (
              <span className="header-view-dot" />
            ) : traceRunning ? (
              <span className="header-view-dot is-trace-only" />
            ) : null}
          </button>
          {viewMenuOpen ? (
            <div className="header-view-menu" role="menu">
              {menuSections.map((section, index) => (
                <div className="header-view-group" key={section.group} data-group={section.group}>
                  {index > 0 ? <div className="header-view-sep" /> : null}
                  <div className="header-view-legend">{section.title}</div>
                  {section.views.map((view) => (
                    <button
                      key={view.id}
                      className={`${mainView === view.id ? 'is-active' : ''} ${view.empty ? 'is-empty' : ''}`}
                      type="button"
                      role="menuitemradio"
                      aria-checked={mainView === view.id}
                      data-primary={view.primary ? 'true' : undefined}
                      onClick={() => {
                        setMainView(view.id)
                        setViewMenuOpen(false)
                      }}
                    >
                      <Icon name={view.icon} size={14} />
                      <span className="header-view-label">{view.label}</span>
                      {view.running ? <span className="header-view-item-dot" /> : null}
                      {view.count ? <span className="header-view-count">{view.count}</span> : null}
                      {viewShortcutLabel(view) ? <kbd className="header-view-kbd">{viewShortcutLabel(view)}</kbd> : null}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          ) : null}
        </div>
        <button
          className={`icon-button header-side-panel-button ${filePanelOpen ? 'is-active' : ''}`}
          type="button"
          title="打开右侧边栏"
          onClick={toggleFilePanel}
        >
          <Icon name="sidebar" size={18} />
        </button>
        <button
          className="icon-button mobile-theme-button"
          type="button"
          title={`主题：${MOBILE_THEME_LABELS[theme]}，点击切换`}
          aria-label={`当前主题：${MOBILE_THEME_LABELS[theme]}，点击切换`}
          onClick={() => {
            const currentIndex = MOBILE_THEME_SEQUENCE.indexOf(theme)
            setTheme(MOBILE_THEME_SEQUENCE[(currentIndex + 1) % MOBILE_THEME_SEQUENCE.length])
          }}
        >
          <Icon name={MOBILE_THEME_ICONS[theme]} size={18} />
        </button>
      </div>
    </header>
  )
}

function Welcome(): ReactElement {
  const chooseWorkspace = useAppStore((state) => state.chooseWorkspace)
  const recentWorkspaces = useAppStore((state) => state.recentWorkspaces)
  const switchWorkspace = useAppStore((state) => state.switchWorkspace)
  const scratchWorkspace = useAppStore((state) => state.scratchWorkspace)

  return (
    <div className="welcome">
      {/* 欢迎页没有左侧导航栏，这里单独留一条拖拽区，窗口仍然可以拖动 */}
      <div className="welcome-drag" />
      <div className="welcome-inner">
        <div className="welcome-mark">
          <PiLogo size={30} />
        </div>
        <h1>Pi Desktop</h1>
        <p>选择一个工作区开始。pi 会在这个目录里读写文件、执行命令，并在动手前征求你的同意。</p>
        <button className="welcome-button" type="button" onClick={() => void chooseWorkspace()}>
          <Icon name="folder" size={16} />
          选择工作区
        </button>
        {scratchWorkspace ? (
          <button
            className="welcome-scratch"
            type="button"
            title={scratchWorkspace}
            onClick={() => void switchWorkspace(scratchWorkspace)}
          >
            <Icon name="folder" size={14} />
            先用默认工作区（不属于任何项目）
          </button>
        ) : null}
        {recentWorkspaces.length > 0 ? (
          <div className="welcome-recents">
            <span className="welcome-recents-label">最近</span>
            {recentWorkspaces.slice(0, 5).map((item) => (
              <button
                key={item}
                type="button"
                className="welcome-recent"
                title={item}
                onClick={() => void switchWorkspace(item)}
              >
                {workspaceName(item)}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}

export default function App(): ReactElement {
  const webRuntime = window.pi.runtime === 'web'
  const init = useAppStore((state) => state.init)
  const openNewSession = useAppStore((state) => state.openNewSession)
  const focusComposer = useAppStore((state) => state.focusComposer)
  const cycleModel = useAppStore((state) => state.cycleModel)
  const toggleFilePanel = useAppStore((state) => state.toggleFilePanel)
  const openSidePanel = useAppStore((state) => state.openSidePanel)
  const openBrowser = useAppStore((state) => state.openBrowser)
  const toggleSidebar = useAppStore((state) => state.toggleSidebar)
  const setMainView = useAppStore((state) => state.setMainView)
  const active = useAppStore((state) => state.active)
  const recentWorkspaces = useAppStore((state) => state.recentWorkspaces)
  const initialized = useAppStore((state) => state.initialized)
  const locale = useAppStore((state) => state.locale)
  const mainView = useAppStore((state) => state.mainView)
  const sidebarCollapsed = useAppStore((state) => state.sidebarCollapsed)
  // 未读 + 待审批的会话数（同一会话只算一次），同步到 macOS Dock 角标
  const attentionCount = useAppStore(
    (state) => new Set([...Object.keys(state.unreadSessions), ...Object.keys(state.pendingApprovalSessions)]).size
  )
  const [commandOpen, setCommandOpen] = useState(false)

  useEffect(() => {
    void init()
  }, [init])

  useEffect(() => startI18n(locale), [locale])

  useEffect(() => {
    try {
      window.pi.setBadgeCount(attentionCount)
    } catch {
      // 角标失败不影响主流程
    }
  }, [attentionCount])

  // 点系统通知：切到对应项目并打开那个会话
  useEffect(() => {
    return window.pi.onNotifyClick((target) => {
      if (!target.sessionFile) return
      useAppStore.getState().openSessionAndRead(target.workspace, target.sessionFile)
    })
  }, [])

  // 插件或外部入口直接调用 browserOpen/browserNavigate 时，主进程会请求展开面板。
  useEffect(() => {
    return window.pi.onBrowserOpenRequest(() => {
      useAppStore.getState().openSidePanel('browser')
    })
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const mod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()
      if (mod && key === 'k') {
        event.preventDefault()
        setCommandOpen((open) => !open)
      } else if (mod && key === 'n') {
        event.preventDefault()
        openNewSession()
      } else if (mod && !event.shiftKey && key === 'b') {
        event.preventDefault()
        toggleSidebar()
      } else if (mod && key === 'j') {
        event.preventDefault()
        if (webRuntime) toggleFilePanel()
        else openSidePanel('home')
      } else if (mod && event.shiftKey && key === 'l') {
        event.preventDefault()
        focusComposer()
      } else if (mod && event.shiftKey && key === 'm') {
        event.preventDefault()
        cycleModel(event.altKey ? -1 : 1)
      } else if (mod && event.shiftKey && VIEW_SHORTCUTS[key]) {
        event.preventDefault()
        setMainView(VIEW_SHORTCUTS[key])
      } else if (mod && key === '`') {
        if (webRuntime) {
          event.preventDefault()
          return
        }
        event.preventDefault()
        openSidePanel('terminal')
      } else if (mod && event.shiftKey && key === 'b') {
        if (webRuntime) {
          event.preventDefault()
          return
        }
        event.preventDefault()
        openBrowser()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    openNewSession,
    focusComposer,
    cycleModel,
    openSidePanel,
    openBrowser,
    toggleFilePanel,
    toggleSidebar,
    setMainView,
    webRuntime
  ])

  if (!initialized) return <div className="boot-splash" />
  if (!active)
    return (
      <div className="app">
        <div className="app-main is-welcome">
          <Welcome />
        </div>
        <SettingsPanel />
        <CommandPalette open={commandOpen} onClose={() => setCommandOpen(false)} />
        <ThreadSwitcher />
        {webRuntime ? <WorkspacePicker /> : null}
        <UpdateNotice />
        <ArchiveUndoNotice />
        <Toast />
      </div>
    )

  return (
    <div className="app">
      <AppRail />
      <div className={`app-main ${sidebarCollapsed ? 'is-sidebar-collapsed' : ''}`}>
        <Sidebar onOpenSearch={() => setCommandOpen(true)} />
        {!sidebarCollapsed ? (
          <button
            className="mobile-sidebar-scrim"
            type="button"
            aria-label="关闭会话列表"
            onClick={toggleSidebar}
          />
        ) : null}
        <main className="main">
          <Header />
          <ConnectionBanner />
          <ProjectTrustBanner />
          <div className="main-body">
            <div className="chat-main">
              {mainView === 'trace' ? (
                <>
                  <TracePanel />
                  <ApprovalDock />
                </>
              ) : mainView === 'tree' ? (
                <>
                  <SessionTreePanel />
                  <ApprovalDock />
                </>
              ) : mainView === 'subagents' ? (
                <>
                  <SubagentsPanel />
                  <ApprovalDock />
                </>
              ) : mainView === 'tasks' ? (
                <>
                  <TasksPanel />
                  <ApprovalDock />
                </>
              ) : mainView === 'artifacts' ? (
                <>
                  <ArtifactsPanel />
                  <ApprovalDock />
                </>
              ) : mainView === 'scheduled' ? (
                <>
                  <ScheduledTasksPanel />
                  <ApprovalDock />
                </>
              ) : (
                <ChatView />
              )}
            </div>
            <FilePanel commandPaletteOpen={commandOpen} />
          </div>
        </main>
      </div>
      <SelectionQuote />
      <SettingsPanel />
      {webRuntime ? <WorkspacePicker /> : null}
      <ToolsDialog />
      <ExtensionPrompt />
      <AuthFlowDialog />
      <ShareResultDialog />
      <UpdateNotice />
      <ArchiveUndoNotice />
      <Toast />
      <CommandPalette open={commandOpen} onClose={() => setCommandOpen(false)} />
      <ThreadSwitcher />
    </div>
  )
}
