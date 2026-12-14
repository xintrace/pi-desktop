/**
 * 通知（notice）的排版拆分。
 *
 * 子代理 / 工作流的完成回执是「首行一句结论 + 后面一坨运行 ID、产物路径、JSON」，
 * 整段铺开会把对话列撑爆，也没人愿意读。这里把首行拆成标题、其余拆成正文，
 * 正文过长时交给界面折叠，用户想看再展开。
 */

export interface NoticeParts {
  /** 首行结论；太长或没有正文时留空，整段都当正文，避免截断丢信息 */
  title: string
  /** 标题之外的正文（可能为空） */
  body: string
  /** 正文是否长到需要默认折叠 */
  foldable: boolean
}

/** 首行超过这个长度就不再当标题，整段一起进正文 */
const TITLE_MAX_CHARS = 200
/**
 * 正文超过这个字符数，或者超过这么多非空行，就默认折叠。
 * 阈值故意比「一条正常的完成通知」宽：四五行的运行 ID / 产物路径应当直接看全，
 * 只有整段工作流回执那种几千字的才需要点开。
 */
const FOLD_MAX_CHARS = 400
const FOLD_MAX_LINES = 6

function isLongBody(body: string): boolean {
  if (body.length > FOLD_MAX_CHARS) return true
  let lines = 0
  for (const line of body.split('\n')) {
    if (!line.trim()) continue
    lines += 1
    if (lines > FOLD_MAX_LINES) return true
  }
  return false
}

export function splitNotice(text: string): NoticeParts {
  const lines = String(text ?? '').split('\n')
  const index = lines.findIndex((line) => line.trim().length > 0)
  if (index < 0) return { title: '', body: '', foldable: false }
  const first = lines[index].trim()
  const rest = lines
    .slice(index + 1)
    .join('\n')
    .trim()
  // 单行通知没有正文可拆；首行本身太长时也整段保留，宁可折叠也不截断
  if (!rest || first.length > TITLE_MAX_CHARS) {
    const body = rest ? `${first}\n${rest}` : first
    return { title: '', body, foldable: isLongBody(body) }
  }
  return { title: first, body: rest, foldable: isLongBody(rest) }
}
