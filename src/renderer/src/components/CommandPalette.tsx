import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { currentWorkspaceSlice, isMobileWeb, useAppStore, workspaceName } from '../store/app-store'
import { fuzzyMatch, normalizeQuery } from '../lib/fuzzy-match'
import { shortcutLabel } from '../lib/shortcut-labels'
import { Icon } from './Icon'

interface Command {
  id: string
  label: string
  hint: string
  icon: string
  group: string
  shortcut?: string
  score?: number
  run: () => void
}

interface MessageHit {
  id: string
  workspace: string
  sessionFile: string | null
  sessionTitle: string
  text: string
  score: number
}

type PaletteScope = 'all' | 'commands' | 'sessions' | 'messages' | 'files' | 'models' | 'skills' | 'plugins' | 'settings'

const SCOPES: Array<{ id: PaletteScope; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'commands', label: '命令' },
  { id: 'sessions', label: '会话' },
  { id: 'messages', label: '消息' },
  { id: 'files', label: '文件' },
  { id: 'models', label: '模型' },
  { id: 'skills', label: '技能' },
  { id: 'plugins', label: '插件' },
  { id: 'settings', label: '设置' }
]

const MAX_GROUP_ITEMS = 8

function snippetOf(text: string, needle: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const index = needle ? flat.toLowerCase().indexOf(needle.toLowerCase()) : -1
  if (index < 0) return flat.slice(0, 100)
  const start = Math.max(0, index - 24)
  const end = Math.min(flat.length, index + needle.length + 56)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}

function messageText(item: { kind: string; text?: string; toolName?: string; output?: string }): string {
  if (item.kind === 'user' || item.kind === 'assistant' || item.kind === 'notice') return item.text ?? ''
  if (item.kind === 'tool') return `${item.toolName ?? ''} ${item.output ?? ''}`
  return ''
}

function scoreOf(needle: string, text: string): number | null {
  if (!needle) return 0
  return fuzzyMatch(needle, text)?.score ?? null
}

export function CommandPalette({
  open,
  onClose
}: {
  open: boolean
  onClose: () => void
}): ReactElement | null {
  const currentSession = useAppStore((state) =>
    state.active ? currentWorkspaceSlice(state)?.session ?? null : null
  )
  const settingsOpen = useAppStore((state) => state.settingsOpen)
  const allSessions = useAppStore((state) => state.allSessions)
  const files = useAppStore((state) => state.files)
  const settings = useAppStore((state) => state.settings)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<PaletteScope>('all')
  const needle = normalizeQuery(query)
  const rawNeedle = query.trim()
  const messageHits = useMemo<MessageHit[]>(() => {
    if (!needle) return []
    const state = useAppStore.getState()
    const hits: MessageHit[] = []
    for (const [workspace, slice] of Object.entries(state.slices)) {
      for (const item of slice.messages) {
        const text = messageText(item as { kind: string; text?: string; toolName?: string; output?: string })
        const match = fuzzyMatch(needle, text)
        if (!match) continue
        hits.push({
          id: item.id,
          workspace,
          sessionFile: slice.session?.file ?? null,
          sessionTitle: slice.session?.name ?? '当前会话',
          text,
          score: match.score
        })
        if (hits.length >= 100) return hits
      }
    }
    return hits
  }, [needle])
  const runningSessions = useAppStore(
    useShallow((state) => {
      const keys: string[] = []
      for (const slice of Object.values(state.slices)) {
        const id = slice.session?.file ?? slice.session?.id
        // 切片键是通道，会话键必须用切片记下的工作区拼
        if (slice.streaming && id) keys.push(`${slice.workspace}\u0000${id}`)
      }
      return keys
    })
  )
  const [selected, setSelected] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const commands = useMemo<Command[]>(() => {
    const state = useAppStore.getState()
    const items: Command[] = [
      {
        id: 'new',
        label: '新建会话',
        hint: '在当前打开的项目里开始新会话',
        icon: 'plus',
        group: '操作',
        shortcut: shortcutLabel('N'),
        run: () => void state.openNewSession()
      },
      {
        id: 'focus',
        label: '聚焦输入框',
        hint: '回到对话输入框',
        icon: 'message',
        group: '操作',
        run: () => state.focusComposer()
      },
      {
        id: 'chat',
        label: '切换到对话',
        hint: '显示主对话视图',
        icon: 'message',
        group: '视图',
        shortcut: shortcutLabel('1', { shift: true }),
        run: () => state.setMainView('chat')
      },
      {
        id: 'trace',
        label: '切换到轨迹',
        hint: '查看本会话执行轨迹',
        icon: 'thought',
        group: '视图',
        shortcut: shortcutLabel('2', { shift: true }),
        run: () => state.setMainView('trace')
      },
      {
        id: 'session-tree',
        label: '查看会话树',
        hint: '回到任意一条消息继续，保留旧分支',
        icon: 'git-branch',
        group: '视图',
        run: () => state.setMainView('tree')
      },
      {
        id: 'export-html',
        label: '导出会话为 HTML',
        hint: '保存到下载目录，便于分享只读记录',
        icon: 'file',
        group: '操作',
        run: () => state.exportSession('html')
      },
      {
        id: 'export-jsonl',
        label: '导出会话为 JSONL',
        hint: '保存当前分支的原始会话记录',
        icon: 'file',
        group: '操作',
        run: () => state.exportSession('jsonl')
      },
      {
        id: 'import-session',
        label: '导入会话',
        hint: '选择 .jsonl 会话文件并打开',
        icon: 'plus',
        group: '操作',
        run: () => void state.importSession()
      },
      {
        id: 'share-session',
        label: '分享会话',
        hint: '上传到 Radius，或创建私有 Gist',
        icon: 'globe',
        group: '操作',
        run: () => state.shareSession()
      },
      {
        id: 'login-provider',
        label: '登录供应商',
        hint: '使用账号或 API Key 登录模型供应商',
        icon: 'shield',
        group: '设置',
        run: () => state.openSettings('models')
      },
      {
        id: 'cycle-model',
        label: '切换下一个模型',
        hint: '在已启用的模型之间循环',
        icon: 'cpu',
        group: '模型',
        shortcut: shortcutLabel('M', { shift: true }),
        run: () => state.cycleModel(1)
      },
      {
        id: 'board', label: '打开任务中心', hint: '管理跨工作区任务', icon: 'layers', group: '视图',
        run: () => state.setMainView('board')
      },
      {
        id: 'usage', label: '打开全局用量', hint: '查看模型请求和 Token 统计', icon: 'chart', group: '设置',
        run: () => state.openSettings('usage')
      },
      {
        id: 'memory', label: '管理长期记忆', hint: '查看个人和工作区记忆', icon: 'sparkle', group: '设置',
        run: () => state.openSettings('memory')
      },
      {
        id: 'tasks',
        label: '切换到任务',
        hint: '查看计划与待办进度',
        icon: 'list',
        group: '视图',
        shortcut: shortcutLabel('5', { shift: true }),
        run: () => state.setMainView('tasks')
      },
      {
        id: 'scheduled',
        label: '切换到定时任务',
        hint: '管理应用打开时自动执行的任务',
        icon: 'clock',
        group: '视图',
        shortcut: shortcutLabel('6', { shift: true }),
        run: () => state.setMainView('scheduled')
      },
      {
        id: 'artifacts',
        label: '切换到文件变更',
        hint: '查看本会话改动文件',
        icon: 'layers',
        group: '视图',
        shortcut: shortcutLabel('4', { shift: true }),
        run: () => state.setMainView('artifacts')
      },
      {
        id: 'subagents',
        label: '切换到子代理',
        hint: '查看子代理运行状态',
        icon: 'users',
        group: '视图',
        shortcut: shortcutLabel('3', { shift: true }),
        run: () => state.setMainView('subagents')
      },
      {
        id: 'file-panel',
        label: '切换文件面板',
        hint: '打开或关闭右侧文件面板',
        icon: 'sidebar',
        group: '视图',
        run: () => state.toggleFilePanel()
      },
      {
        id: 'sidebar',
        label: '切换会话栏',
        hint: '收起或展开左侧会话栏',
        icon: 'sidebar',
        group: '视图',
        run: () => state.toggleSidebar()
      },
      {
        id: 'settings',
        label: '打开设置',
        hint: '模型、技能、插件与关于',
        icon: 'gear',
        group: '设置',
        run: () => (settingsOpen ? state.closeSettings() : state.openSettings())
      },
      {
        id: 'terminal',
        label: '打开内置终端',
        hint: '在当前工作区打开终端面板',
        icon: 'terminal',
        group: '视图',
        shortcut: shortcutLabel('`'),
        run: () => state.toggleTerminal()
      },
      {
        id: 'browser',
        label: '打开内置浏览器',
        hint: '在右侧打开网页，对话与插件请求的页面默认走这里',
        icon: 'globe',
        group: '视图',
        shortcut: shortcutLabel('B', { shift: true }),
        run: () => state.openBrowser()
      },
      {
        id: 'context',
        label: '管理上下文',
        hint: '压缩策略、固定上下文与敏感信息过滤',
        icon: 'database',
        group: '设置',
        run: () => state.openSettings('context')
      }
    ]
    if (currentSession?.file && !currentSession.draft) {
      const sessionKey = `${state.active ?? ''}\u0000${currentSession.file}`
      items.push(
        {
          id: 'branch',
          label: '从当前会话创建分支',
          hint: '把当前轮次分叉成新会话',
          icon: 'git-branch',
          group: '会话',
          run: () => state.branchSessionFromFile(currentSession.file!)
        },
        {
          id: 'archive',
          label: '归档当前会话',
          hint: runningSessions.includes(sessionKey)
            ? '当前会话仍在运行，归档会停止工作'
            : '从会话列表移出',
          icon: 'archive',
          group: '会话',
          run: () => state.archiveSession(currentSession.file!)
        }
      )
      items.push({
        id: 'smart-rename',
        label: '智能重命名当前会话',
        hint: '让模型读一遍对话，自动起一个标题',
        icon: 'sparkle',
        group: '会话',
        run: () => state.smartRenameSessionFile(currentSession.file!)
      })
    }

    let sessionLimit = scope === 'sessions' ? 40 : MAX_GROUP_ITEMS
    if (scope === 'all' || scope === 'sessions') {
      for (const session of allSessions.slice(0, 80)) {
        if (sessionLimit <= 0) break
        const label = session.name || session.firstMessage || '未命名会话'
        const score = scoreOf(needle, `${label} ${session.id}`)
        if (score === null) continue
        const workspace = session.cwd
        const file = session.file ?? session.id
        items.push({
          id: `session:${workspace}:${file}`,
          label: session.name || snippetOf(label, rawNeedle),
          hint: `${workspaceName(workspace)} · 会话`,
          icon: 'message',
          group: '会话',
          score,
          run: () => {
            if (session.file) void state.openSessionAndRead(workspace, session.file)
          }
        })
        sessionLimit -= 1
      }
    }

    if (scope === 'all' || scope === 'files') {
      for (const file of files.slice(0, 120)) {
        const score = scoreOf(needle, `${file.name} ${file.path}`)
        if (score === null) continue
        items.push({
          id: `file:${file.path}`,
          label: file.name,
          hint: file.path,
          icon: 'file',
          group: '文件',
          score,
          run: () => {
            state.toggleFilePanel()
            state.openFilePanel(file.path)
            state.activateFile(file.path)
          }
        })
        if (items.filter((item) => item.group === '文件').length >= (scope === 'files' ? 40 : MAX_GROUP_ITEMS)) break
      }
    }

    if (scope === 'all' || scope === 'models') {
      for (const model of settings?.models ?? []) {
        const score = scoreOf(needle, `${model.name} ${model.provider} ${model.id}`)
        if (score === null) continue
        items.push({
          id: `model:${model.provider}:${model.id}`,
          label: model.name || model.id,
          hint: `${model.provider}/${model.id}`,
          icon: 'cpu',
          group: '模型',
          score,
          run: () => state.setModel(model)
        })
        if (items.filter((item) => item.group === '模型').length >= (scope === 'models' ? 40 : MAX_GROUP_ITEMS)) break
      }
    }

    if (scope === 'all' || scope === 'skills') {
      for (const skill of settings?.skills ?? []) {
        const score = scoreOf(needle, `${skill.name} ${skill.description}`)
        if (score === null) continue
        items.push({
          id: `skill:${skill.path}`,
          label: skill.name,
          hint: skill.description || '技能',
          icon: 'book',
          group: '技能',
          score,
          run: () => state.setComposerDraft(`/skill:${skill.name} `)
        })
        if (items.filter((item) => item.group === '技能').length >= (scope === 'skills' ? 40 : MAX_GROUP_ITEMS)) break
      }
    }

    if (scope === 'all' || scope === 'plugins') {
      for (const plugin of settings?.packages ?? []) {
        const score = scoreOf(needle, plugin.source)
        if (score === null) continue
        items.push({
          id: `plugin:${plugin.source}`,
          label: plugin.source,
          hint: plugin.enabled ? '插件已启用' : '插件已停用',
          icon: 'box',
          group: '插件',
          score,
          run: () => state.openSettings('plugin-manage')
        })
        if (items.filter((item) => item.group === '插件').length >= (scope === 'plugins' ? 40 : MAX_GROUP_ITEMS)) break
      }
    }

    const settingTargets: Array<{ id: string; label: string; hint: string; tab: string }> = [
      { id: 'settings-general', label: '通用设置', hint: '主题、语言、字体', tab: 'general' },
      { id: 'settings-shortcuts', label: '快捷键', hint: '查看全部快捷键', tab: 'shortcuts' },
      { id: 'settings-models', label: '模型设置', hint: '供应商与模型配置', tab: 'models' },
      { id: 'settings-skills', label: '技能设置', hint: '安装与管理技能', tab: 'skills' },
      { id: 'settings-mcp', label: 'MCP 设置', hint: 'MCP server 配置', tab: 'mcp' },
      { id: 'settings-context', label: '上下文设置', hint: '压缩策略与固定上下文', tab: 'context' },
      { id: 'settings-archive', label: '归档会话', hint: '恢复或删除归档会话', tab: 'archive' },
      { id: 'settings-about', label: '关于', hint: '版本与更新', tab: 'about' }
    ]
    if (scope === 'all' || scope === 'settings') {
      for (const target of settingTargets) {
        const score = scoreOf(needle, `${target.label} ${target.hint}`)
        if (score === null) continue
        items.push({
          id: target.id,
          label: target.label,
          hint: target.hint,
          icon: 'gear',
          group: '设置',
          score,
          run: () => state.openSettings(target.tab)
        })
      }
    }

    if (scope === 'all' || scope === 'messages') {
      for (const hit of messageHits.slice(0, scope === 'messages' ? 40 : MAX_GROUP_ITEMS)) {
        items.push({
          id: `message:${hit.workspace}:${hit.id}`,
          label: snippetOf(hit.text, rawNeedle),
          hint: `${hit.sessionTitle} · ${workspaceName(hit.workspace)}`,
          icon: 'search',
          group: '消息',
          score: hit.score,
          run: () => {
            if (hit.sessionFile) void state.openSessionAndRead(hit.workspace, hit.sessionFile)
            state.setMainView('chat')
          }
        })
      }
    }
    const web = window.pi.runtime === 'web'
    const mobile = isMobileWeb()
    return items.filter((item) => {
      if (web && (item.id === 'terminal' || item.id === 'browser')) return false
      return !(
        mobile &&
        (item.id === 'file-panel' ||
          item.id.startsWith('file:') ||
          item.id === 'settings' ||
          item.id === 'context' ||
          item.id.startsWith('settings-') ||
          item.id.startsWith('plugin:'))
      )
    })
  }, [
    currentSession,
    settingsOpen,
    runningSessions,
    allSessions,
    files,
    settings,
    messageHits,
    needle,
    rawNeedle,
    scope
  ])

  const filtered = useMemo(() => {
    if (!needle) return commands
    const ranked: Array<{ item: Command; score: number }> = []
    for (const item of commands) {
      const score =
        item.score ?? scoreOf(needle, `${item.label} ${item.hint} ${item.group} ${item.id}`)
      if (score === null) continue
      ranked.push({ item, score })
    }
    ranked.sort((left, right) => right.score - left.score)
    return ranked.map((entry) => entry.item)
  }, [commands, needle])

  useEffect(() => {
    if (!open) return
    const previousFocus = document.activeElement
    setQuery('')
    setScope('all')
    setSelected(0)
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0)
    return () => {
      window.clearTimeout(timer)
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus()
    }
  }, [open])

  useEffect(() => {
    setSelected(0)
  }, [query, scope])

  /**
   * 命令面板的「文件」分组取的是 store.files，而这份数据只有输入框的
   * @ 补全或右侧文件面板打开时才被 list-files 填充。于是没开文件面板的
   * 用户按 ⌘K 搜文件名，得到的是空列表。这里在面板打开时主动拉一次，
   * 之后每次查询变化都重新拉（agent-host 侧有 10s 缓存，不会真的扫盘）。
   */
  useEffect(() => {
    if (!open) return
    const state = useAppStore.getState()
    if (!state.active) return
    if (scope === 'all' || scope === 'files') state.listFiles(rawNeedle)
  }, [open, scope, rawNeedle])

  if (!open) return null

  const mobile = isMobileWeb()
  const visibleScopes = mobile
    ? SCOPES.filter(
        (item) => item.id !== 'files' && item.id !== 'settings' && item.id !== 'plugins'
      )
    : SCOPES

  const run = (command: Command | undefined): void => {
    if (!command) return
    onClose()
    command.run()
  }

  return (
    <div className="modal-overlay command-overlay" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <div className="command-palette" role="dialog" aria-modal="true" aria-label="命令面板">
        <div className="command-search">
          <Icon name="search" size={15} />
          <input
            ref={inputRef}
            value={query}
            placeholder={
              mobile
                ? '搜索会话、消息、命令、模型、技能…'
                : '搜索会话、消息、文件、命令、模型、技能、插件、设置…'
            }
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setSelected((value) => (value + 1) % Math.max(1, filtered.length))
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setSelected((value) => (value - 1 + Math.max(1, filtered.length)) % Math.max(1, filtered.length))
              } else if (event.key === 'Tab') {
                if (event.ctrlKey || event.metaKey || event.altKey) return
                event.preventDefault()
                const current = visibleScopes.findIndex((item) => item.id === scope)
                const step = event.shiftKey ? -1 : 1
                const next = visibleScopes[(current + step + visibleScopes.length) % visibleScopes.length]
                if (next) setScope(next.id)
              } else if (event.key === 'Enter') {
                event.preventDefault()
                run(filtered[selected])
              } else if (event.key === 'Escape') {
                event.preventDefault()
                onClose()
              }
            }}
          />
          <span className="command-esc">ESC</span>
        </div>
        <div className="command-scopes">
          {visibleScopes.map((item) => (
            <button
              key={item.id}
              type="button"
              className={scope === item.id ? 'is-active' : ''}
              onClick={() => setScope(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="command-list">
          {filtered.length > 0 ? (
            filtered.map((command, index) => (
              <button
                key={command.id}
                className={`command-item ${index === selected ? 'is-selected' : ''}`}
                type="button"
                onMouseEnter={() => setSelected(index)}
                onClick={() => run(command)}
              >
                <span className="command-icon"><Icon name={command.icon} size={15} /></span>
                <span className="command-copy">
                  <span className="command-label">{command.label}</span>
                  <span className="command-hint">
                    <span className="command-group">{command.group}</span>
                    {command.hint}
                  </span>
                </span>
                {command.shortcut ? <span className="command-shortcut">{command.shortcut}</span> : null}
              </button>
            ))
          ) : (
            <div className="command-empty">没有匹配的命令</div>
          )}
        </div>
      </div>
    </div>
  )
}
