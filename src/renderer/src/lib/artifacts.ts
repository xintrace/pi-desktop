import type { BashItem, ToolDiff, ToolItem, TurnFile, UiItem } from '../../../shared/protocol'
import { hasArtifactEvidence } from '../../../shared/artifact-evidence'
import { isBinaryArtifact } from './artifact-kind'

export { hasArtifactEvidence }

/** 会话里一个产物文件：跨轮次合并后的最终结果 */
export interface SessionArtifact {
  path: string
  additions: number
  deletions: number
  /** 只要有一次是新增，就按新增算 */
  status: 'added' | 'modified'
  /** 最近一次的完整 patch，用于展开看 diff */
  patch: string
  /** 最近一次变动的轮次（0 表示无法归属到某一轮） */
  lastTurn: number
  /** 二进制产物（Excel/PDF/图片等）：没有 diff，只能打开看 */
  binary: boolean
  /** 文件字节数：没有 patch 的产物靠它显示体积 */
  size?: number
  /** 命中 .gitignore：属于本会话产物，但不算仓库里的「变更文件」 */
  ignored: boolean
}

interface Change {
  path: string
  additions: number
  deletions: number
  status: 'added' | 'modified'
  patch: string
  ignored?: boolean
  size?: number
}

function toChange(file: TurnFile | ToolDiff): Change | null {
  if (!file.path) return null
  return {
    path: file.path,
    additions: file.additions,
    deletions: file.deletions,
    status: file.status === 'added' ? 'added' : 'modified',
    patch: file.patch ?? '',
    ignored: !!file.ignored,
    size: 'size' in file && typeof file.size === 'number' ? file.size : undefined
  }
}

/**
 * 把一个会话里所有改动聚合成产物列表。
 *
 * 数据有两个来源，同一处改动会在两边都出现：工具调用自身的 diff，
 * 以及该轮结束时汇总的 `files`（就是这些 diff 合并的结果）。
 * 所以按轮次二选一：有轮次汇总就只用汇总，没有才回退到工具 diff
 * —— 后者覆盖中途中断、没来得及生成汇总的那一轮。
 */
export function collectArtifacts(items: UiItem[]): SessionArtifact[] {
  // 没有 diff 的文件（脚本生成的 Excel/PDF）只能打开看，不算行数
  const map = new Map<string, SessionArtifact>()
  let turn = 0
  /** 当前轮里工具产生的改动，等这轮汇总出现后作废 */
  let toolChanges: Change[] = []

  const merge = (change: Change): void => {
    // 没有内容证据的条目是旧版本按 mtime 判出来的误报：既不展示也不统计
    if (!hasArtifactEvidence(change)) return
    const prev = map.get(change.path)
    if (!prev) {
      map.set(change.path, {
        ...change,
        lastTurn: turn,
        binary: isBinaryArtifact(change.path) || !change.patch,
        ignored: !!change.ignored
      })
      return
    }
    prev.additions += change.additions
    prev.deletions += change.deletions
    if (change.status === 'added') prev.status = 'added'
    // 后面的 patch 覆盖前面的，展开时看到的是最终形态
    if (change.patch) {
      prev.patch = change.patch
      // 拿到 patch 之后就不再是「只能打开看」的产物
      if (!isBinaryArtifact(change.path)) prev.binary = false
    }
    if (typeof change.size === 'number' && change.size > 0) prev.size = change.size
    // 只要有一次判定为被忽略就保持忽略：这些文件本来就不进仓库
    if (change.ignored) prev.ignored = true
    prev.lastTurn = Math.max(prev.lastTurn, turn)
  }

  for (const item of items) {
    if (item.kind === 'tool') {
      const tool = item as ToolItem
      const change = tool.diff ? toChange(tool.diff) : null
      if (change) toolChanges.push(change)
      continue
    }
    // 脚本产物（Excel/PDF 等）没有统一 diff，宿主按执行前后的文件快照报上来
    if (item.kind === 'bash') {
      const bash = item as BashItem
      for (const file of bash.files ?? []) {
        const change = toChange(file)
        if (change) toolChanges.push(change)
      }
      continue
    }
    if (item.kind !== 'turn') continue

    turn += 1
    const summary = (item.files ?? []).map(toChange).filter((change): change is Change => !!change)
    // 宿主给出 files 就是这一轮的结论；没有才回退到工具 diff，
    // 那覆盖的是中断、没来得及汇总的一轮。
    const changes = Array.isArray(item.files) ? summary : toolChanges
    for (const change of changes) merge(change)
    toolChanges = []
  }

  // 最后一轮还没结束（会话中断），工具改动仍要算进来
  for (const change of toolChanges) merge(change)

  return [...map.values()].sort((a, b) => {
    // 最近改动的排前面，同轮次按路径稳定排序
    if (b.lastTurn !== a.lastTurn) return b.lastTurn - a.lastTurn
    return a.path.localeCompare(b.path)
  })
}
