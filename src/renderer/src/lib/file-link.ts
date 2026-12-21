/**
 * 会话里的「文件链接」。
 *
 * pi 的回答、工具结果和用户消息里经常出现文件路径：有时是 Markdown 链接
 * （`[查看原型](file:///Users/x/proto.html)`），有时干脆是一段行内代码
 * （`docs/页面访问情况-明细列表-交互原型.html`），有时只是正文里的绝对路径。
 * 桌面端要把它们变成能点的入口：点一下用默认应用打开，右键再给
 * Finder / 文件面板 / 复制路径。
 *
 * 判断放在这里而不是组件里：Markdown 链接、行内代码和正文三处渲染共用同一套
 * 规则，也方便脱离 DOM 直接用 node --test 验证。
 */

/** 一个可以交给主进程打开的目标 */
export interface FileLinkTarget {
  /** 真实路径；`~/x` 原样保留，由主进程展开成家目录 */
  path: string
  /** 路径里带的跳转行号，例如 `src/main/index.ts:24` */
  line?: number
}

/** 形如 `https:`、`mailto:`、`data:` 的协议头 */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i
/** 绝对路径：POSIX、家目录或 Windows 盘符 */
const ABSOLUTE = /^(?:\/|~(?:\/|$)|[A-Za-z]:[\\/])/
/** 结尾的行号标记：`:12`、`:12:3`、`#L12`、`#L12-L20` */
const LINE_SUFFIX = /(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/
/**
 * 正文里能自动识别的绝对路径。
 * 排除空白与各类引号括号，中文标点也要排除：句子里的「见 /a/b.ts。」不该把句号吞进路径。
 */
const BARE_PATH = /(?:^|[\s(（"'`[【：:，,、])((?:~?\/|\/)[^\s()（）<>"'`[\]【】《》，。；：、！？,;!?]{2,})/g

/**
 * 去掉包裹：`<path>`、`"path"`、`` `path` `` 都还原成裸路径。
 * Markdown 里带空格的路径必须用尖括号或引号，用户也常顺手加反引号。
 */
function unwrap(raw: string): string {
  let value = String(raw ?? '').trim()
  if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1).trim()
  if (value.length > 1) {
    const quote = value[0]
    if ((quote === '"' || quote === "'" || quote === '`') && value.endsWith(quote)) {
      value = value.slice(1, -1).trim()
    }
  }
  return value
}

/** `file:///Users/a/b.ts` → `/Users/a/b.ts`；不是 file 协议返回 null */
export function fileUrlToPath(value: string): string | null {
  if (!/^file:\/\//i.test(value.trim())) return null
  try {
    const url = new URL(value.trim())
    // 网络共享（file://server/share）不在本机打开范围内
    if (url.hostname && url.hostname !== 'localhost') return null
    let path = decodeURIComponent(url.pathname)
    // Windows 的 file:///C:/x 解出来带前导斜杠，路径本身不需要
    if (/^\/[a-z]:\//i.test(path)) path = path.slice(1)
    return path || null
  } catch {
    return null
  }
}

/** 把结尾的 `:12` / `#L12` 拆成行号，其余原样返回 */
export function splitLineSuffix(value: string): { path: string; line?: number } {
  const match = LINE_SUFFIX.exec(value)
  if (!match) return { path: value }
  const path = value.slice(0, match.index)
  // 只剩行号说明整段不是路径
  if (!path) return { path: value }
  const digits = match[1] ?? match[2]
  return digits ? { path, line: Number(digits) } : { path }
}

/** 最后一段是否像文件名（有扩展名） */
function hasExtension(path: string): boolean {
  const base = path.split(/[/\\]/).filter(Boolean).pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return false
  return /^[\p{L}\p{N}]{1,12}$/u.test(base.slice(dot + 1))
}

/**
 * 这段文本像不像一个文件路径。
 *
 * 只用于「行内代码」和正文的猜测：宁可漏判，也不要让 `npm run build`、
 * `feat/xxx` 这类命令行和分支名变成可点的文件。绝对路径允许带空格
 * （macOS 的 `Application Support` 很常见），相对路径则要求最后一段像文件名。
 */
export function looksLikeFilePath(raw: string): boolean {
  const value = unwrap(raw)
  if (!value || value.length > 512) return false
  if (/[\r\n]/.test(value)) return false
  if (/^file:\/\//i.test(value)) return true
  if (SCHEME.test(value)) return false
  const { path } = splitLineSuffix(value)
  if (!path) return false
  if (ABSOLUTE.test(path)) return true
  if (/\s/.test(path)) return false
  if (!/[/\\]/.test(path)) return false
  // 最后一段需要扩展名，`feat/xxx`、`src/main` 这种目录不算文件
  return hasExtension(path)
}

/**
 * 合并 `./` 和 `../`。
 * 不能直接拼字符串：`~/a/../b.ts` 和 `/x/y/../z.ts` 都会拼出打不开的路径。
 */
export function normalizePath(value: string): string {
  const unified = String(value ?? '').replace(/\\/g, '/')
  if (!unified) return ''
  const drive = /^[A-Za-z]:/.exec(unified)?.[0] ?? ''
  let rest = drive ? unified.slice(drive.length) : unified
  // 家目录缩写整体当成前缀，不能和根斜杠混在一起拼出 `/~/x`
  const home = rest.startsWith('~')
  if (home) rest = rest.slice(1).replace(/^\/+/, '/')
  const anchored = rest.startsWith('/')
  const parts: string[] = []
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      const last = parts[parts.length - 1]
      // 家目录缩写是锚点，`..` 不能把它吃掉
      if (last !== undefined && last !== '..') parts.pop()
      else if (!anchored) parts.push('..')
      continue
    }
    parts.push(part)
  }
  const body = parts.join('/')
  if (home) return `~${body ? `/${body}` : ''}`
  return `${drive}${anchored ? '/' : ''}${body}`
}

/**
 * 把相对路径接到基准目录上；接不上（既没有目录也没有工作区）返回 null。
 * 文件面板里预览 Markdown 时，正文里的相对链接要按「这个文件所在目录」算，
 * 所以基准目录优先于工作区根目录。
 */
function absolutize(
  path: string,
  options: { workspace?: string | null; directory?: string | null }
): string | null {
  if (ABSOLUTE.test(path)) return normalizePath(path)
  const relative = path.replace(/^\.\//, '')
  const directory = String(options.directory ?? '').trim().replace(/[\\/]+$/, '')
  if (directory) return normalizePath(`${directory}/${relative}`)
  const root = String(options.workspace ?? '').trim().replace(/[\\/]+$/, '')
  if (!root) return null
  return normalizePath(`${root}/${relative}`)
}

/**
 * 把一条原始地址解析成可打开的路径。
 *
 * - `file://…` 走 URL 解析，兼容空格与中文的百分号编码
 * - `/abs/x.ts`、`~/x.ts`、`C:\x.ts` 直接使用
 * - 其余按 Markdown 链接语义当成工作区相对路径
 * - http(s)/mailto 等协议返回 null，交给原来的链接处理
 */
export function resolveFileTarget(
  raw: string,
  options: { workspace?: string | null; directory?: string | null } = {}
): FileLinkTarget | null {
  const value = unwrap(raw)
  if (!value) return null

  const fromUrl = fileUrlToPath(value)
  const bare = fromUrl ?? value
  if (SCHEME.test(bare)) return null

  const { path, line } = splitLineSuffix(bare)
  if (!path) return null
  const absolute = absolutize(path, options)
  if (!absolute) return null
  return { path: absolute, ...(line ? { line } : {}) }
}

/** Markdown 图片地址会编码空格与中文；解码后再按工作区相对路径解析。 */
export function resolveImageTarget(
  raw: string,
  options: { workspace?: string | null; directory?: string | null } = {}
): FileLinkTarget | null {
  let value = String(raw ?? '').trim()
  try {
    value = decodeURI(value)
  } catch {
    // 非法百分号编码按原样解析，失败时仍会显示明确的加载失败状态
  }
  return resolveFileTarget(value, options)
}

/**
 * 这条地址是不是本机文件。
 * Markdown 的 `<a>` 与行内代码都用它做前置判断，避免误伤普通链接与命令。
 */
export function isFileLink(raw: string): boolean {
  const value = unwrap(raw)
  if (!value) return false
  if (fileUrlToPath(value)) return true
  return looksLikeFilePath(value)
}

/** 正文切出来的一段：普通文字，或者一个路径 */
export type LinkifySegment = { text: string } | { path: string }

/**
 * 把一段纯文本按绝对路径切开。
 *
 * 只认绝对路径：相对路径在自然语言里和普通单词没区别，猜错的代价比漏判高。
 * 结果里相邻的文字段保持原样，拼接回去必须与输入完全相等（测试守着这点）。
 */
export function splitFileLinks(text: string): LinkifySegment[] {
  const source = String(text ?? '')
  if (!source || source.indexOf('/') < 0) return [{ text: source }]
  const segments: LinkifySegment[] = []
  let cursor = 0
  BARE_PATH.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = BARE_PATH.exec(source))) {
    const path = trimTrailing(match[1])
    // 路径之外的「前导分隔字符」留在文字段里
    const start = match.index + match[0].length - match[1].length
    if (!path || !hasExtension(path)) continue
    if (start > cursor) segments.push({ text: source.slice(cursor, start) })
    segments.push({ path })
    cursor = start + path.length
  }
  if (cursor === 0) return [{ text: source }]
  if (cursor < source.length) segments.push({ text: source.slice(cursor) })
  return mergeAdjacent(segments)
}

/** 句末标点常被正则一起吞进去，这里往回剥 */
function trimTrailing(path: string): string {
  return path.replace(/[.,;:!?、。，；：！？)\]}】》]+$/, '')
}

function mergeAdjacent(segments: LinkifySegment[]): LinkifySegment[] {
  const merged: LinkifySegment[] = []
  for (const segment of segments) {
    const last = merged[merged.length - 1]
    if (last && 'text' in last && 'text' in segment) {
      merged[merged.length - 1] = { text: last.text + segment.text }
      continue
    }
    merged.push(segment)
  }
  return merged
}

/** 路径 → `file://` URL；逐段编码，文件名里的 `#`、`?` 不会变成片段或查询 */
export function pathToFileUrl(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return `file://${normalized
    .split('/')
    .map((part, index) => (index === 0 ? '' : encodeURIComponent(part)))
    .join('/')}`
}

/** 取所在目录（带尾斜杠）；传进来的已经是目录就原样补斜杠 */
export function directoryOf(path: string): string | null {
  const value = String(path ?? '').replace(/\\/g, '/')
  const index = value.lastIndexOf('/')
  if (index < 0) return null
  return value.slice(0, index + 1) || null
}

/** mdast 的最小结构：只用到 children / type / value，避免为一个插件引入类型依赖 */
interface MdNode {
  type: string
  value?: string
  url?: string
  children?: MdNode[]
}

/**
 * remark 插件：把正文里的绝对路径换成链接。
 *
 * 只改 text 节点 —— 代码块是 `code`、行内代码是 `inlineCode`，都不在遍历范围内，
 * 所以 `cat /etc/hosts` 这种命令不会被动过。
 */
export function remarkFileLinks() {
  return (tree: MdNode): void => {
    walk(tree)
  }
}

function walk(node: MdNode): void {
  if (!node.children) return
  const next: MdNode[] = []
  for (const child of node.children) {
    if (child.type === 'text' && typeof child.value === 'string') {
      const segments = splitFileLinks(child.value)
      if (segments.length === 1 && 'text' in segments[0]) {
        next.push(child)
        continue
      }
      for (const segment of segments) {
        if ('text' in segment) next.push({ type: 'text', value: segment.text })
        else
          next.push({
            type: 'link',
            url: pathToFileUrl(segment.path),
            children: [{ type: 'text', value: segment.path }]
          })
      }
      continue
    }
    walk(child)
    next.push(child)
  }
  node.children = next
}
