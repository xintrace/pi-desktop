import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useAppStore, DEFAULT_FILE_PANEL_WIDTH } from '../store/app-store'
import { FileViewer } from './FileViewer'
import { Icon } from './Icon'
import { TerminalPanel } from './TerminalPanel'
import { BrowserPanel } from './BrowserPanel'
import { ReviewPanel } from './ReviewPanel'
import { SessionTreePanel } from './SessionTreePanel'
import { SubagentsPanel } from './SubagentsPanel'
import { TasksPanel } from './TasksPanel'
import { ArtifactsPanel } from './ArtifactsPanel'
import { MAIN_VIEWS } from '../lib/views'
import { SIDE_PANEL_MAIN_VIEWS, type SidePanelMainView } from '../../../shared/protocol'

interface TreeMenu {
  x: number
  y: number
  path: string
  name: string
  /** 目录只能引用，不能在文件面板里「打开」 */
  dir: boolean
}

interface FilePanelProps {
  /** 命令面板是 App 的局部状态，打开时要让原生浏览器视图暂时隐藏 */
  commandPaletteOpen?: boolean
}

export function FilePanel({ commandPaletteOpen = false }: FilePanelProps): ReactElement | null {
  // 侧边栏状态按会话保存：切换会话时各自保留自己的标签和视图
  const panel = useAppStore((state) => state.panelState())
  const webRuntime = window.pi.runtime === 'web'
  const open = panel.open
  // Web 版不暴露终端和内置浏览器；工作区变更与便签卡视图照常可用
  const sidePanelView =
    webRuntime &&
    panel.view !== 'review' &&
    !SIDE_PANEL_MAIN_VIEWS.includes(panel.view as SidePanelMainView)
      ? 'files'
      : panel.view
  const viewTabs = panel.viewTabs
  const setSidePanelView = useAppStore((state) => state.setSidePanelView)
  const filesTabOpen = panel.filesTabOpen
  const reviewTabOpen = panel.reviewTabOpen
  const browserTabOpen = panel.browserTabOpen
  const allTerminalTabs = useAppStore((state) => state.terminalTabs)
  const owner = useAppStore((state) => state.panelKey())
  const terminalTabs = useMemo(
    () => (webRuntime ? [] : allTerminalTabs.filter((tab) => tab.owner === owner)),
    [allTerminalTabs, owner, webRuntime]
  )
  const activeTerminalId = panel.activeTerminalId
  const closeSidePanelTab = useAppStore((state) => state.closeSidePanelTab)
  const openTerminalTab = useAppStore((state) => state.openTerminalTab)
  const openBrowser = useAppStore((state) => state.openBrowser)
  const activateTerminalTab = useAppStore((state) => state.activateTerminalTab)
  const closeTerminalTab = useAppStore((state) => state.closeTerminalTab)
  const openFiles = panel.openFiles
  const activeFile = panel.activeFile
  const previews = useAppStore((state) => state.filePreviews)
  const previewLoading = useAppStore((state) => state.filePreviewLoading)
  const treeEntries = useAppStore((state) => state.treeEntries)
  const treeLoading = useAppStore((state) => state.treeLoading)
  const workspace = useAppStore((state) => state.active)
  const openFilePanel = useAppStore((state) => state.openFilePanel)
  const activateFile = useAppStore((state) => state.activateFile)
  const closeFile = useAppStore((state) => state.closeFile)
  const reloadFile = useAppStore((state) => state.reloadFile)
  const loadTree = useAppStore((state) => state.loadTree)
  const refreshTree = useAppStore((state) => state.refreshTree)
  const referenceFiles = useAppStore((state) => state.referenceFiles)
  const showToast = useAppStore((state) => state.showToast)
  const quoteText = useAppStore((state) => state.quoteText)
  const width = useAppStore((state) => state.filePanelWidth)
  const setFilePanelWidth = useAppStore((state) => state.setFilePanelWidth)
  const settingsOpen = useAppStore((state) => state.settingsOpen)
  const toolsOpen = useAppStore((state) => state.toolsOpen)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [menu, setMenu] = useState<TreeMenu | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  /** 全屏查看：文件面板铺满整个窗口 */
  const [fullscreen, setFullscreen] = useState(false)
  const [selection, setSelection] = useState<{ x: number; y: number; bottom: number; text: string } | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  /** 拖拽调整宽度中 */
  const [resizing, setResizing] = useState(false)

  // 目录树的展开状态属于某个项目，切换项目后收起，避免同名路径串到别的项目
  useEffect(() => {
    setExpanded(new Set())
  }, [workspace])

  // 拖拽调宽：从面板左边缘往左拖是变宽，所以用窗口右边界减鼠标位置
  useEffect(() => {
    if (!resizing) return
    const onMove = (event: MouseEvent): void => {
      setFilePanelWidth(window.innerWidth - event.clientX)
    }
    const onUp = (event: MouseEvent): void => {
      setResizing(false)
      setFilePanelWidth(window.innerWidth - event.clientX, true)
    }
    // 拖动时禁止选中文本，否则会选到面板里的内容
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => {
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
  }, [resizing, setFilePanelWidth])

  // 全屏时 Esc 退出；面板关闭时也复位，避免下次打开还是全屏
  useEffect(() => {
    if (!fullscreen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setFullscreen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [fullscreen])

  useEffect(() => {
    if (!open || sidePanelView !== 'files') setFullscreen(false)
  }, [open, sidePanelView])

  useEffect(() => {
    if (!menu) return
    const close = (event: Event): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      setMenu(null)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(null)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [menu])

  useEffect(() => {
    if (!open || sidePanelView !== 'files' || activeFile !== null) return
    if (treeEntries[''] === undefined && !treeLoading['']) loadTree('')
  }, [open, sidePanelView, activeFile, treeEntries, treeLoading, loadTree])

  // 切回会话时预览缓存可能已被项目切换清空，这里按需重新读取当前文件
  useEffect(() => {
    if (!open || sidePanelView !== 'files' || !activeFile) return
    if (previews[activeFile] || previewLoading[activeFile]) return
    reloadFile(activeFile)
  }, [open, sidePanelView, activeFile, previews, previewLoading, reloadFile])

  const preview = activeFile ? previews[activeFile] : undefined
  const loading = activeFile ? !!previewLoading[activeFile] : false
  const absolutePath = (path: string): string => {
    if (!workspace || !path) return ''
    if (path.startsWith('/')) return path
    return `${workspace.replace(/\/$/, '')}/${path}`
  }
  // 选区靠近面板顶部时把浮层放到下方，避免压住标签栏
  const selectionBelow = !!selection && selection.y < 120
  const isHome = sidePanelView === 'home'
  const hasTabs =
    filesTabOpen ||
    reviewTabOpen ||
    openFiles.length > 0 ||
    viewTabs.length > 0 ||
    (!webRuntime && (terminalTabs.length > 0 || browserTabOpen))
  const showHeader = !isHome || hasTabs

  const toggleDir = (path: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
    if (treeEntries[path] === undefined && !treeLoading[path]) loadTree(path)
  }

  /** 在文件内容里框选文字后浮出「引用到对话」 */
  const onSelectText = (event: React.MouseEvent<HTMLElement>): void => {
    const selection = window.getSelection()
    const text = selection?.toString().trim()
    if (!selection || !text) {
      setSelection(null)
      return
    }
    const range = selection.getRangeAt(0)
    if (!event.currentTarget.contains(range.commonAncestorContainer)) {
      setSelection(null)
      return
    }
    const rect = range.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) {
      setSelection(null)
      return
    }
    setSelection({ x: rect.left + rect.width / 2, y: rect.top, bottom: rect.bottom, text })
  }

  const renderEntries = (path: string, depth: number): ReactElement[] => {
    const rows: ReactElement[] = []
    for (const entry of treeEntries[path] ?? []) {
      const isDir = entry.type === 'dir'
      const isOpen = expanded.has(entry.path)
      rows.push(
        <div
          key={entry.path}
          className={`tree-row-wrap ${hovered === entry.path ? 'is-hover' : ''}`}
          onMouseEnter={() => setHovered(entry.path)}
          onMouseLeave={() => setHovered((current) => (current === entry.path ? null : current))}
        >
          <button
            className={`tree-row ${isDir ? 'is-dir' : ''}`}
            type="button"
            style={{ paddingLeft: 6 + depth * 14 }}
            title={entry.path}
            onClick={() => (isDir ? toggleDir(entry.path) : openFilePanel(entry.path))}
            onContextMenu={(event) => {
              event.preventDefault()
              setMenu({ x: event.clientX, y: event.clientY, path: entry.path, name: entry.name, dir: isDir })
            }}
          >
            {isDir ? (
              <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={11} />
            ) : (
              <span className="tree-spacer" />
            )}
            <Icon name={isDir ? 'folder' : 'file'} size={13} />
            <span className="tree-name">{entry.name}</span>
          </button>
          {/* 文件和目录都可以引用到对话 */}
          <button
            className="tree-ref"
            type="button"
            title="用编辑器打开"
            onClick={(event) => {
              event.stopPropagation()
              void window.pi.openPath(absolutePath(entry.path)).then((error) => {
                if (error) showToast(error, 'error')
              })
            }}
          >
            <Icon name="external" size={11} />
          </button>
          <button
            className="tree-ref"
            type="button"
            title="引用到对话"
            onClick={(event) => {
              event.stopPropagation()
              referenceFiles([entry.path])
            }}
          >
            <Icon name="quote" size={11} />
          </button>
        </div>
      )
      if (isDir && isOpen) {
        if (treeLoading[entry.path]) {
          rows.push(
            <div
              key={`${entry.path}:loading`}
              className="tree-loading"
              style={{ paddingLeft: 24 + depth * 14 }}
            >
              读取中…
            </div>
          )
        } else {
          rows.push(...renderEntries(entry.path, depth + 1))
        }
      }
    }
    return rows
  }

  return (
    <aside
      className={`file-panel ${fullscreen && open ? 'is-fullscreen' : ''} ${
        resizing ? 'is-resizing' : ''
      } ${open ? '' : 'is-hidden'}`}
      aria-hidden={!open}
      style={fullscreen && open ? undefined : { width: open ? `${width}px` : 0 }}
    >
      {/* 拖拽把手：贴左边缘，全屏时不需要 */}
      {fullscreen ? null : (
        <div
          className="file-panel-resizer"
          role="separator"
          aria-orientation="vertical"
          title="拖动调整宽度"
          onMouseDown={(event) => {
            event.preventDefault()
            setResizing(true)
          }}
          onDoubleClick={() => setFilePanelWidth(DEFAULT_FILE_PANEL_WIDTH, true)}
        />
      )}
      {showHeader ? (
        <header className="file-panel-head">
          <div className="file-panel-tabs">
            {filesTabOpen ? (
              <div className={`file-tab ${sidePanelView === 'files' && !activeFile ? 'is-active' : ''}`}>
                <button className="file-tab-label" type="button" onClick={() => setSidePanelView('files')}>
                  <Icon name="folder" size={12} />
                  文件
                </button>
                <button
                  className="file-tab-close"
                  type="button"
                  title="关闭文件标签"
                  onClick={(event) => {
                    event.stopPropagation()
                    closeSidePanelTab({ kind: 'files' })
                  }}
                >
                  <Icon name="x" size={10} />
                </button>
              </div>
            ) : null}
            {reviewTabOpen ? (
              <div className={`file-tab ${sidePanelView === 'review' ? 'is-active' : ''}`}>
                <button className="file-tab-label" type="button" onClick={() => setSidePanelView('review')}>
                  <Icon name="git-branch" size={12} />
                  变更
                </button>
                <button
                  className="file-tab-close"
                  type="button"
                  title="关闭变更标签"
                  onClick={(event) => {
                    event.stopPropagation()
                    closeSidePanelTab({ kind: 'review' })
                  }}
                >
                  <Icon name="x" size={10} />
                </button>
              </div>
            ) : null}
            {openFiles.map((path) => (
              <div
                key={path}
                className={`file-tab ${sidePanelView === 'files' && activeFile === path ? 'is-active' : ''}`}
                title={path}
              >
                <button className="file-tab-label" type="button" onClick={() => activateFile(path)}>
                  <Icon name="file" size={12} />
                  {path.split('/').pop()}
                </button>
                <button
                  className="file-tab-close"
                  type="button"
                  title="关闭文件标签"
                  onClick={(event) => {
                    event.stopPropagation()
                    closeFile(path)
                  }}
                >
                  <Icon name="x" size={10} />
                </button>
              </div>
            ))}
            {terminalTabs.map((tab) => (
              <div
                key={tab.id}
                className={`file-tab ${sidePanelView === 'terminal' && activeTerminalId === tab.id ? 'is-active' : ''}`}
              >
                <button className="file-tab-label" type="button" onClick={() => activateTerminalTab(tab.id)}>
                  <Icon name="terminal" size={12} />
                  {tab.label}
                </button>
                <button
                  className="file-tab-close"
                  type="button"
                  title="关闭终端标签"
                  onClick={(event) => {
                    event.stopPropagation()
                    closeTerminalTab(tab.id)
                  }}
                >
                  <Icon name="x" size={10} />
                </button>
              </div>
            ))}
            {viewTabs.map((viewId) => {
              const meta = MAIN_VIEWS.find((item) => item.id === viewId)
              if (!meta) return null
              return (
                <div key={viewId} className={`file-tab ${sidePanelView === viewId ? 'is-active' : ''}`}>
                  <button className="file-tab-label" type="button" onClick={() => setSidePanelView(viewId)}>
                    <Icon name={meta.icon} size={12} />
                    {meta.label}
                  </button>
                  <button
                    className="file-tab-close"
                    type="button"
                    title={`关闭${meta.label}标签`}
                    onClick={(event) => {
                      event.stopPropagation()
                      closeSidePanelTab({ kind: 'view', view: viewId })
                    }}
                  >
                    <Icon name="x" size={10} />
                  </button>
                </div>
              )
            })}
            {!webRuntime && browserTabOpen ? (
              <div className={`file-tab ${sidePanelView === 'browser' ? 'is-active' : ''}`}>
                <button className="file-tab-label" type="button" onClick={() => setSidePanelView('browser')}>
                  <Icon name="globe" size={12} />
                  浏览器
                </button>
                <button
                  className="file-tab-close"
                  type="button"
                  title="关闭浏览器标签"
                  onClick={(event) => {
                    event.stopPropagation()
                    closeSidePanelTab({ kind: 'browser' })
                  }}
                >
                  <Icon name="x" size={10} />
                </button>
              </div>
            ) : null}
            {webRuntime ? null : (
              <button
                className={`file-tab-add ${isHome ? 'is-active' : ''}`}
                type="button"
                title="新建标签页"
                onClick={() => setSidePanelView('home')}
              >
                <Icon name="plus" size={13} />
              </button>
            )}
          </div>
          <div className="file-panel-actions">
            {/* 当前文件交给设置里的默认编辑器 */}
            {sidePanelView === 'files' && activeFile ? (
              <button
                className="icon-button"
                type="button"
                title="用编辑器打开"
                onClick={() => {
                  void window.pi.openPath(absolutePath(activeFile)).then((error) => {
                    if (error) showToast(error, 'error')
                  })
                }}
              >
                <Icon name="external" size={14} />
              </button>
            ) : null}
            {sidePanelView === 'files' ? (
              <button
                className="icon-button"
                type="button"
                title="刷新"
                onClick={() => (activeFile ? reloadFile(activeFile) : refreshTree())}
              >
                <Icon name="refresh" size={14} />
              </button>
            ) : null}
            {/* 全屏只对文件有意义：目录树本身就是列表，没有全屏的必要 */}
            {sidePanelView === 'files' && activeFile ? (
              <button
                className={`icon-button ${fullscreen ? 'is-active' : ''}`}
                type="button"
                title={fullscreen ? '退出全屏' : '全屏查看'}
                onClick={() => setFullscreen(!fullscreen)}
              >
                <Icon name={fullscreen ? 'collapse' : 'expand'} size={14} />
              </button>
            ) : null}
          </div>
        </header>
      ) : null}

      {/* 所有会话的终端都保持挂载：切换会话或项目时进程不中断，切回来原样恢复 */}
      {webRuntime ? null : allTerminalTabs.map((tab) => {
        const visible =
          open &&
          sidePanelView === 'terminal' &&
          activeTerminalId === tab.id &&
          tab.owner === owner
        return (
          <div key={tab.id} className="side-panel-terminal" hidden={!visible}>
            <TerminalPanel visible={visible} showTabs={false} workspace={tab.workspace} />
          </div>
        )
      })}
      {isHome ? (
        <div className="side-panel-home">
          <div className="side-panel-cards">
            <button className="side-panel-card" type="button" onClick={() => setSidePanelView('files')}>
              <Icon name="folder" size={18} />
              <span>文件</span>
            </button>
            <button
              className="side-panel-card web-unsupported"
              type="button"
              onClick={openTerminalTab}
            >
              <Icon name="terminal" size={18} />
              <span>终端</span>
            </button>
            <button
              className="side-panel-card is-wide web-unsupported"
              type="button"
              onClick={() => openBrowser()}
            >
              <Icon name="globe" size={18} />
              <span>浏览器</span>
            </button>
            <button className="side-panel-card is-wide" type="button" onClick={() => setSidePanelView('review')}>
              <Icon name="git-branch" size={18} />
              <span>变更</span>
            </button>
          </div>
        </div>
      ) : sidePanelView === 'files' ? (
        activeFile ? (
          <div className="file-panel-body">
            {loading ? (
              <div className="file-panel-empty">
                <span className="spinner" />
                读取中…
              </div>
            ) : !preview ? (
              <div className="file-panel-empty">点击对话中的文件查看内容</div>
            ) : preview.error ? (
              <div className="file-panel-empty is-error">{preview.error}</div>
            ) : (
              <FileViewer
                preview={preview}
                path={activeFile}
                workspaceRoot={workspace}
                onSelectText={onSelectText}
              />
            )}
          </div>
        ) : (
          <div className="file-panel-body">
            {treeLoading[''] && (treeEntries[''] ?? []).length === 0 ? (
              <div className="file-panel-empty">
                <span className="spinner" />
                读取中…
              </div>
            ) : treeEntries[''] !== undefined && treeEntries[''].length === 0 ? (
              <div className="file-panel-empty">目录为空</div>
            ) : (
              <div className="tree-list">{renderEntries('', 0)}</div>
            )}
          </div>
        )
      ) : sidePanelView === 'review' ? (
        <ReviewPanel visible={open} />
      ) : sidePanelView === 'tree' ? (
        <SessionTreePanel />
      ) : sidePanelView === 'subagents' ? (
        <SubagentsPanel />
      ) : sidePanelView === 'tasks' ? (
        <TasksPanel />
      ) : sidePanelView === 'artifacts' ? (
        <ArtifactsPanel />
      ) : sidePanelView === 'browser' ? (
        <BrowserPanel
          visible={open}
          blocked={settingsOpen || toolsOpen || commandPaletteOpen}
        />
      ) : null}
      {selection ? (
        <div
          className={`selection-quote panel-quote ${selectionBelow ? 'is-below' : ''}`}
          style={{
            left: Math.max(8, Math.min(selection.x, window.innerWidth - 150)),
            top: selectionBelow ? selection.bottom + 6 : selection.y - 6
          }}
        >
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              quoteText(selection.text)
              setSelection(null)
              window.getSelection()?.removeAllRanges()
            }}
          >
            <Icon name="quote" size={12} />
            引用到对话
          </button>
        </div>
      ) : null}
      {menu ? (
        <div
          className="session-menu"
          ref={menuRef}
          style={{ left: Math.min(menu.x, window.innerWidth - 200), top: menu.y }}
        >
          <button
            type="button"
            onClick={() => {
              referenceFiles([menu.path])
              setMenu(null)
            }}
          >
            <Icon name="quote" size={12} />
            引用到对话
          </button>
          {menu.dir ? null : (
            <button
              type="button"
              onClick={() => {
                openFilePanel(menu.path)
                setMenu(null)
              }}
            >
              <Icon name="file" size={12} />
              在文件面板打开
            </button>
          )}
          {menu.dir ? null : (
            <button
              type="button"
              onClick={() => {
                void window.pi.openPath(absolutePath(menu.path)).then((error) => {
                  if (error) showToast(error, 'error')
                })
                setMenu(null)
              }}
            >
              <Icon name="external" size={12} />
              用编辑器打开
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void window.pi.showInFolder(absolutePath(menu.path)).then((error) => {
                if (error) showToast(error, 'error')
              })
              setMenu(null)
            }}
          >
            <Icon name="folder" size={12} />
            在 Finder 中显示
          </button>
        </div>
      ) : null}
    </aside>
  )
}
