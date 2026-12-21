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
import { MemoryPanel, UsagePanel } from './components/WorkbenchPanels'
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
import { SessionCard } from './components/SessionCard'
import { PRIMARY_VIEWS, VIEW_SHORTCUTS, viewShortcutLabel } from './lib/views'

/**
 * 侧栏父行和子行的运行态会同时出现多个 spinner，各自挂载时刻不同导致相位错位。
 * 统一把 CSS 动画的 startTime 对齐到文档时间线起点，让所有 spinner 同步转动。
 */
function syncSpinners(root: ParentNode): void {
  const spinners =
    root instanceof Element && root.classList.contains('spinner')
      ? [root]
      : [...root.querySelectorAll('.spinner')]
  for (const spinner of spinners) {
    for (const animation of spinner.getAnimations()) {
      if (animation instanceof CSSAnimation && animation.animationName === 'spin') {
        animation.startTime = 0
      }
    }
  }
}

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

function Header({
  sessionCardOpen,
  onToggleSessionCard
}: {
  sessionCardOpen: boolean
  onToggleSessionCard: () => void
}): ReactElement {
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

  const firstUser = messages.find((item) => item.kind === 'user')
  const fallback = firstUser && firstUser.kind === 'user' ? firstUser.text.replace(/\s+/g, ' ') : '新会话'
  const title = session?.name || (fallback.length > 42 ? `${fallback.slice(0, 42)}…` : fallback)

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
        <div className="header-view">
          <button
            className={`icon-button header-view-button ${sessionCardOpen ? 'is-open' : ''}`}
            type="button"
            title={sessionCardOpen ? '收起会话便签' : '打开会话便签'}
            aria-label={sessionCardOpen ? '收起会话便签' : '打开会话便签'}
            aria-expanded={sessionCardOpen}
            onClick={onToggleSessionCard}
          >
            <Icon name="more" size={16} />
            {subagentRunning ? (
              <span className="header-view-dot" />
            ) : traceRunning ? (
              <span className="header-view-dot is-trace-only" />
            ) : null}
          </button>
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
  const setMainView = useAppStore((state) => state.setMainView)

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
        <div className="welcome-views">
          <button className="settings-ghost" onClick={() => setMainView('usage')}>全局用量</button>
          <button className="settings-ghost" onClick={() => setMainView('memory')}>长期记忆</button>
        </div>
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
  const initialized = useAppStore((state) => state.initialized)
  const locale = useAppStore((state) => state.locale)
  const mainView = useAppStore((state) => state.mainView)
  const sidebarCollapsed = useAppStore((state) => state.sidebarCollapsed)
  const isSessionView = mainView === 'chat' || mainView === 'trace'
  const chatMainRef = useRef<HTMLDivElement | null>(null)
  const [chatMainWidth, setChatMainWidth] = useState(() => window.innerWidth)
  // 便签卡默认展开；顶栏「⋯」直接开合它，不再弹旧的视图菜单
  const [sessionCardOpen, setSessionCardOpen] = useState(true)
  // 浮层模式的开关与宽屏分开记，收起侧栏变宽时不会被浮层的临时收起带跑
  const [sessionCardOverlayOpen, setSessionCardOverlayOpen] = useState(false)

  // 便签卡要和顶栏「⋯」菜单二选一，二者必须用同一个宽度断点，所以由布局实测决定
  useEffect(() => {
    const main = chatMainRef.current
    if (!main) return
    const measure = (): void => setChatMainWidth(main.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(main)
    return () => observer.disconnect()
  }, [active])
  // 窄一些的会话区把卡片降级成浮层，保证「⋯」按钮始终有可见反馈
  const sessionCardOverlay = chatMainWidth < 900
  // 浮层模式下默认收起，避免一进来就盖住正文；宽屏则按用户上次的开合状态显示
  const sessionCardVisible = isSessionView && (sessionCardOverlay ? sessionCardOverlayOpen : sessionCardOpen)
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
    syncSpinners(document)
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element) syncSpinners(node)
        }
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])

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
          {mainView === 'usage' ? <UsagePanel /> : mainView === 'memory' ? <MemoryPanel /> : <Welcome />}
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
          <Header
            sessionCardOpen={sessionCardVisible}
            onToggleSessionCard={() => {
              if (sessionCardOverlay) setSessionCardOverlayOpen((open) => !open)
              else setSessionCardOpen((open) => !open)
            }}
          />
          <ConnectionBanner />
          <ProjectTrustBanner />
          <div className="main-body">
            <div
              ref={chatMainRef}
              className={`chat-main ${mainView === 'trace' ? 'is-trace-view' : ''} ${
                sessionCardVisible ? 'has-session-card' : ''
              } ${sessionCardVisible && sessionCardOverlay ? 'is-card-overlay' : ''}`}
            >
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
              ) : mainView === 'usage' ? <UsagePanel />
              : mainView === 'memory' ? <MemoryPanel />
              : mainView === 'scheduled' ? (
                <>
                  <ScheduledTasksPanel />
                  <ApprovalDock />
                </>
              ) : (
                <ChatView />
              )}
              <SessionCard visible={sessionCardVisible} />
              {sessionCardVisible && sessionCardOverlay ? (
                <button
                  className="session-card-scrim"
                  type="button"
                  aria-label="收起会话便签"
                  onClick={() => setSessionCardOverlayOpen(false)}
                />
              ) : null}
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
