/**
 * 会话切换时的子代理接管。
 *
 * 背景：pi-subagents 的完成唤醒依赖扩展实例活着。桌面端切会话是「dispose + 重建」，
 * 旧实例的 result watcher 随 session_shutdown 停掉，而新会话只接管自己名下（会话继承链里）
 * 的运行。于是「派了子代理 → 切走 → 子代理跑完」这条最常见的桌面用法里，
 * 没有任何人把结果交给主会话，用户看到的就是「子代理跑完了，会话不继续」。
 *
 * 这里在 host 侧补一层：切走前记下本会话还在跑的子代理，切回来后由新实例轮询它们的
 * status.json，全部终态后把结果汇成一条通知交给主会话，触发它继续。
 *
 * 只做「兜底唤醒」，不碰 pi-subagents 自己的投递链路：如果原生链路已经把结果投递了，
 * 这里会因为找不到仍在运行的条目而什么都不做。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const SAFE_ID = /^[A-Za-z0-9._-]+$/
const TERMINAL_STATES = new Set(['complete', 'completed', 'failed', 'stopped', 'aborted'])
/** 轮询间隔：子代理通常跑几十秒到几分钟，1.5 秒足够及时又不费 CPU */
const POLL_INTERVAL_MS = 1500
/** 兜底接管的最长时间；超时后放弃，交给用户自己看子代理页 */
const MAX_HANDOFF_MS = 60 * 60 * 1000

function tempRoots() {
  const configured = process.env.PI_SUBAGENTS_TEMP_ROOT?.trim()
  if (configured) return [resolve(configured)]
  try {
    return readdirSync(tmpdir())
      .filter((entry) => entry.startsWith('pi-subagents-'))
      .map((entry) => join(tmpdir(), entry))
  } catch {
    return []
  }
}

function asyncRoots() {
  return tempRoots()
    .map((root) => join(root, 'async-subagent-runs'))
    .filter((root) => existsSync(root))
}

function readJson(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/** status.json 里标识所属会话的字段：不同版本写过 sessionId / sessionFile，两个都比 */
function statusBelongsTo(status, sessionRef) {
  if (!sessionRef) return false
  const wanted = new Set(
    [sessionRef.file, sessionRef.id, sessionRef.file ? sessionRef.file.replace(/\.jsonl$/, '') : null].filter(
      (value) => typeof value === 'string' && value.length > 0
    )
  )
  if (wanted.size === 0) return false
  for (const key of ['sessionId', 'sessionFile']) {
    const value = status[key]
    if (typeof value === 'string' && wanted.has(value)) return true
  }
  return false
}

/** 会话名下的全部子代理运行（含已结束的） */
export function listSessionSubagents(sessionRef) {
  const out = []
  for (const root of asyncRoots()) {
    let entries = []
    try {
      entries = readdirSync(root)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!SAFE_ID.test(entry)) continue
      const dir = join(root, entry)
      const status = readJson(join(dir, 'status.json'))
      if (!status) continue
      if (!statusBelongsTo(status, sessionRef)) continue
      const step = Array.isArray(status.steps) ? status.steps[0] : null
      out.push({
        runId: typeof status.runId === 'string' && status.runId ? status.runId : entry,
        agent: String(step?.agent ?? status.mode ?? 'subagent'),
        dir,
        status,
        endedAt: Number(status.endedAt ?? status.lastUpdate ?? 0) || 0
      })
    }
  }
  return out
}

/**
 * 找出属于该会话、且仍在运行的子代理。
 * @returns {{runId: string, agent: string, dir: string}[]}
 */
export function findRunningSubagents(sessionRef) {
  return listSessionSubagents(sessionRef).filter(
    (run) => !TERMINAL_STATES.has(String(run.status.state ?? ''))
  )
}

/**
 * 读取一个运行的终态与结果摘要，供唤醒通知使用。
 *
 * status.json 里没有结论正文：steps[].output 通常是空的，outputFile 是整段执行日志。
 * 真正的结论落在 artifacts 目录的 `<runId>_<agent>_output.md`，优先读它；
 * 拿不到时退回执行日志的尾部（比什么都不给强）。
 */
function summarizeRun(dir, runId, agent, status) {
  const state = String(status?.state ?? 'unknown')
  const step = (Array.isArray(status?.steps) ? status.steps[0] : null) ?? {}
  let output = typeof step.output === 'string' ? step.output : ''
  if (!output.trim()) output = readRunConclusion(status, runId, agent)
  const error = typeof step.error === 'string' ? step.error : ''
  return {
    runId,
    agent,
    state,
    ok: state === 'complete' || state === 'completed',
    output: output.trim(),
    error: error.trim()
  }
}

/** 从 artifacts 的 _output.md 取结论，取不到再退回执行日志尾部 */
function readRunConclusion(status, runId, agent) {
  const artifactsDir = typeof status?.artifactsDir === 'string' ? status.artifactsDir : ''
  if (artifactsDir) {
    const file = join(artifactsDir, `${runId}_${agent}_output.md`)
    try {
      const text = readFileSync(file, 'utf8')
      if (text.trim()) return text
    } catch {
      // 产物可能还没落盘或已被清理
    }
  }
  const outputFile = typeof status?.outputFile === 'string' ? status.outputFile : ''
  if (outputFile) {
    try {
      const text = readFileSync(outputFile, 'utf8')
      const tail = text.slice(-3000).trim()
      if (tail) return tail
    } catch {
      // 日志被清理时忽略
    }
  }
  return ''
}

/**
 * 接管会话名下的子代理结果，交给 onSettled。
 *
 * 关键是「已完成但没人交付」的运行也算数：切走再切回时，子代理往往在这期间
 * 就跑完了，此时没有任何人在等它，只看「仍在运行」会得出「没事可做」而漏掉。
 * 调用方负责判断结果是否已经交付过（见 hasHandoffNotice），这里只负责收集。
 *
 * @param {object} options
 * @param {{file: string|null, id: string|null}} options.sessionRef 原会话标识
 * @param {(summary: {runs: object[], aborted: boolean}) => void} options.onSettled 全部终态后回调
 * @returns {() => void} 取消等待
 */
export function watchSubagentsUntilSettled(options) {
  const { sessionRef, onSettled, now = Date.now } = options
  const tracked = new Map()
  const deadline = now() + MAX_HANDOFF_MS
  let disposed = false
  let timer = null

  const tick = () => {
    timer = null
    if (disposed) return
    // 先把「已经结束」的运行也纳入跟踪：切回会话时它们早就跑完了
    for (const run of listSessionSubagents(sessionRef)) {
      if (!tracked.has(run.runId)) tracked.set(run.runId, run)
    }
    for (const run of findRunningSubagents(sessionRef)) {
      if (!tracked.has(run.runId)) tracked.set(run.runId, run)
    }
    const stillRunning = []
    for (const run of tracked.values()) {
      const status = readJson(join(run.dir, 'status.json'))
      if (!status) continue
      if (!TERMINAL_STATES.has(String(status.state ?? ''))) stillRunning.push(run)
    }
    if (stillRunning.length === 0) {
      if (tracked.size > 0) {
        disposed = true
        const runs = [...tracked.values()].map((run) =>
          summarizeRun(run.dir, run.runId, run.agent, readJson(join(run.dir, 'status.json')))
        )
        onSettled({ runs, aborted: false })
      }
      return
    }
    if (now() > deadline) {
      disposed = true
      const runs = stillRunning.map((run) =>
        summarizeRun(run.dir, run.runId, run.agent, readJson(join(run.dir, 'status.json')))
      )
      onSettled({ runs, aborted: true })
      return
    }
    timer = setTimeout(tick, POLL_INTERVAL_MS)
    timer.unref?.()
  }

  tick()

  return () => {
    disposed = true
    if (timer) clearTimeout(timer)
    timer = null
  }
}

/** 把接管到的子代理结果写成主会话能读懂的一段话 */
export function formatHandoffNotice(runs, { aborted = false } = {}) {
  const lines = []
  const done = runs.filter((run) => run.ok)
  const failed = runs.filter((run) => !run.ok)
  const head = aborted
    ? `子代理接管超时：仍有 ${runs.length} 个子代理在运行。`
    : `后台子代理已完成：${runs.length} 个（成功 ${done.length}${failed.length > 0 ? `，未成功 ${failed.length}` : ''}）。`
  lines.push(head)
  for (const run of runs) {
    lines.push('')
    lines.push(`## ${run.agent} · ${run.state}`)
    if (run.output) lines.push(run.output.slice(0, 4000))
    if (run.error) lines.push(`错误：${run.error.slice(0, 1000)}`)
    if (!run.output && !run.error) lines.push('（没有输出）')
  }
  lines.push('')
  lines.push(
    '这些结果是在你切换会话之后才到的。请接着把用户原来的任务做完；如果已经完成，直接汇报结论即可。'
  )
  return lines.join('\n')
}

/** 测试用：暴露临时根，便于构造 fixture */
export function subagentTempRootsForTest() {
  return tempRoots()
}
