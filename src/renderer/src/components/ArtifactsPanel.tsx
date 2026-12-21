import { useMemo, useState, type ReactElement } from 'react'
import { useAppStore, useWorkspace } from '../store/app-store'
import { collectArtifacts } from '../lib/artifacts'
import { DiffView } from './DiffView'
import { Icon } from './Icon'

/**
 * 本会话文件变更：把整个会话改过的文件固定汇总在一处。
 * 之前只能靠每轮末尾的「变更文件」往下翻，长会话里找不回自己到底动了哪些文件。
 */
export function ArtifactsPanel(): ReactElement {
  const { messages, sessionLoading } = useWorkspace()
  const workspace = useAppStore((state) => state.active)
  const setMainView = useAppStore((state) => state.setMainView)
  const openFilePanel = useAppStore((state) => state.openFilePanel)
  const referenceFiles = useAppStore((state) => state.referenceFiles)
  const showToast = useAppStore((state) => state.showToast)
  const [openPath, setOpenPath] = useState<string | null>(null)
  /** 从便签卡「输出文件」进来时只看被忽略的那些，默认看全部 */
  const untrackedOnly = useAppStore((state) => state.artifactsUntrackedOnly)
  const setArtifactsUntrackedOnly = useAppStore((state) => state.setArtifactsUntrackedOnly)

  const allArtifacts = useMemo(() => collectArtifacts(messages), [messages])
  const untrackedCount = useMemo(
    () => allArtifacts.filter((file) => file.ignored).length,
    [allArtifacts]
  )
  const artifacts = untrackedOnly
    ? allArtifacts.filter((file) => file.ignored)
    : allArtifacts

  const relative = (path: string): string => {
    if (workspace && path.startsWith(workspace)) {
      return path.slice(workspace.length).replace(/^[/\\]/, '')
    }
    return path.split(/[/\\]/).slice(-2).join('/')
  }

  /** 字节数转成好读的大小，二进制产物用得到 */
  const formatBytes = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  /** 产物里存的是绝对路径，直接交给系统即可 */
  const absolute = (path: string): string => path

  /** 二进制产物没有行数，只有字节数：优先用快照记录的大小 */
  const sizeOf = (file: { size?: number; additions: number }): number =>
    typeof file.size === 'number' && file.size > 0 ? file.size : file.additions

  /**
   * 产物里的文件可能来自已经清理的 worktree，磁盘上读不到；
   * 点击路径优先在产物内展开记录的 patch，避免右侧文件面板报 ENOENT。
   */
  const showArtifact = (file: { path: string; patch: string; binary: boolean }): void => {
    if (file.patch) {
      setOpenPath(openPath === file.path ? null : file.path)
      return
    }
    // 二进制产物（Excel/PDF）在文件面板里也读不出内容，直接交给系统应用
    if (file.binary) {
      openWithEditor(file.path)
      return
    }
    openFilePanel(file.path)
  }

  const openWithEditor = (path: string): void => {
    void window.pi.openPath(absolute(path)).then((error) => {
      if (error) showToast(error, 'error')
    })
  }

  if (sessionLoading) {
    return (
      <div className="artifacts-empty">
        <span className="spinner" />
        加载中…
      </div>
    )
  }

  if (artifacts.length === 0) {
    return (
      <div className="artifacts-empty">
        <Icon name="box" size={20} />
        <p>这个会话还没有改动文件</p>
        <button type="button" className="trace-back" onClick={() => setMainView('chat')}>
          回到对话
        </button>
      </div>
    )
  }

  // 二进制产物的 additions 存的是字节数，混进行数合计会得出离谱的数字
  const added = artifacts.reduce((sum, file) => sum + (file.binary ? 0 : file.additions), 0)
  const removed = artifacts.reduce((sum, file) => sum + (file.binary ? 0 : file.deletions), 0)

  return (
    <div className="artifacts-panel">
      <div className="artifacts-head">
        <div className="artifacts-title">
          {untrackedOnly ? '输出文件' : '本会话文件变更'}
          <span className="artifacts-sub">
            {`${artifacts.length} 个文件 · +${added} −${removed}`}
          </span>
        </div>
        <div className="artifacts-head-actions">
          {/* 被 .gitignore 排除的产物不在「本地变更」里，单独给一个筛选开关 */}
          {untrackedCount > 0 && untrackedOnly ? (
            <button
              type="button"
              className="trace-back"
              onClick={() => setArtifactsUntrackedOnly(false)}
            >
              显示全部
            </button>
          ) : null}
          {untrackedCount > 0 && !untrackedOnly ? (
            <button
              type="button"
              className="trace-back"
              onClick={() => setArtifactsUntrackedOnly(true)}
            >
              {`只看输出文件 ${untrackedCount}`}
            </button>
          ) : null}
          <button type="button" className="trace-back" onClick={() => setMainView('chat')}>
            <Icon name="chevron-left" size={12} />
            回到对话
          </button>
        </div>
      </div>
      <div className="artifacts-list">
        {artifacts.map((file) => (
          <div className="artifact" key={file.path}>
            <div className="artifact-row">
              <Icon name="file" size={12} />
              <button
                className="artifact-path mono"
                type="button"
                title={file.path}
                onClick={() => showArtifact(file)}
              >
                {relative(file.path)}
              </button>
              <span className={`tag ${file.status === 'added' ? 'is-accent' : ''}`}>
                {file.status === 'added' ? '新增' : '修改'}
              </span>
              {/* 被 .gitignore 排除的产物照样列出来，只是标明它不进仓库 */}
              {file.ignored ? <span className="tag is-muted">已忽略</span> : null}
              {/* 二进制产物没有行号概念，显示大小比显示「+字节数」有意义 */}
              {file.binary ? (
                <span className="artifact-size">{formatBytes(sizeOf(file))}</span>
              ) : (
                <>
                  <span className="diff-add">+{file.additions}</span>
                  <span className="diff-del">−{file.deletions}</span>
                </>
              )}
              {file.lastTurn > 0 ? (
                <span className="artifact-turn">{`第 ${file.lastTurn} 轮`}</span>
              ) : null}
              <button
                className="artifact-ref"
                type="button"
                title="引用到对话"
                onClick={() => referenceFiles([relative(file.path)])}
              >
                <Icon name="quote" size={11} />
              </button>
              <button
                className="artifact-ref"
                type="button"
                title="用编辑器打开"
                onClick={() => openWithEditor(file.path)}
              >
                <Icon name="external" size={11} />
              </button>
              <button
                className="artifact-ref"
                type="button"
                title="在 Finder 中显示"
                onClick={() => {
                  void window.pi.showInFolder(absolute(file.path)).then((error) => {
                    if (error) showToast(error, 'error')
                  })
                }}
              >
                <Icon name="folder" size={11} />
              </button>
              <button
                className="artifact-toggle"
                type="button"
                disabled={!file.patch}
                onClick={() => setOpenPath(openPath === file.path ? null : file.path)}
              >
                {openPath === file.path ? '收起' : 'Diff'}
              </button>
            </div>
            {openPath === file.path && file.patch ? (
              <DiffView
                diff={{
                  path: file.path,
                  patch: file.patch,
                  additions: file.additions,
                  deletions: file.deletions
                }}
                cwd={workspace}
              />
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}
