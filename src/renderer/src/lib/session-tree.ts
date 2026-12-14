/**
 * 会话树的可读性模型：把 pi 的完整 entry 树压成「人能读」的行。
 *
 * pi 的 jsonl 里每条 entry 都是树节点，一次真实会话动辄几百条：工具结果、
 * 模型切换、用量、上下文编辑全混在一起，深度按原始 parentId 算能到几百层。
 * 直接平铺出来既看不出分支，也找不到「我上次问到哪」。
 *
 * 这里只做展示层的裁剪，不动会话本身：
 * - 按模式过滤（对话 / 全部记录 / 只看提问）；
 * - 过滤后把深度按「最近的可见祖先」重算，避免隐藏节点留下空缩进；
 * - 给每行算出树线，支持折叠与搜索，搜索时保留命中项的祖先作为上下文。
 */
import type { SessionTreeEntryInfo } from '../../../shared/protocol'

export type TreeFilter = 'conversation' | 'all' | 'user'

export interface TreeFilterEntry {
  id: TreeFilter
  label: string
  hint: string
}

export const TREE_FILTERS: TreeFilterEntry[] = [
  {
    id: 'conversation',
    label: '对话',
    hint: '提问、回答与摘要；工具结果和内部记录收起'
  },
  {
    id: 'all',
    label: '全部记录',
    hint: '包含工具结果、模型切换、用量等全部记录'
  },
  {
    id: 'user',
    label: '只看提问',
    hint: '只显示你的提问和分支摘要，回到某次提问最快'
  }
]

const KIND_SEARCH_TEXT: Record<SessionTreeEntryInfo['kind'], string> = {
  system: '系统 system',
  user: '你 user',
  assistant: '助手 assistant',
  tool: '工具 tool',
  compaction: '压缩 compaction',
  branch_summary: '分支摘要 branch summary',
  custom: '扩展 custom',
  custom_message: '扩展消息 custom message',
  label: '标签 label',
  session_info: '会话 session',
  model_change: '模型 model',
  thinking_level_change: '思考 thinking',
  usage: '用量 usage',
  context_edit: '上下文 context',
  other: '记录 entry'
}

/** 缩进超过这个层数就收成省略号，否则窄窗口里正文被挤没 */
export const MAX_INDENT = 8

/** 搜索时每条命中最多补几层祖先做上下文 */
const SEARCH_CONTEXT_ANCESTORS = 2

/**
 * 对话模式下的一条记录值不值得出现。
 * 当前位置永远显示，否则用户看不到自己在哪。
 */
export function passesFilter(node: SessionTreeEntryInfo, filter: TreeFilter): boolean {
  if (filter === 'all') return true
  if (node.current) return true
  if (node.kind === 'user' || node.kind === 'branch_summary' || node.kind === 'compaction') return true
  if (filter === 'user') return false
  /*
   * 对话视图只留「能当导航锚点」的行：你的提问、助手的正文、压缩与分支摘要。
   * 工具结果、扩展通知（子代理回执）在这里都是噪音——它们既不能当「从这句继续」的
   * 位置，又每条占一整行；要看就连「全部记录」。
   * 只带工具调用的助手消息没有可读文本，但出错/被中断的那条要留，否则「为什么断了」找不到。
   */
  return node.kind === 'assistant' && (Boolean(node.text?.trim()) || node.isError === true)
}

/** 行内可搜索的文本：标签、正文、工具名、类型名 */
function searchTextOf(node: SessionTreeEntryInfo): string {
  return [node.label ?? '', node.text ?? '', node.toolName ?? '', KIND_SEARCH_TEXT[node.kind] ?? '']
    .join(' ')
    .toLowerCase()
}

export function searchTokens(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean)
}

/**
 * 树行只有一行的宽度，markdown 记号在这里全是噪音：
 * `**加粗**`、`代码`、`## 标题`、表格的 `|---|` 都会把真正的内容挤走。
 * 只做展示层清洗，不改会话原文。
 */
export function cleanRowText(text: string): string {
  return text
    .replace(/\r?\n/g, ' ')
    // 表格分隔行（|---|:--:|）整行没有信息
    .replace(/(?:^|\s)\|?[\s:|-]*\|[\s:|-]*(?=\s|$)/g, ' ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    // 没配成对的记号（流式输出中途、跨行加粗）也要清掉；__ 不碰，否则 snake_case 会被吃掉
    .replace(/\*\*|`/g, '')
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/\|/g, ' · ')
    .replace(/\[\s*·\s*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface TreeRow {
  node: SessionTreeEntryInfo
  /** 视觉缩进层级：只在实际分叉处分层，线性长链不缩进 */
  depth: number
  /** 每个非末级层级的竖线开关，长度是 depth - 1 */
  gutters: boolean[]
  /** 是否是同级里的最后一个（决定 └ 还是 ├） */
  isLast: boolean
  /** 可见子节点数量 */
  childCount: number
  /** 被折叠、子树收起了 */
  folded: boolean
  /** 命中的是祖先，只是为了给命中项做上下文才显示 */
  contextOnly: boolean
  /** 同一父节点下有几个可见兄弟；大于 1 说明这里是分叉点 */
  siblingCount: number
}

export interface BuildTreeOptions {
  filter: TreeFilter
  query?: string
  /** 已折叠的节点 id */
  collapsed?: ReadonlySet<string>
}

/**
 * 把树压平成可渲染的行：
 * 1. 按过滤模式挑出可见节点；搜索时额外保留命中项的祖先作为上下文；
 * 2. 可见子节点挂到「最近的可见祖先」上，深度按可见链重算；
 * 3. 深度优先遍历，产出树线与折叠信息。
 */
export function buildTreeRows(roots: SessionTreeEntryInfo[], options: BuildTreeOptions): TreeRow[] {
  const { filter, query = '', collapsed } = options
  const tokens = searchTokens(query)
  const searching = tokens.length > 0

  const byId = new Map<string, SessionTreeEntryInfo>()
  const parentOf = new Map<string, string | null>()
  const order: SessionTreeEntryInfo[] = []
  const collect = (nodes: SessionTreeEntryInfo[]): void => {
    for (const node of nodes) {
      byId.set(node.id, node)
      parentOf.set(node.id, node.parentId)
      order.push(node)
      collect(node.children)
    }
  }
  collect(roots)

  const matchesSearch = (node: SessionTreeEntryInfo): boolean => {
    if (!searching) return true
    const haystack = searchTextOf(node)
    return tokens.every((token) => haystack.includes(token))
  }

  const visible = new Set<string>()
  for (const node of order) {
    if (!passesFilter(node, filter)) continue
    if (matchesSearch(node)) visible.add(node.id)
  }

  /*
   * 搜索时补一点上下文：只有命中的那一行会让人不知道「这是在哪段对话里」。
   * 但只补最近的「可当锚点」的祖先——一问一答串成直线的会话有几百层，
   * 全补上来等于把整条链都显示出来，搜索就失去意义了。
   */
  const contextOnly = new Set<string>()
  if (searching) {
    for (const id of [...visible]) {
      let current = parentOf.get(id) ?? null
      let added = 0
      while (current && added < SEARCH_CONTEXT_ANCESTORS) {
        const ancestorNode = byId.get(current)
        if (!ancestorNode) break
        if (visible.has(current)) break
        // 补上下文也只补当前模式认可的行；否则被过滤的工具结果会突然冒出来
        if (passesFilter(ancestorNode, filter)) {
          visible.add(current)
          contextOnly.add(current)
          added += 1
        }
        current = parentOf.get(current) ?? null
      }
    }
  }

  // 可见子节点挂到最近的可见祖先
  const childrenOf = new Map<string, SessionTreeEntryInfo[]>()
  const visibleRoots: SessionTreeEntryInfo[] = []
  /** 当前 leaf 的可见祖先链：折叠时不能把这些一起藏起来 */
  const currentPath = new Set<string>()
  {
    const leaf = order.find((entry) => entry.current)
    let cursor = leaf?.parentId ?? null
    while (cursor) {
      if (visible.has(cursor)) currentPath.add(cursor)
      cursor = parentOf.get(cursor) ?? null
    }
  }

  for (const node of order) {
    if (!visible.has(node.id)) continue
    let ancestor = parentOf.get(node.id) ?? null
    while (ancestor && !visible.has(ancestor)) ancestor = parentOf.get(ancestor) ?? null
    if (ancestor === null) {
      visibleRoots.push(node)
      continue
    }
    const list = childrenOf.get(ancestor)
    if (list) list.push(node)
    else childrenOf.set(ancestor, [node])
  }

  const rows: TreeRow[] = []
  const walk = (
    node: SessionTreeEntryInfo,
    depth: number,
    gutters: boolean[],
    isLast: boolean,
    siblingCount: number,
    justBranched: boolean
  ): void => {
    const children = childrenOf.get(node.id) ?? []
    /*
     * 当前位置所在的链永远展开：折叠的意义是收掉旧分支，
     * 把「我现在在哪」一起收起来，这个面板就没用了。
     */
    const folded =
      children.length > 0 && Boolean(collapsed?.has(node.id)) && !currentPath.has(node.id)
    rows.push({
      node,
      depth,
      gutters,
      isLast,
      childCount: children.length,
      folded,
      contextOnly: contextOnly.has(node.id),
      siblingCount
    })
    if (folded) return
    const multiple = children.length > 1
    /*
     * 只有分叉（以及分叉后的第一代）才往右挪一层：
     * 一串「提问 → 回答 → 提问」的线性会话会全部停在同一层，
     * 否则几百条的会话会被缩进到屏幕外。
     */
    const childDepth = multiple ? depth + 1 : justBranched && depth > 0 ? depth + 1 : depth
    /*
     * 只有往下走了一层、而且当前节点自己带连接线（depth > 0）时，
     * 才给更深一层记一格竖线；根节点和同层延续都不占缩进。
     */
    const childGutters =
      childDepth === depth || depth === 0 || depth >= MAX_INDENT ? gutters : [...gutters, !isLast]
    children.forEach((child, index) => {
      walk(
        child,
        childDepth,
        childGutters,
        index === children.length - 1,
        children.length,
        multiple
      )
    })
  }

  visibleRoots.forEach((root, index) => {
    walk(root, 0, [], index === visibleRoots.length - 1, visibleRoots.length, false)
  })
  return rows
}

/**
 * 一行的树线前缀（等宽，配合 white-space: pre 显示）。
 * 末级用 └─，中间用 ├─，祖先层级上还有后续兄弟的地方画 │。
 */
export function treePrefix(row: Pick<TreeRow, 'depth' | 'gutters' | 'isLast'>): string {
  if (row.depth <= 0) return ''
  const depth = Math.min(row.depth, MAX_INDENT)
  const cells: string[] = []
  for (let level = 0; level < depth - 1; level++) {
    cells.push(row.gutters[level] ? '│ ' : '  ')
  }
  if (row.depth > MAX_INDENT) cells.push('⋯ ')
  else cells.push(row.isLast ? '└─' : '├─')
  return cells.join('')
}

/** 按搜索词把文本切成高亮片段；没有命中时原样返回一段 */
export interface TextSegment {
  text: string
  hit: boolean
}

export function splitHighlight(text: string, query: string): TextSegment[] {
  const tokens = searchTokens(query)
  if (tokens.length === 0 || !text) return [{ text, hit: false }]
  const lower = text.toLowerCase()
  // 只标第一处命中：树行本来就是单行的，标满反而看不清
  let best: { start: number; length: number } | null = null
  for (const token of tokens) {
    const index = lower.indexOf(token)
    if (index < 0) continue
    if (!best || index < best.start) best = { start: index, length: token.length }
  }
  if (!best) return [{ text, hit: false }]
  const before = text.slice(0, best.start)
  const middle = text.slice(best.start, best.start + best.length)
  const after = text.slice(best.start + best.length)
  return [
    ...(before ? [{ text: before, hit: false }] : []),
    { text: middle, hit: true },
    ...(after ? [{ text: after, hit: false }] : [])
  ]
}

/** 可见行里一共几个分叉点（同一父节点下有多个可见子节点） */
export function countForks(rows: TreeRow[]): number {
  return rows.filter((row) => row.childCount > 1).length
}
