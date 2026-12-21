import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import type { ReviewFile, ReviewFileDiff, ReviewState } from '../../../shared/protocol'
import { useAppStore } from '../store/app-store'
import { DiffView } from './DiffView'
import { Icon } from './Icon'

interface ReviewPanelProps {
  visible: boolean
}

const EMPTY_REVIEW: ReviewState = {
  repo: false,
  root: null,
  branch: null,
  files: [],
  changedFiles: 0
}

function statusLabel(file: ReviewFile): string {
  if (file.indexStatus === '?' || file.worktreeStatus === '?') return 'U'
  const status = file.indexStatus !== ' ' ? file.indexStatus : file.worktreeStatus
  return status.trim() || 'M'
}

function statusClass(file: ReviewFile): string {
  const status = statusLabel(file)
  if (status === 'A' || status === 'U') return 'is-added'
  if (status === 'D') return 'is-deleted'
  if (status === 'R' || status === 'C') return 'is-renamed'
  return 'is-modified'
}

function relativePath(path: string): string {
  const parts = path.split('/')
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : path
}

/** 文件所在工作树的绝对路径；老数据没有 root 时退回当前工作区 */
function fileRepo(file: ReviewFile, workspace: string | null): string | null {
  return file.root || workspace
}

/** 工作树里的文件要拼绝对路径，主检出沿用相对路径即可 */
function absoluteFile(file: ReviewFile, workspace: string | null): string {
  const repo = fileRepo(file, workspace)
  if (!repo) return file.path
  if (file.path.startsWith('/')) return file.path
  return `${repo.replace(/[\\/]+$/, '')}/${file.path}`
}

/**
 * 列表项的选中键。
 * 同一仓库的两个工作树可以各有一个 `a.txt`，只用相对路径会同时选中两条。
 */
function reviewKey(file: ReviewFile, workspace: string | null): string {
  return `${fileRepo(file, workspace) ?? ''}\u0000${file.path}`
}

export function ReviewPanel({ visible }: ReviewPanelProps): ReactElement {
  const workspace = useAppStore((state) => state.active)
  // 一轮跑完、切了会话，工作树里的改动就变了：订阅流式状态当刷新信号
  const streaming = useAppStore((state) => {
    const channel = state.activeChannels[state.active ?? '']
    const slice = channel ? state.slices[channel] : undefined
    return Boolean(slice?.streaming)
  })
  const openFilePanel = useAppStore((state) => state.openFilePanel)
  const [review, setReview] = useState<ReviewState>(EMPTY_REVIEW)
  const [selected, setSelected] = useState<string | null>(null)
  const [diff, setDiff] = useState<ReviewFileDiff | null>(null)
  const [loading, setLoading] = useState(false)
  const [diffLoading, setDiffLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const files = review.files
  const selectedFile = useMemo(
    () => files.find((file) => reviewKey(file, workspace) === selected) ?? null,
    [files, selected, workspace]
  )
  /** 主检出的分支名；用于判断某个条目是不是来自别的工作树 */
  const mainRoot = review.root
  const hasSiblingWorktree = files.some(
    (file) => !!file.root && !!mainRoot && file.root !== mainRoot
  )

  const refresh = useCallback(async (): Promise<void> => {
    if (!workspace) return
    setLoading(true)
    setError(null)
    try {
      const next = await window.pi.gitReview(workspace)
      setReview(next)
      if (next.error) setError(next.error)
      setSelected((current) => {
        const keys = next.files.map((file) => reviewKey(file, workspace))
        if (current && keys.includes(current)) return current
        return keys[0] ?? null
      })
    } catch (cause) {
      setError(String(cause))
      setReview(EMPTY_REVIEW)
    } finally {
      setLoading(false)
    }
  }, [workspace])

  useEffect(() => {
    if (!visible) return
    void refresh()
  }, [refresh, visible])

  // 面板开着时 agent 改完文件也要跟上：一轮结束（streaming 落回 false）后重读
  useEffect(() => {
    if (!visible || streaming) return
    void refresh()
  }, [refresh, visible, streaming])

  useEffect(() => {
    if (!visible) return
    const onFocus = (): void => void refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [visible, refresh])

  useEffect(() => {
    if (!visible || !workspace || !selectedFile) {
      setDiff(null)
      return
    }
    let cancelled = false
    setDiffLoading(true)
    void window.pi
      .gitReviewFile({
        // diff 要在文件所属的工作树里算：拿会话工作区去读别的 worktree 的路径，
        // 会得到「路径无效」或者一条空补丁。
        repo: fileRepo(selectedFile, workspace) ?? workspace,
        path: selectedFile.path,
        staged: selectedFile.staged,
        unstaged: selectedFile.unstaged
      })
      .then((next) => {
        if (!cancelled) setDiff(next)
      })
      .catch((cause) => {
        if (!cancelled) setDiff({ path: selectedFile.path, patch: '', stagedPatch: '', additions: 0, deletions: 0, binary: false, error: String(cause) })
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedFile, visible, workspace])

  const stage = async (file: ReviewFile, staged: boolean): Promise<void> => {
    if (!workspace) return
    setBusy(reviewKey(file, workspace))
    setError(null)
    try {
      // 暂存必须落到文件自己的仓库根，否则会把别的工作树的改动加到当前索引上
      const result = await window.pi.gitStage({
        repo: fileRepo(file, workspace) ?? workspace,
        path: file.path,
        staged
      })
      if (!result.ok) setError(result.error ?? '操作失败')
      await refresh()
    } catch (cause) {
      setError(String(cause))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="review-panel" aria-label="工作区变更">
      <header className="review-panel-head">
        <div className="review-panel-meta">
          <Icon name="git-branch" size={13} />
          <span className="review-panel-branch">{review.branch ?? '未检测到分支'}</span>
          <span className="review-panel-count">{`${review.changedFiles} 个变更`}</span>
          {hasSiblingWorktree ? (
            <span className="review-panel-count" title="包含同一仓库其它工作树里的改动">
              {`含其它工作树`}
            </span>
          ) : null}
        </div>
        <button
          className="icon-button"
          type="button"
          title="刷新变更"
          disabled={loading}
          onClick={() => void refresh()}
        >
          <Icon name="refresh" size={14} />
        </button>
      </header>

      {error ? <div className="review-panel-error">{error}</div> : null}

      {loading && files.length === 0 ? (
        <div className="file-panel-empty">
          <span className="spinner" />
          读取变更中…
        </div>
      ) : !review.repo ? (
        <div className="file-panel-empty">当前目录不是 git 仓库</div>
      ) : files.length === 0 ? (
        <div className="file-panel-empty">工作区没有未提交的变更</div>
      ) : (
        <div className="review-panel-body">
          <div className="review-file-list">
            {files.map((file) => (
              <div
                key={reviewKey(file, workspace)}
                className={`review-file ${selected === reviewKey(file, workspace) ? 'is-active' : ''}`}
              >
                <button
                  className="review-file-main"
                  type="button"
                  title={
                    file.root && mainRoot && file.root !== mainRoot
                      ? `${file.relativePath}\n${file.root}`
                      : file.relativePath
                  }
                  onClick={() => setSelected(reviewKey(file, workspace))}
                >
                  <span className={`review-file-status ${statusClass(file)}`}>{statusLabel(file)}</span>
                  <span className="review-file-name">{relativePath(file.relativePath)}</span>
                  {file.root && mainRoot && file.root !== mainRoot ? (
                    <span className="review-file-worktree" title={file.root}>
                      {file.branch || file.root.split('/').pop()}
                    </span>
                  ) : null}
                  <span className="review-file-stats">
                    {file.additions > 0 ? <span className="diff-add">+{file.additions}</span> : null}
                    {file.deletions > 0 ? <span className="diff-del">−{file.deletions}</span> : null}
                  </span>
                </button>
                <span className="review-file-actions">
                  {file.staged ? (
                    <button
                      className="review-file-action"
                      type="button"
                      title="取消暂存"
                      disabled={busy === reviewKey(file, workspace)}
                      onClick={() => void stage(file, true)}
                    >
                      <Icon name="minus" size={11} />
                    </button>
                  ) : null}
                  {file.unstaged ? (
                    <button
                      className="review-file-action"
                      type="button"
                      title="暂存文件"
                      disabled={busy === reviewKey(file, workspace)}
                      onClick={() => void stage(file, false)}
                    >
                      <Icon name="plus" size={11} />
                    </button>
                  ) : null}
                </span>
              </div>
            ))}
          </div>

          <div className="review-diff">
            {selectedFile ? (
              <div className="review-diff-head">
                <button
                  className="review-diff-path"
                  type="button"
                  title={absoluteFile(selectedFile, workspace)}
                  onClick={() => openFilePanel(absoluteFile(selectedFile, workspace))}
                >
                  {selectedFile.relativePath}
                </button>
                <span className="review-diff-tags">
                  {selectedFile.staged ? <span className="review-tag">已暂存</span> : null}
                  {selectedFile.unstaged ? <span className="review-tag">未暂存</span> : null}
                </span>
              </div>
            ) : null}
            {diffLoading ? (
              <div className="file-panel-empty">
                <span className="spinner" />
                读取 diff 中…
              </div>
            ) : diff?.error ? (
              <div className="file-panel-empty is-error">{diff.error}</div>
            ) : diff?.binary ? (
              <div className="file-panel-empty">二进制文件，不显示文本 diff</div>
            ) : (
              <>
                {diff?.stagedPatch ? (
                  <DiffView
                    diff={{
                      path: selectedFile?.path ?? null,
                      patch: diff.stagedPatch,
                      additions: diff.additions,
                      deletions: diff.deletions,
                      status: 'modified'
                    }}
                    cwd={review.root}
                  />
                ) : null}
                {diff?.patch ? (
                  <DiffView
                    diff={{
                      path: selectedFile?.path ?? null,
                      patch: diff.patch,
                      additions: diff.additions,
                      deletions: diff.deletions,
                      status: 'modified'
                    }}
                    cwd={review.root}
                  />
                ) : null}
                {!diff?.stagedPatch && !diff?.patch ? (
                  <div className="file-panel-empty">没有可显示的文本变更</div>
                ) : null}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
