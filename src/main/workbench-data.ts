import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { BoardTask, UsageReportRow, WorkbenchAction, WorkbenchMemory, WorkbenchSnapshot } from '../shared/protocol'
import { runWorkspaceTask } from './scheduled-tasks'

const running = new Map<string, AbortController>()
export function agentDataDir(): string {
  return process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent')
}
function read<T>(file: string, fallback: T): T {
  if (!existsSync(file)) return fallback
  return JSON.parse(readFileSync(file, 'utf8')) as T
}
function write(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 })
  renameSync(temp, file)
}
function paths(dataDir: string) {
  return { tasks: join(dataDir, 'workbench-tasks.json'), memories: join(agentDataDir(), 'desktop-memories.json') }
}
export function workbenchSnapshot(dataDir: string): WorkbenchSnapshot {
  const p = paths(dataDir)
  const tasks = read<BoardTask[]>(p.tasks, [])
  const memory = read<{ memories: WorkbenchMemory[]; useMemories: boolean }>(p.memories, { memories: [], useMemories: true })
  return { tasks: tasks.map(t => t.status === 'running' && !running.has(`${dataDir}:${t.id}`)
    ? { ...t, status: 'blocked', error: '上次运行已中断' } : t), ...memory }
}
export function updateWorkbench(dataDir: string, action: WorkbenchAction): WorkbenchSnapshot {
  const p = paths(dataDir)
  const state = workbenchSnapshot(dataDir)
  const now = Date.now()
  if (action.type === 'save-task') {
    const input = action.task
    const title = String(input.title || '').trim()
    const instruction = String(input.instruction || '').trim()
    const workspace = String(input.workspace || '').trim()
    if (!title || !instruction || !workspace) throw new Error('请填写标题、任务内容和工作区')
    if (!isAbsolute(workspace) || !existsSync(workspace) || !statSync(workspace).isDirectory()) throw new Error('工作区必须是存在的绝对目录路径')
    if (!['pending', 'review', 'blocked', 'done'].includes(input.status)) throw new Error('任务状态无效')
    const old = state.tasks.find(t => t.id === input.id)
    if (input.id && !old) throw new Error('任务不存在')
    if (old?.status === 'running') throw new Error('运行中的任务不能编辑')
    const task: BoardTask = { ...old, id: old?.id ?? randomUUID(), title, instruction, workspace: resolve(workspace), status: input.status, updatedAt: now }
    if (old && old.workspace !== task.workspace) {
      delete task.sessionFile; delete task.progress; delete task.currentStep; delete task.error
    }
    state.tasks = [...state.tasks.filter(t => t.id !== task.id), task]
    write(p.tasks, state.tasks)
  } else if (action.type === 'delete-task') {
    if (state.tasks.some(t => t.id === action.id && t.status === 'running')) throw new Error('运行中的任务不能删除')
    state.tasks = state.tasks.filter(t => t.id !== action.id)
    write(p.tasks, state.tasks)
  } else if (action.type === 'start-task') {
    const task = state.tasks.find(t => t.id === action.id)
    if (!task || task.status === 'running') throw new Error('任务不存在或正在运行')
    const key = `${dataDir}:${task.id}`
    const controller = new AbortController()
    running.set(key, controller)
    task.status = 'running'; task.updatedAt = now; delete task.error; delete task.progress; delete task.currentStep; delete task.sessionFile
    write(p.tasks, state.tasks)
    const patch = (values: Partial<BoardTask>): void => {
      const current = read<BoardTask[]>(p.tasks, [])
      const item = current.find(t => t.id === task.id)
      if (item) { Object.assign(item, values, { updatedAt: Date.now() }); write(p.tasks, current) }
    }
    void Promise.resolve().then(() => runWorkspaceTask(task.workspace, task.instruction,
      file => patch({ sessionFile: file }), (progress, currentStep) => patch({ progress, currentStep }), controller.signal))
      .then(result => patch({ status: 'review', sessionFile: result.sessionFile ?? task.sessionFile }))
      .catch(error => patch({ status: 'blocked', error: String(error instanceof Error ? error.message : error) }))
      .finally(() => running.delete(key))
  } else if (action.type === 'stop-task') {
    const controller = running.get(`${dataDir}:${action.id}`)
    if (!controller) throw new Error('任务未在运行')
    controller.abort()
  } else if (action.type === 'save-memory') {
    const input = action.memory
    const content = String(input.content || '').trim()
    if (!content || content.length > 2000) throw new Error('记忆内容须为 1 至 2000 字')
    if (input.scope !== 'user' && input.scope !== 'workspace') throw new Error('记忆范围无效')
    if (input.scope === 'workspace' && !input.workspace?.trim()) throw new Error('请选择工作区')
    const memory: WorkbenchMemory = { id: input.id || randomUUID(), scope: input.scope, content, updatedAt: now,
      ...(input.scope === 'workspace' ? { workspace: resolve(input.workspace!) } : {}),
      ...(input.source ? { source: input.source, sourceWorkspace: input.sourceWorkspace } : {}) }
    state.memories = [...state.memories.filter(m => m.id !== memory.id), memory]
    write(p.memories, { memories: state.memories, useMemories: state.useMemories })
  } else if (action.type === 'delete-memory') {
    state.memories = state.memories.filter(m => m.id !== action.id)
    write(p.memories, { memories: state.memories, useMemories: state.useMemories })
  } else if (action.type === 'use-memories') {
    state.useMemories = action.enabled
    write(p.memories, { memories: state.memories, useMemories: state.useMemories })
  } else throw new Error('未知操作')
  return state
}

function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
function sessionFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = join(dir, entry.name)
    return entry.isDirectory() ? sessionFiles(file) : entry.isFile() && entry.name.endsWith('.jsonl') ? [file] : []
  })
}
export async function usageReport(days: number): Promise<UsageReportRow[]> {
  const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - Math.max(1, Math.min(365, Math.floor(days) || 30)) + 1)
  const rows = new Map<string, UsageReportRow>()
  const seen = new Set<string>()
  const files = ['sessions', 'archived-sessions'].flatMap(dir => sessionFiles(join(agentDataDir(), dir)))
  for (const file of files) {
    const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity })
    try {
      for await (const line of lines) {
        try {
          const entry = JSON.parse(line)
          const message = entry.message
          if (entry.type !== 'message' || message?.role !== 'assistant' || !message.usage) continue
          const date = new Date(message.timestamp ?? entry.timestamp)
          if (!Number.isFinite(date.getTime()) || date < start || date > new Date()) continue
          const provider = String(message.provider || 'unknown'); const model = String(message.model || 'unknown')
          const identity = `${entry.id}:${date.getTime()}:${provider}:${model}`
          if (seen.has(identity)) continue
          seen.add(identity)
          const day = localDay(date); const key = JSON.stringify([day, provider, model])
          const row = rows.get(key) ?? { date: day, provider, model, requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0 }
          const u = message.usage; const num = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0
          row.requests++; row.input += num(u.input); row.output += num(u.output); row.cacheRead += num(u.cacheRead); row.cacheWrite += num(u.cacheWrite)
          row.totalTokens += num(u.totalTokens) || num(u.input) + num(u.output) + num(u.cacheRead) + num(u.cacheWrite)
          row.cost += num(typeof u.cost === 'object' ? u.cost?.total : u.cost)
          rows.set(key, row)
        } catch { /* 跳过不完整的会话行 */ }
      }
    } catch { /* 会话文件可能在扫描时被移走 */ }
  }
  return [...rows.values()].sort((a, b) => b.date.localeCompare(a.date))
}
