import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { ReviewState } from '../../../shared/protocol'
import { collectArtifacts } from '../lib/artifacts'
import { currentWorkspaceSlice, useAppStore, workspaceName } from '../store/app-store'
import { Icon } from './Icon'

/**
 * 会话便签卡：参照 dsh 的会话面板，显示当前项目、分支和文件变更。
 * 只挂在会话页（对话 / 轨迹）里，位置相对会话区域计算，开合右侧边栏时会跟着一起移动。
 */
const EMPTY_REVIEW: ReviewState = { repo: false, root: null, branch: null, files: [], changedFiles: 0 }

/** 家目录缩写成 ~，与 dsh 的会话面板一致；认不出来就原样返回 */
function shortPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+/, '~')
}

/** /Users/me/code/pi-desktop → ~/code */
function parentDir(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '')
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return index > 0 ? shortPath(trimmed.slice(0, index)) : ''
}

interface SessionCardProps {
  /** 由 App 按会话页与主区域宽度决定；不可见时不渲染也不拉数据 */
  visible: boolean
}

export function SessionCard({ visible }: SessionCardProps): ReactElement | null {
  const workspace = useAppStore((state) => state.active)
  const openSidePanel = useAppStore((state) => state.openSidePanel)
  const openArtifacts = useAppStore((state) => state.openArtifacts)
  const panelOpen = useAppStore((state) => state.panelState().open)
  const panelView = useAppStore((state) => state.panelState().view)
  // 只订阅需要的标量：流式输出时整条通道都在变，整片订阅会让卡片跟着每个 token 重渲染
  const project = useAppStore((state) => {
    if (!state.active) return ''
    return currentWorkspaceSlice(state)?.session?.cwd || state.active
  })
  const sessionFile = useAppStore((state) =>
    state.active ? (currentWorkspaceSlice(state)?.session?.file ?? null) : null
  )
  const streaming = useAppStore((state) =>
    state.active ? Boolean(currentWorkspaceSlice(state)?.streaming) : false
  )
  const messageCount = useAppStore((state) =>
    state.active ? (currentWorkspaceSlice(state)?.messages.length ?? 0) : 0
  )
  // 选择器只返回稳定引用，产物聚合放到 memo 里做；否则每次渲染都生成新数组会无限重渲染
  const messages = useAppStore((state) =>
    state.active ? currentWorkspaceSlice(state)?.messages : undefined
  )
  /**
   * 本会话产物里不进 git 的那部分（.gitignore 命中或未跟踪）。
   * 「本地变更」只认 git 工作区，这类文件在那里根本看不到，需要单独给一个入口。
   */
  const untracked = useMemo(
    () => (messages ? collectArtifacts(messages).filter((file) => file.ignored).length : 0),
    [messages]
  )

  const [review, setReview] = useState<ReviewState>(EMPTY_REVIEW)

  /** 请求回来时项目已经切走的话，别把上一个仓库的统计写进当前会话 */
  const projectRef = useRef(project)
  projectRef.current = project

  const refresh = useCallback((): void => {
    const target = projectRef.current
    if (!target) return
    void window.pi
      .gitReview(target)
      .then((next) => {
        if (projectRef.current === target) setReview(next)
      })
      .catch(() => {
        if (projectRef.current === target) setReview(EMPTY_REVIEW)
      })
  }, [])

  // 换项目先清掉旧统计，避免新会话顶着上一个仓库的分支和改动数
  useEffect(() => {
    setReview(EMPTY_REVIEW)
  }, [project])

  // 统计跟着会话走：切会话、一轮跑完、回到窗口时重算
  useEffect(() => {
    if (!visible || !project) return
    const timer = window.setTimeout(refresh, 300)
    return () => window.clearTimeout(timer)
  }, [visible, project, sessionFile, messageCount, streaming, refresh])

  useEffect(() => {
    if (!visible) return
    const onFocus = (): void => refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [visible, refresh])

  const gitRepo = review.repo === true && !review.error
  const branch = gitRepo ? review.branch : null
  const changedFiles = gitRepo ? review.changedFiles : 0
  const additions = gitRepo ? review.files.reduce((sum, file) => sum + (file.additions || 0), 0) : 0
  const deletions = gitRepo ? review.files.reduce((sum, file) => sum + (file.deletions || 0), 0) : 0

  if (!visible || !project) return null

  return (
    <aside className="session-card" aria-label="会话便签">
      <section className="session-card-section">
        <h2 className="session-card-heading">环境</h2>
        <button className="session-card-row" type="button" title={project} onClick={() => openSidePanel('files')}>
          <Icon name="folder" size={14} />
          <span className="session-card-main">
            <span className="session-card-name">{workspaceName(project)}</span>
            <span className="session-card-muted">{parentDir(project)}</span>
          </span>
        </button>
        {gitRepo ? (
          <div
            className="session-card-row is-static"
            title={branch ? `当前分支：${branch}` : '当前处于游离 HEAD'}
          >
            <Icon name="git-branch" size={14} />
            <span className="session-card-main">
              <span className="session-card-text">{branch ?? '游离 HEAD'}</span>
            </span>
          </div>
        ) : null}
        {gitRepo ? (
          <button
            className={`session-card-row ${panelOpen && panelView === 'review' ? 'is-active' : ''}`}
            type="button"
            title="工作区里未提交的改动，可能包含不是本会话改的文件"
            onClick={() => openSidePanel('review')}
          >
            <Icon name="file" size={14} />
            <span className="session-card-main">
              <span className="session-card-text">
                {changedFiles > 0 ? `本地变更 · ${changedFiles} 个文件` : '本地变更 · 无变更'}
              </span>
            </span>
            {changedFiles > 0 ? (
              <span className="session-card-diff">
                <span className="session-card-add">{`+${additions}`}</span>
                <span className="session-card-del">{`−${deletions}`}</span>
              </span>
            ) : null}
          </button>
        ) : null}
        {untracked > 0 ? (
          <button
            className="session-card-row"
            type="button"
            title="本会话输出、但不在 git 里的文件"
            onClick={() => openArtifacts({ untrackedOnly: true })}
          >
            <Icon name="layers" size={14} />
            <span className="session-card-main">
              <span className="session-card-text">{`输出文件 · ${untracked} 个文件`}</span>
            </span>
          </button>
        ) : null}
      </section>
    </aside>
  )
}
