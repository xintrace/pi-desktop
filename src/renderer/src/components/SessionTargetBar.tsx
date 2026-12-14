import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import type { GitRepoInfo } from '../../../shared/protocol'
import { SCRATCH_WORKSPACE } from '../../../shared/protocol'
import { resolveWorkspace, useAppStore, useWorkspace, workspaceName } from '../store/app-store'
import { Icon } from './Icon'

/**
 * 输入框上方的「会话落点」卡片：
 * 面包屑形式展示 项目 › 分支，可切换项目、切分支、新建分支、勾选 worktree。
 * 选择在下一次「新建会话」时生效，不打断当前对话。
 * 对话一旦开始就隐藏，避免占用阅读空间。
 */
export function SessionTargetBar(): ReactElement | null {
  const active = useAppStore((state) => state.active)
  const recentWorkspaces = useAppStore((state) => state.recentWorkspaces)
  const defaultWorkspace = useAppStore((state) => state.defaultWorkspace)
  const scratchWorkspace = useAppStore((state) => state.scratchWorkspace)
  const target = useAppStore((state) => state.sessionTarget)
  const setSessionTarget = useAppStore((state) => state.setSessionTarget)
  const setDefaultWorkspace = useAppStore((state) => state.setDefaultWorkspace)
  const chooseWorkspace = useAppStore((state) => state.chooseWorkspace)
  const { messages, streaming } = useWorkspace()

  const [git, setGit] = useState<GitRepoInfo | null>(null)
  const [open, setOpen] = useState<'project' | 'branch' | null>(null)
  const [addingBranch, setAddingBranch] = useState(false)
  const [branchDraft, setBranchDraft] = useState('')
  const rootRef = useRef<HTMLDivElement | null>(null)
  /** 分支下拉比项目下拉宽，靠自己的位置修正贴住窗口两侧，避免窄窗口里顶出去 */
  const branchMenuRef = useRef<HTMLDivElement | null>(null)
  /** 记录上一次读取 git 信息的项目，用于判断是否换了仓库 */
  const lastProject = useRef<string | null>(null)

  // 落点只由「默认工作区设置」决定：设了就跟着它，没设就跟随当前项目
  const project = resolveWorkspace(defaultWorkspace, scratchWorkspace, active)
  const scratchDefault = defaultWorkspace === SCRATCH_WORKSPACE
  const isScratch = !!project && !!scratchWorkspace && project === scratchWorkspace
  const isRepo = !!git?.repo && !isScratch
  const branch = target.newBranch.trim() || target.branch || git?.branch || ''
  const gitStatus: string[] = []
  if (git?.dirty) gitStatus.push(`${git.changedFiles ?? 0} 个改动`)
  // 已经聊起来就不再需要选择落点
  const conversationStarted = streaming || messages.some((item) => item.kind !== 'notice')

  useEffect(() => {
    let cancelled = false
    if (!project || isScratch) {
      setGit(null)
      return
    }
    window.pi
      .gitInfo(project)
      .then((info) => {
        if (cancelled) return
        setGit(info)
        if (!info.repo) return
        // 换了项目就跟着换成该仓库的当前分支；同一项目内保留用户手选的分支
        const switchedProject = lastProject.current !== project
        lastProject.current = project
        const current = useAppStore.getState().sessionTarget
        if (switchedProject || !current.branch) {
          setSessionTarget({ branch: info.branch ?? info.branches[0] ?? '', newBranch: '' })
        }
      })
      .catch(() => {
        if (!cancelled) setGit({ repo: false, branch: null, branches: [], error: '读取 git 信息失败' })
      })
    return () => {
      cancelled = true
    }
  }, [project, setSessionTarget])

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      if (rootRef.current?.contains(event.target as Node)) return
      setOpen(null)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // 分支下拉更宽，默认右对齐触发的按钮会顶出窗口：量出实际位置后整体挪回可视区
  useLayoutEffect(() => {
    const menu = branchMenuRef.current
    if (open !== 'branch' || !menu) return
    const place = (): void => {
      menu.style.left = '0px'
      const rect = menu.getBoundingClientRect()
      const overRight = rect.right - (window.innerWidth - 8)
      const overLeft = 8 - rect.left
      const shift = overRight > 0 ? -overRight : overLeft > 0 ? overLeft : 0
      menu.style.left = `${shift}px`
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open, git?.branches.length, addingBranch])

  if (!project || conversationStarted) return null

  const commitNewBranch = (): void => {
    const name = branchDraft.trim()
    setAddingBranch(false)
    setBranchDraft('')
    setOpen(null)
    if (!name) return
    setSessionTarget({ newBranch: name, branch: name })
  }

  return (
    <div className="target-bar" ref={rootRef}>
      <div className="target-trail">
        <div className="target-item-wrap">
          <button
            className={`target-item ${open === 'project' ? 'is-open' : ''}`}
            type="button"
            title={isScratch ? '默认工作区（不属于任何项目）' : project}
            onClick={() => setOpen(open === 'project' ? null : 'project')}
          >
            <Icon name="folder" size={13} />
            <span className="target-item-text">
              {isScratch ? '默认工作区' : workspaceName(project)}
            </span>
          </button>
          {open === 'project' ? (
            <div className="target-menu">
              {/* 这里每一行都是「新建会话的默认落点」，勾选表示当前默认 */}
              <button
                className={`target-option ${!defaultWorkspace ? 'is-active' : ''}`}
                type="button"
                title="新建会话落在当前打开的项目"
                onClick={() => {
                  setOpen(null)
                  setSessionTarget({ branch: '', newBranch: '' })
                  setDefaultWorkspace(null)
                }}
              >
                <Icon name="monitor" size={12} />
                <span className="target-option-text">跟随当前项目</span>
                {!defaultWorkspace ? <Icon name="check" size={12} /> : null}
              </button>
              <button
                className={`target-option ${scratchDefault ? 'is-active' : ''}`}
                type="button"
                title={scratchWorkspace ?? undefined}
                onClick={() => {
                  setOpen(null)
                  setSessionTarget({ branch: '', newBranch: '' })
                  setDefaultWorkspace(SCRATCH_WORKSPACE)
                }}
              >
                <Icon name="folder" size={12} />
                <span className="target-option-text">默认工作区</span>
                {scratchDefault ? <Icon name="check" size={12} /> : null}
              </button>
              {recentWorkspaces.map((path) => {
                const selected = defaultWorkspace === path
                return (
                  <button
                    key={path}
                    className={`target-option ${selected ? 'is-active' : ''}`}
                    type="button"
                    title={path}
                    onClick={() => {
                      setOpen(null)
                      setSessionTarget({ branch: '', newBranch: '' })
                      setDefaultWorkspace(path)
                    }}
                  >
                    <Icon name="folder" size={12} />
                    <span className="target-option-text">{workspaceName(path)}</span>
                    {selected ? <Icon name="check" size={12} /> : null}
                  </button>
                )
              })}
              <div className="target-menu-sep" />
              <button
                className="target-option"
                type="button"
                onClick={() => {
                  setOpen(null)
                  void chooseWorkspace()
                }}
              >
                <Icon name="plus" size={12} />
                <span>打开其他项目…</span>
              </button>
            </div>
          ) : null}
        </div>

        {isRepo ? (
          <>
            <div className="target-item-wrap">
              <button
                className={`target-item is-branch ${open === 'branch' ? 'is-open' : ''}`}
                type="button"
                title={branch ? `分支 ${branch}${gitStatus.length ? ` · ${gitStatus.join(' · ')}` : ''}` : '选择分支'}
                onClick={() => setOpen(open === 'branch' ? null : 'branch')}
              >
                <Icon name="git-branch" size={13} />
                <span className="target-item-text">{branch || '分支'}</span>
              </button>
              {open === 'branch' ? (
                <div className="target-menu is-branch" ref={branchMenuRef}>
                  {(git?.branches ?? []).map((name) => (
                    <button
                      key={name}
                      className={`target-option ${branch === name ? 'is-active' : ''}`}
                      type="button"
                      onClick={() => {
                        setOpen(null)
                        setSessionTarget({ branch: name, newBranch: '' })
                      }}
                    >
                      <Icon name="git-branch" size={12} />
                      <span className="target-option-text">{name}</span>
                      {branch === name ? <Icon name="check" size={12} /> : null}
                    </button>
                  ))}
                  <div className="target-menu-sep" />
                  {addingBranch ? (
                    <input
                      className="target-branch-input"
                      autoFocus
                      value={branchDraft}
                      placeholder="新分支名"
                      onChange={(event) => setBranchDraft(event.target.value)}
                      onBlur={commitNewBranch}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          commitNewBranch()
                        } else if (event.key === 'Escape') {
                          setAddingBranch(false)
                          setBranchDraft('')
                          setOpen('branch')
                        }
                      }}
                    />
                  ) : (
                    <button
                      className="target-option"
                      type="button"
                      onClick={() => {
                        setAddingBranch(true)
                        setBranchDraft('')
                      }}
                    >
                      <Icon name="plus" size={12} />
                      <span className="target-option-text">新建分支…</span>
                    </button>
                  )}
                </div>
              ) : null}
            </div>
          </>
        ) : null}
        {isRepo ? (
          <label className="target-worktree" title="在项目同级创建独立目录，原目录不受影响">
            <input
              type="checkbox"
              checked={target.worktree}
              onChange={(event) => setSessionTarget({ worktree: event.target.checked })}
            />
            <span>worktree</span>
          </label>
        ) : null}
      </div>
    </div>
  )
}
