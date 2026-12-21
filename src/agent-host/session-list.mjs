import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 会话列表的增量索引。
 *
 * 列表只需要摘要，但 SDK 的 SessionManager.listAll() 每次都会逐行解析所有
 * 会话文件（本机 100+ 个文件、85MB），而列表在每次 ready、改名、归档、分支
 * 后都会重拉。这里按 mtime + size 缓存每个文件的摘要，只有变化的文件才重读。
 */

export function readSessionSummary(file) {
  const raw = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
  let header = null
  let name
  let firstMessage
  let messageCount = 0
  let lastActivity = 0
  for (const line of raw) {
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (!header && entry.type === 'session') {
      header = entry
      continue
    }
    if (entry.type === 'session_info') {
      const trimmed = String(entry.name ?? '').trim()
      name = trimmed || undefined
      continue
    }
    if (entry.type !== 'message') continue
    messageCount += 1
    const message = entry.message
    const content = message?.content
    if (!firstMessage && message?.role === 'user') {
      const text = Array.isArray(content)
        ? content
            .filter((part) => part?.type === 'text')
            .map((part) => part.text ?? '')
            .join(' ')
        : typeof content === 'string'
          ? content
          : ''
      if (text.trim()) firstMessage = text.trim()
    }
    const ts =
      typeof message?.timestamp === 'number' ? message.timestamp : Date.parse(entry.timestamp ?? '')
    if (Number.isFinite(ts)) lastActivity = Math.max(lastActivity, ts)
  }
  const created = header ? Date.parse(header.timestamp ?? '') : NaN
  return {
    header,
    name,
    firstMessage,
    messageCount,
    lastActivity,
    created: Number.isFinite(created) ? created : 0
  }
}

export function createSessionListCache() {
  /** @type {Map<string, { mtimeMs: number, size: number, info: object | null }>} */
  const entries = new Map()

  function summarize(file, stats) {
    const cached = entries.get(file)
    if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
      return cached.info
    }
    let info = null
    try {
      const summary = readSessionSummary(file)
      if (summary.header) {
        // 分支会话复制了原会话的消息，最后活动时间仍停在原会话；
        // 分支文件的写入时间更晚，用它兜底让新分支立刻排到最前面。
        const touched = summary.header.parentSession ? stats.mtimeMs : 0
        const modified =
          Math.max(summary.lastActivity || 0, touched) || summary.created || stats.mtimeMs
        info = {
          file,
          id: summary.header.id ?? file,
          cwd: summary.header.cwd ?? '',
          name: summary.name,
          firstMessage: summary.firstMessage || '(no messages)',
          created: summary.created || stats.mtimeMs,
          modified,
          messageCount: summary.messageCount
        }
      }
    } catch {
      info = null
    }
    entries.set(file, { mtimeMs: stats.mtimeMs, size: stats.size, info })
    return info
  }

  return {
    list(sessionsRoot) {
      let dirs = []
      try {
        dirs = readdirSync(sessionsRoot, { withFileTypes: true }).filter(
          (entry) => entry.isDirectory() || entry.isSymbolicLink()
        )
      } catch {
        return []
      }
      const seen = new Set()
      const sessions = []
      for (const dir of dirs) {
        const dirPath = join(sessionsRoot, dir.name)
        let files = []
        try {
          files = readdirSync(dirPath).filter((name) => name.endsWith('.jsonl'))
        } catch {
          continue
        }
        for (const name of files) {
          const file = join(dirPath, name)
          let stats
          try {
            stats = statSync(file)
          } catch {
            continue
          }
          seen.add(file)
          const info = summarize(file, stats)
          if (info) sessions.push(info)
        }
      }
      for (const file of entries.keys()) {
        if (!seen.has(file)) entries.delete(file)
      }
      return sessions.sort((a, b) => b.modified - a.modified)
    },
    get size() {
      return entries.size
    }
  }
}
