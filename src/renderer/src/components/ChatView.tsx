import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { UiItem } from '../../../shared/protocol'
import { currentWorkspaceSlice, isMobileWeb, sessionKey, useAppStore, useWorkspace } from '../store/app-store'
import { ApprovalCard } from './ApprovalCard'
import { Composer } from './Composer'
import { Icon } from './Icon'
import { MessageView, ProcessGroup } from './MessageView'
import { MessageRail } from './MessageRail'
import { MessageSearch } from './MessageSearch'
import { SubagentStrip } from './SubagentStrip'
import { PiLogo } from './PiLogo'
import { formatElapsed } from '../lib/duration'

function EmptyState(): ReactElement {
  const sendPrompt = useAppStore((state) => state.sendPrompt)
  const prompts = [
    { icon: 'search', title: '摸清这个仓库', text: '先通读这个仓库，说明它做什么、入口在哪里、有哪些模块' },
    { icon: 'terminal', title: '跑一遍测试', text: '找出这个项目的测试命令，运行一遍并总结失败原因' },
    { icon: 'file', title: '看看最近的改动', text: '总结最近几次提交改了什么，有没有潜在风险' }
  ]
  return (
    <div className="empty-state">
      <div className="empty-mark">
        <PiLogo size={22} />
      </div>
      <h1>今天要写点什么？</h1>
      <p className="empty-sub">pi 会直接读写当前工作区，执行命令前会先征求你的同意。</p>
      <div className="empty-cards">
        {prompts.map((prompt) => (
          <button key={prompt.title} className="empty-card" type="button" onClick={() => sendPrompt(prompt.text)}>
            <Icon name={prompt.icon} size={16} />
            <div>
              <div className="empty-card-title">{prompt.title}</div>
              <div className="empty-card-text">{prompt.text}</div>
            </div>
          </button>
        ))}
      </div>
    </div>
  )
}

function SessionLoading(): ReactElement {
  return (
    <div className="chat-loading" aria-busy="true">
      <span className="spinner" />
      <span>加载会话…</span>
    </div>
  )
}

/** 长会话先渲染尾部，其余消息在空闲时分批补齐，避免打开时一次性挂载上千条 */
const INITIAL_RENDER_MESSAGES = 80
const RENDER_BATCH_MESSAGES = 160

function LiveMessage(): ReactElement {
  const { liveText, liveThinking, approvals, runStartedAt } = useWorkspace()
  const liveThinkingRef = useRef<HTMLDivElement | null>(null)
  const waitingApproval = approvals.length > 0
  // 本轮实时耗时：每 500ms 刷新，等待模型响应时也能看到时间在走
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  const elapsed = runStartedAt ? formatElapsed(now - runStartedAt) : null
  useEffect(() => {
    const el = liveThinkingRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [liveThinking])
  // 仅当既没有文本也没有思考、且在等审批时，才让审批卡片完全接管
  if (!liveText.trim() && !liveThinking.trim() && waitingApproval) return <></>
  return (
    <div className="msg assistant">
      <div className="assistant-body">
        {liveThinking.trim() ? (
          <div className="thinking is-open">
            <div className="thinking-row static">
              <Icon name="thought" size={14} />
              <span>正在思考</span>
              <span className="thinking-dot" />
              <span className="shimmer-text">推理中</span>
              {elapsed ? <span className="live-elapsed">{elapsed}</span> : null}
            </div>
            <div className="thinking-body is-live" ref={liveThinkingRef}>
              {liveThinking}
            </div>
          </div>
        ) : null}
        {liveText.trim() ? (
          <div className="live-text">
            {liveText}
            <span className="caret" />
            {elapsed ? <span className="live-elapsed">{elapsed}</span> : null}
          </div>
        ) : waitingApproval ? null : (
          <div className="typing-row">
            <span className="spinner" />
            <span className="shimmer-text">{liveThinking.trim() ? '整理回答中' : '等待模型响应'}</span>
            {elapsed ? <span className="live-elapsed">{elapsed}</span> : null}
          </div>
        )}
      </div>
    </div>
  )
}

export function ChatView(): ReactElement {
  const { messages, streaming, approvals, liveText, liveThinking, sessionLoading, sessionsLoading, booted, session } =
    useWorkspace()
  const sessionIdentity = session?.file ?? session?.id ?? null
  const [renderState, setRenderState] = useState(() => ({
    identity: sessionIdentity,
    count: INITIAL_RENDER_MESSAGES
  }))
  // 会话切换时立刻按初始预算渲染，不等 effect 跑完
  const renderBudget = renderState.identity === sessionIdentity ? renderState.count : INITIAL_RENDER_MESSAGES
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const stickToBottom = useRef(true)
  const lastBudget = useRef(renderBudget)
  const lastIdentity = useRef(sessionIdentity)
  const heightBeforeBudget = useRef(0)
  /** 往上翻历史、离开底部时浮出「跳到最新」 */
  const [showJump, setShowJump] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)

  /**
   * 正在看的这个会话：滑一下或点一下就算读过了。
   * 侧栏的未读点只在「跑完那会儿没在看」时点亮，所以这里补一次清除，
   * 不用等用户重新打开会话。
   */
  const markSessionRead = useCallback((): void => {
    const state = useAppStore.getState()
    const workspace = state.active
    // 切片键是通道而不是工作区，这里必须走通道感知的取法
    const file = workspace ? currentWorkspaceSlice(state)?.session?.file ?? null : null
    if (!workspace || !file) return
    if (!state.unreadSessions[sessionKey(workspace, file)]) return
    state.clearSessionUnread(workspace, file)
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onScroll = (): void => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140
      stickToBottom.current = atBottom
      // 停在底部时不打扰阅读；往上翻才浮出
      setShowJump(!atBottom)
      markSessionRead()
    }
    onScroll()
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [markSessionRead])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setSearchOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (stickToBottom.current) el.scrollTop = el.scrollHeight
    heightBeforeBudget.current = el.scrollHeight
  }, [messages, liveText, liveThinking, approvals, streaming])

  // 补齐更早的消息会把内容顶下去：贴底时继续贴底，翻历史时保持当前阅读位置
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (lastIdentity.current !== sessionIdentity) {
      lastIdentity.current = sessionIdentity
      stickToBottom.current = true
      setShowJump(false)
      el.scrollTop = el.scrollHeight
    } else if (lastBudget.current !== renderBudget) {
      if (stickToBottom.current) el.scrollTop = el.scrollHeight
      else el.scrollTop += el.scrollHeight - heightBeforeBudget.current
    }
    lastBudget.current = renderBudget
    heightBeforeBudget.current = el.scrollHeight
  }, [renderBudget, sessionIdentity])

  useEffect(() => {
    if (renderBudget >= messages.length) return
    let cancelled = false
    const run = (): void => {
      if (cancelled) return
      setRenderState((prev) => {
        const base = prev.identity === sessionIdentity ? prev.count : INITIAL_RENDER_MESSAGES
        return {
          identity: sessionIdentity,
          count: Math.min(messages.length, base + RENDER_BATCH_MESSAGES)
        }
      })
    }
    const supportsIdle = typeof window.requestIdleCallback === 'function'
    const handle = supportsIdle ? window.requestIdleCallback(run, { timeout: 200 }) : window.setTimeout(run, 16)
    return () => {
      cancelled = true
      if (supportsIdle) window.cancelIdleCallback(handle)
      else window.clearTimeout(handle)
    }
  }, [renderBudget, messages.length, sessionIdentity])

  const loading = !booted || sessionLoading || (sessionsLoading && messages.length === 0)
  // 只有提示、没有对话内容时仍算空会话，欢迎卡片要保留
  const empty = !loading && !streaming && !messages.some((item) => item.kind !== 'notice')
  const renderStart = Math.max(0, messages.length - renderBudget)
  const visibleMessages = useMemo(
    () => (renderStart > 0 ? messages.slice(renderStart) : messages),
    [messages, renderStart]
  )

  /** 连续的思考 + 工具调用合并成一个可整体展开的过程块；最终回答保持独立 */
  const groupedMessages = useMemo((): Array<{ key: string; item?: UiItem; group?: UiItem[] }> => {
    const groups: Array<{ key: string; item?: UiItem; group?: UiItem[] }> = []
    let process: UiItem[] = []
    const flush = (): void => {
      if (process.length === 0) return
      groups.push({ key: `process-${process[0].id}`, group: process })
      process = []
    }
    for (const item of visibleMessages) {
      if (item.kind === 'tool') {
        process.push(item)
        continue
      }
      if (item.kind === 'assistant') {
        const hasThinking = !!item.thinking.trim()
        const hasText = !!item.text.trim()
        if (hasThinking) {
          process.push(
            hasText ? { ...item, id: `${item.id}-thinking`, text: '' } : item
          )
        }
        if (hasText) {
          flush()
          groups.push({
            key: item.id,
            item: hasThinking ? { ...item, thinking: '' } : item
          })
        } else if (!hasThinking) {
          flush()
          groups.push({ key: item.id, item })
        }
        continue
      }
      flush()
      groups.push({ key: item.id, item })
    }
    flush()
    return groups
  }, [visibleMessages])

  /** 跳到最新：滚到底部并恢复自动跟随 */
  const jumpToLatest = (): void => {
    const el = scrollRef.current
    if (!el) return
    stickToBottom.current = true
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    setShowJump(false)
  }

  return (
    <>
      <div className="chat-area">
        <MessageSearch
          messages={messages}
          scrollRef={scrollRef}
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
        />
        <MessageRail messages={visibleMessages} scrollRef={scrollRef} />
        <div className="chat-scroll" ref={scrollRef} onPointerDown={markSessionRead} onClick={markSessionRead}>
          <div className="chat-column">
            {loading ? (
              <SessionLoading />
            ) : empty ? (
              <>
                <EmptyState />
                {groupedMessages.map(({ key, item, group }) => (
                  group ? <ProcessGroup key={key} items={group} /> : <MessageView key={key} item={item!} />
                ))}
              </>
            ) : (
              <>
                {groupedMessages.map(({ key, item, group }) => (
                  group ? <ProcessGroup key={key} items={group} /> : <MessageView key={key} item={item!} />
                ))}
                {streaming ? <LiveMessage /> : null}
                {approvals.map((request) => (
                  <ApprovalCard key={request.requestId} request={request} />
                ))}
              </>
            )}
          </div>
        </div>
        {/* 往上翻历史时浮出，一键跳到最新消息 */}
        {showJump ? (
          <button className="chat-jump" type="button" title="跳到最新消息" onClick={jumpToLatest}>
            <Icon name="arrow-down" size={12} />
            跳到最新
          </button>
        ) : null}
      </div>
      <div className="composer-wrap">
        <div className="composer-mask" />
        <SubagentStrip />
        <Composer />
      </div>
    </>
  )
}
