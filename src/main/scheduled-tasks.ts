import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type {
  CreateScheduledTaskInput,
  ScheduledTaskRecord,
  ScheduledTaskRun,
  ScheduledTaskSchedule,
  ScheduledTaskStatus,
  ScheduledTaskUpdate,
  UpdateScheduledTaskInput
} from '../shared/protocol'
import { AgentSupervisor } from './agent-supervisor'

const MAX_RUNS = 40
const TICK_MS = 30_000
const RUN_TIMEOUT_MS = 15 * 60 * 1000

interface ScheduledTaskOptions {
  hostPath: string
  settingsPath: () => string
  onLog: (line: string) => void
  onChanged?: (tasks: ScheduledTaskRecord[]) => void
}

interface ScheduledTaskFile {
  version: 1
  tasks: ScheduledTaskRecord[]
}

let storePath: string | null = null
let options: ScheduledTaskOptions | null = null
let tasks: ScheduledTaskRecord[] = []
let timer: NodeJS.Timeout | null = null
let ticking = false
let stopping = false
const inFlight = new Set<string>()
const activeSupervisors = new Set<AgentSupervisor>()

function fail(message: string): never {
  throw new Error(message)
}

function nowIso(): string {
  return new Date().toISOString()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function assertWorkspace(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) fail('工作区不能为空')
  const workspace = resolve(value.trim())
  if (!isAbsolute(workspace) || !existsSync(workspace) || !statSync(workspace).isDirectory()) {
    fail(`工作区不存在或不是目录：${workspace}`)
  }
  return workspace
}

function assertSessionFile(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string' || !isAbsolute(value.trim())) fail('会话文件必须是绝对路径')
  return resolve(value.trim())
}

function assertHourMinute(hour: unknown, minute: unknown): { hour: number; minute: number } {
  if (typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23) {
    fail('小时必须是 0-23 的整数')
  }
  if (typeof minute !== 'number' || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    fail('分钟必须是 0-59 的整数')
  }
  return { hour, minute }
}

function normalizeSchedule(value: unknown): ScheduledTaskSchedule {
  if (!isRecord(value)) fail('运行计划无效')
  if (value.kind === 'once') {
    const at = typeof value.at === 'string' ? value.at.trim() : ''
    if (!at || Number.isNaN(Date.parse(at))) fail('一次性任务需要有效的运行时间')
    return { kind: 'once', at: new Date(at).toISOString() }
  }
  if (value.kind === 'daily') {
    const { hour, minute } = assertHourMinute(value.hour, value.minute)
    return { kind: 'daily', hour, minute }
  }
  if (value.kind === 'weekly') {
    const { hour, minute } = assertHourMinute(value.hour, value.minute)
    if (!Array.isArray(value.days) || value.days.length === 0) fail('每周任务至少选择一天')
    const days = [...new Set(value.days)]
    if (days.some((day) => typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6)) {
      fail('星期必须是 0-6 的整数')
    }
    return { kind: 'weekly', days: (days as number[]).sort((a, b) => a - b), hour, minute }
  }
  fail('未知的运行频率')
}

function normalizeTarget(value: unknown): { workspace: string; sessionFile: string | null } {
  if (!isRecord(value)) fail('运行位置无效')
  return {
    workspace: assertWorkspace(value.workspace),
    sessionFile: assertSessionFile(value.sessionFile)
  }
}

function normalizeTitle(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) fail('标题不能为空')
  return value.trim().slice(0, 120)
}

function normalizeInstruction(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) fail('指令不能为空')
  return value.trim()
}

function normalizeStatus(value: unknown): ScheduledTaskStatus {
  if (value === 'active' || value === 'paused' || value === 'completed') return value
  fail('任务状态无效')
}

function localParts(date: Date): {
  year: number
  month: number
  day: number
  weekday: number
  hour: number
  minute: number
} {
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    weekday: date.getDay(),
    hour: date.getHours(),
    minute: date.getMinutes()
  }
}

function localDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number
): Date {
  return new Date(year, month - 1, day, hour, minute, 0, 0)
}

function nextRunAt(schedule: ScheduledTaskSchedule, from: Date): string | undefined {
  if (schedule.kind === 'once') {
    const at = Date.parse(schedule.at)
    return Number.isNaN(at) || at <= from.getTime() ? undefined : new Date(at).toISOString()
  }
  const start = localParts(from)
  for (let offset = 0; offset <= 14; offset += 1) {
    const day = new Date(start.year, start.month - 1, start.day + offset)
    const weekday = day.getDay()
    if (schedule.kind === 'weekly' && !schedule.days.includes(weekday)) continue
    const candidate = localDate(
      day.getFullYear(),
      day.getMonth() + 1,
      day.getDate(),
      schedule.hour,
      schedule.minute
    )
    if (candidate.getTime() > from.getTime()) return candidate.toISOString()
  }
  const fallback = new Date(start.year, start.month - 1, start.day + 1, schedule.hour, schedule.minute)
  return fallback.toISOString()
}

function normalizeRecord(value: unknown): ScheduledTaskRecord {
  if (!isRecord(value)) fail('定时任务记录无效')
  const schedule = normalizeSchedule(value.schedule)
  const target = normalizeTarget(value.target)
  const status = normalizeStatus(value.status)
  const createdAt =
    typeof value.createdAt === 'string' && !Number.isNaN(Date.parse(value.createdAt))
      ? new Date(value.createdAt).toISOString()
      : nowIso()
  const updatedAt =
    typeof value.updatedAt === 'string' && !Number.isNaN(Date.parse(value.updatedAt))
      ? new Date(value.updatedAt).toISOString()
      : createdAt
  const runs = Array.isArray(value.runs)
    ? value.runs
        .filter((run): run is ScheduledTaskRun => {
          if (!isRecord(run)) return false
          return (
            typeof run.id === 'string' &&
            typeof run.firedAt === 'string' &&
            (run.outcome === 'started' || run.outcome === 'failed') &&
            typeof run.workspace === 'string'
          )
        })
        .map((run) => ({
          id: run.id,
          firedAt: run.firedAt,
          workspace: run.workspace,
          sessionFile: typeof run.sessionFile === 'string' ? run.sessionFile : null,
          outcome: run.outcome,
          ...(typeof run.error === 'string' ? { error: run.error } : {})
        }))
        .slice(-MAX_RUNS)
    : []
  const nextRun =
    status === 'active'
      ? typeof value.nextRunAt === 'string' && !Number.isNaN(Date.parse(value.nextRunAt))
        ? new Date(value.nextRunAt).toISOString()
        : nextRunAt(schedule, new Date())
      : undefined
  return {
    id: typeof value.id === 'string' && value.id ? value.id : randomUUID(),
    title: normalizeTitle(value.title),
    instruction: normalizeInstruction(value.instruction),
    status,
    schedule,
    target,
    createdAt,
    updatedAt,
    ...(nextRun ? { nextRunAt: nextRun } : {}),
    ...(typeof value.lastRunAt === 'string' ? { lastRunAt: value.lastRunAt } : {}),
    ...(typeof value.lastError === 'string' && value.lastError ? { lastError: value.lastError } : {}),
    runs
  }
}

function load(): void {
  if (!storePath) return
  try {
    const raw = readFileSync(storePath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<ScheduledTaskFile>
    const list = Array.isArray(parsed.tasks) ? parsed.tasks : []
    // 单条记录损坏时只丢弃这一条，避免整个任务列表被清空
    tasks = list.flatMap((entry) => {
      try {
        return [normalizeRecord(entry)]
      } catch (error) {
        options?.onLog(`[scheduled] skip invalid task ${String(error)}`)
        return []
      }
    })
  } catch {
    tasks = []
  }
}

function persist(): void {
  if (!storePath) return
  try {
    mkdirSync(dirname(storePath), { recursive: true })
    const payload: ScheduledTaskFile = { version: 1, tasks }
    const temp = `${storePath}.${process.pid}.tmp`
    writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    renameSync(temp, storePath)
  } catch (error) {
    options?.onLog(`[scheduled] persist failed ${String(error)}`)
  }
}

function snapshot(): ScheduledTaskRecord[] {
  return tasks.map((task) => ({ ...task, runs: [...task.runs] }))
}

function commit(): ScheduledTaskRecord[] {
  persist()
  const next = snapshot()
  options?.onChanged?.(next)
  return next
}

function sortTasks(): void {
  const rank: Record<ScheduledTaskStatus, number> = { active: 0, paused: 1, completed: 2 }
  tasks.sort((left, right) => {
    if (rank[left.status] !== rank[right.status]) return rank[left.status] - rank[right.status]
    const leftNext = left.nextRunAt ? Date.parse(left.nextRunAt) : Number.MAX_SAFE_INTEGER
    const rightNext = right.nextRunAt ? Date.parse(right.nextRunAt) : Number.MAX_SAFE_INTEGER
    return leftNext - rightNext || right.createdAt.localeCompare(left.createdAt)
  })
}

function runTask(task: Pick<ScheduledTaskRecord, 'target' | 'instruction'>, onSession?: (file: string) => void,
  onProgress?: (progress: { completed: number; total: number }, currentStep?: string) => void, signal?: AbortSignal
): Promise<{ sessionFile: string | null }> {
  const config = options
  if (!config) return Promise.reject(new Error('定时任务未初始化'))
  return new Promise((resolveRun, rejectRun) => {
    let settled = false
    let completed = false
    let prompted = false
    let sessionFile = task.target.sessionFile
    let restorePermission: 'ask' | 'auto' | 'full' = 'ask'
    let finishError: string | undefined
    let doneTimer: NodeJS.Timeout | null = null
    const complete = (): void => {
      if (completed) return
      completed = true
      signal?.removeEventListener('abort', onAbort)
      if (doneTimer) clearTimeout(doneTimer)
      activeSupervisors.delete(supervisor)
      supervisor.dispose()
      if (finishError) rejectRun(new Error(finishError))
      else resolveRun({ sessionFile })
    }
    const finish = (error?: string): void => {
      if (settled) return
      settled = true
      finishError = error
      clearTimeout(timeout)
      // 无人值守任务用完恢复会话原权限，避免 full 留在会话元数据里
      supervisor.send({ type: 'set-permission', mode: restorePermission })
      // 等 host 确认权限已恢复；host 已退出时用超时兜底
      doneTimer = setTimeout(complete, 400)
    }
    function onAbort(): void { finish('任务已停止') }
    const supervisor = new AgentSupervisor({
      hostPath: config.hostPath,
      settingsPath: config.settingsPath,
      onLog: config.onLog,
      onEvent: (event) => {
        if (settled) {
          if (event.type === 'status' && event.permission === restorePermission) complete()
          return
        }
        if (event.type === 'ready') {
          if (task.target.sessionFile) {
            supervisor.send({ type: 'open-session', file: task.target.sessionFile })
          } else {
            supervisor.send({ type: 'new-session', cwd: task.target.workspace })
          }
          return
        }
        if (event.type === 'session') {
          sessionFile = event.session.file
          if (sessionFile) onSession?.(sessionFile)
          restorePermission = event.permission ?? 'ask'
          if (!prompted) {
            prompted = true
            supervisor.send({ type: 'set-permission', mode: 'full' })
            supervisor.send({ type: 'prompt', text: task.instruction })
          }
          return
        }
        if (event.type === 'session-meta') {
          if (event.session.file) sessionFile = event.session.file
          if (sessionFile) onSession?.(sessionFile)
          return
        }
        if (event.type === 'working-state') {
          const items = event.todos?.todos ?? event.plan?.plan ?? []
          if (items.length) {
            const current = items.find(item => item.status === 'in_progress')
            onProgress?.({ completed: items.filter(item => item.status === 'completed').length, total: items.length },
              current ? ('content' in current ? current.content : current.step) : undefined)
          }
          return
        }
        if (event.type === 'run-end') {
          finish(event.aborted ? '本轮执行被中止' : undefined)
          return
        }
        if (event.type === 'error') finish(event.message)
      },
      onExit: ({ code }) => {
        if (settled) complete()
        else finish(`agent 进程退出（code=${code ?? 'signal'}）`)
      }
    })
    activeSupervisors.add(supervisor)
    signal?.addEventListener('abort', onAbort, { once: true })
    const timeout = setTimeout(() => finish('执行超过 15 分钟，已终止'), RUN_TIMEOUT_MS)
    timeout.unref()
    supervisor.start(task.target.workspace)
    supervisor.send({ type: 'init', cwd: task.target.workspace })
  })
}

export function runWorkspaceTask(workspace: string, instruction: string, onSession: (file: string) => void,
  onProgress: (progress: { completed: number; total: number }, currentStep?: string) => void, signal?: AbortSignal
): Promise<{ sessionFile: string | null }> {
  if (signal?.aborted) return Promise.reject(new Error('任务已停止'))
  return runTask({ target: { workspace: assertWorkspace(workspace), sessionFile: null }, instruction }, onSession, onProgress, signal)
}

async function fire(task: ScheduledTaskRecord): Promise<void> {
  if (inFlight.has(task.id)) return
  inFlight.add(task.id)
  const firedAt = nowIso()
  const previousNext = task.nextRunAt
  // 先推进下一次时间并落盘：即使执行中退出，重启后也不会重复触发同一时间点
  if (task.schedule.kind === 'once') {
    task.status = 'completed'
    delete task.nextRunAt
  } else {
    task.nextRunAt = nextRunAt(task.schedule, new Date(Date.now() + 1000))
  }
  task.lastRunAt = firedAt
  task.updatedAt = firedAt
  sortTasks()
  commit()
  try {
    const result = await runTask(task)
    const run: ScheduledTaskRun = {
      id: randomUUID(),
      firedAt,
      workspace: task.target.workspace,
      sessionFile: result.sessionFile,
      outcome: 'started'
    }
    task.runs = [...task.runs, run].slice(-MAX_RUNS)
    delete task.lastError
    options?.onLog(`[scheduled] completed ${task.id} ${task.title}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (stopping) {
      // 退出应用打断的任务不算失败；一次性任务保留原定时间，下次启动再触发
      if (task.schedule.kind === 'once' && previousNext) {
        task.status = 'active'
        task.nextRunAt = previousNext
      }
      options?.onLog(`[scheduled] interrupted ${task.id} during shutdown`)
      return
    }
    const run: ScheduledTaskRun = {
      id: randomUUID(),
      firedAt,
      workspace: task.target.workspace,
      sessionFile: task.target.sessionFile,
      outcome: 'failed',
      error: message
    }
    task.runs = [...task.runs, run].slice(-MAX_RUNS)
    task.lastError = message
    if (task.schedule.kind === 'once') {
      task.status = 'completed'
      delete task.nextRunAt
    }
    options?.onLog(`[scheduled] failed ${task.id} ${message}`)
  } finally {
    task.updatedAt = nowIso()
    if (task.status === 'active' && !task.nextRunAt) {
      // 时间计算异常时退回原计划，避免任务永远不触发
      task.nextRunAt = previousNext ?? nextRunAt(task.schedule, new Date())
    }
    sortTasks()
    commit()
    inFlight.delete(task.id)
  }
}

async function tick(): Promise<void> {
  if (ticking) return
  ticking = true
  try {
    const now = Date.now()
    const due = tasks.filter(
      (task) =>
        task.status === 'active' &&
        Boolean(task.nextRunAt) &&
        Date.parse(task.nextRunAt as string) <= now &&
        !inFlight.has(task.id)
    )
    for (const task of due) void fire(task)
  } finally {
    ticking = false
  }
}

export function initScheduledTasks(filePath: string, next: ScheduledTaskOptions): void {
  storePath = filePath
  options = next
  load()
  sortTasks()
}

export function startScheduledTasks(): void {
  if (timer) return
  stopping = false
  void tick()
  timer = setInterval(() => void tick(), TICK_MS)
  timer.unref()
}

export function stopScheduledTasks(): void {
  if (timer) clearInterval(timer)
  timer = null
  stopping = true
  for (const supervisor of activeSupervisors) supervisor.dispose()
  activeSupervisors.clear()
}

export function listScheduledTasks(): ScheduledTaskRecord[] {
  return snapshot()
}

export function createScheduledTask(input: CreateScheduledTaskInput): ScheduledTaskRecord[] {
  const at = nowIso()
  const schedule = normalizeSchedule(input.schedule)
  const status: ScheduledTaskStatus = 'active'
  const record: ScheduledTaskRecord = {
    id: randomUUID(),
    title: normalizeTitle(input.title),
    instruction: normalizeInstruction(input.instruction),
    status,
    schedule,
    target: normalizeTarget(input.target),
    createdAt: at,
    updatedAt: at,
    runs: []
  }
  const next = nextRunAt(schedule, new Date())
  if (schedule.kind === 'once' && !next) fail('一次性任务的运行时间必须在未来')
  if (next) record.nextRunAt = next
  tasks.push(record)
  sortTasks()
  return commit()
}

export function updateScheduledTask(input: ScheduledTaskUpdate): ScheduledTaskRecord[] {
  const task = tasks.find((item) => item.id === input.id)
  if (!task) fail('定时任务不存在')
  const patch: UpdateScheduledTaskInput = input.patch ?? {}
  if (patch.title !== undefined) task.title = normalizeTitle(patch.title)
  if (patch.instruction !== undefined) task.instruction = normalizeInstruction(patch.instruction)
  if (patch.target !== undefined) task.target = normalizeTarget(patch.target)
  if (patch.schedule !== undefined) {
    task.schedule = normalizeSchedule(patch.schedule)
    if (task.status === 'active') {
      const next = nextRunAt(task.schedule, new Date())
      if (task.schedule.kind === 'once' && !next) fail('一次性任务的运行时间必须在未来')
      task.nextRunAt = next
    }
  }
  if (patch.status !== undefined) {
    task.status = normalizeStatus(patch.status)
    if (task.status === 'active') {
      const next = nextRunAt(task.schedule, new Date())
      if (task.schedule.kind === 'once' && !next) fail('该一次性任务已过期，请修改运行时间后再恢复')
      task.nextRunAt = next
    } else {
      delete task.nextRunAt
    }
  }
  task.updatedAt = nowIso()
  sortTasks()
  return commit()
}

export function deleteScheduledTask(id: string): ScheduledTaskRecord[] {
  const before = tasks.length
  tasks = tasks.filter((task) => task.id !== id)
  if (tasks.length === before) fail('定时任务不存在')
  return commit()
}

export function scheduledTasksPath(dir: string): string {
  return join(dir, 'scheduled-tasks.json')
}
