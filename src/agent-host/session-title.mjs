/**
 * 「智能重命名」的纯函数部分：从会话 JSONL 抽出可读片段、拼标题请求、
 * 再把模型输出规整成能直接写进侧栏的标题。
 *
 * 放在独立模块里是为了能单测：真正发请求的地方（index.mjs）只负责选模型、
 * 超时与失败兜底，这里不碰网络也不碰文件。
 */

/** 模型偶尔会返回「标题：xxx」或 markdown，这些前缀在落盘前要剥掉 */
const TITLE_PREFIX = /^(?:会话)?(?:标题|名称|title|name)\s*[:：]\s*/i

/** 只是把原文换个说法，没有信息量的标题，不如让用户自己写 */
const WEAK_TITLES = new Set([
  '新会话',
  '未命名会话',
  '空会话',
  '会话',
  '聊天',
  '对话',
  '标题',
  'session',
  'untitled',
  'new session',
  'chat',
  'conversation',
  'title'
])

const QUOTES = /^[\s"'“”‘’`「」『』《》]+|[\s"'“”‘’`「」『』《》]+$/g
const TRAILING = /[。．.，,；;：:!！?？~～、\s]+$/

function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join(' ')
}

/**
 * 从会话 JSONL 里取出对话片段。
 *
 * 只认 user / assistant 的文本：system 提示、工具调用参数与结果都是噪音，
 * 塞进标题请求既费 token 又容易让模型复述一堆路径。
 *
 * @param {string | string[]} source 会话文件内容或已切好的行
 * @returns {Array<{ role: 'user' | 'assistant', text: string }>}
 */
export function readSessionTitleMessages(source) {
  const lines = Array.isArray(source) ? source : String(source ?? '').split(/\r?\n/)
  const messages = []
  for (const line of lines) {
    const raw = typeof line === 'string' ? line.trim() : ''
    if (!raw) continue
    let entry
    try {
      entry = JSON.parse(raw)
    } catch {
      // 会话文件尾部可能被截断，坏行直接跳过
      continue
    }
    if (!entry || entry.type !== 'message') continue
    const role = entry.message?.role
    if (role !== 'user' && role !== 'assistant') continue
    const text = textOfContent(entry.message?.content).replace(/\s+/g, ' ').trim()
    if (!text) continue
    messages.push({ role, text })
  }
  return messages
}

/**
 * 挑几条最能代表任务的消息：开头几条交代目标，最后一条说明当前进展。
 * 太长的一律截断，保证请求体可预期。
 */
export function pickTitleMessages(messages, options = {}) {
  const maxMessages = options.maxMessages ?? 4
  const maxChars = options.maxChars ?? 320
  const list = Array.isArray(messages) ? messages.filter((item) => item?.text) : []
  if (list.length === 0) return []
  const clipped = (item) => ({
    role: item.role,
    text: item.text.length > maxChars ? `${item.text.slice(0, maxChars)}…` : item.text
  })
  if (list.length <= maxMessages) return list.map(clipped)

  const head = Math.max(1, Math.ceil(maxMessages / 2))
  const tail = Math.max(1, maxMessages - head)
  const picked = [...list.slice(0, head), ...list.slice(list.length - tail)]
  return picked.map(clipped)
}

/**
 * 标题请求：系统提示约束输出形态，用户消息只给对话片段。
 * 语言跟随对话内容，不跟界面语言，否则中文任务会被改名成英文。
 */
export function buildTitleRequest(messages, options = {}) {
  const systemPrompt = [
    'You name chat sessions for a coding agent.',
    'Reply with one short session title and nothing else.',
    'Rules:',
    '- Capture the concrete task or topic, not the tone of the conversation.',
    '- At most 24 characters for Chinese/Japanese/Korean, at most 8 words otherwise.',
    '- No surrounding quotes, no trailing punctuation, no markdown, no "Title:" prefix.',
    '- Never include file paths, URLs, session ids, commit hashes or tool names.',
    '- Use the language of the conversation; if it is mixed, prefer Chinese when the user wrote Chinese.'
  ].join('\n')

  const sample = pickTitleMessages(messages, options)
  const transcript = sample
    .map((item) => `${item.role === 'user' ? 'User' : 'Assistant'}: ${item.text}`)
    .join('\n')

  const userPrompt = [
    'Conversation excerpt:',
    '<conversation>',
    transcript,
    '</conversation>',
    '',
    'Write the session title now.'
  ].join('\n')

  return { systemPrompt, userPrompt }
}

/**
 * 把模型输出规整成侧栏能显示的标题。
 *
 * 多行只取第一条非空行；去掉加粗、代码记号、书名号与末尾标点；
 * 过长时按中日韩字符 / 拉丁单词分别截断；没有信息量的标题返回空串，
 * 由调用方当作失败处理，不要拿「会话」之类当名字。
 */
export function normalizeSessionTitle(raw, options = {}) {
  const maxCjk = options.maxCjk ?? 24
  const maxLatin = options.maxLatin ?? 64
  let text = String(raw ?? '')
  if (!text.trim()) return ''
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
  if (!firstLine) return ''
  text = firstLine
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^[「『《【[]\s*/, '')
    .replace(/\s*[」』》】\]]$/, '')
  text = text.replace(TITLE_PREFIX, '')
  text = text.replace(QUOTES, '').replace(TRAILING, '').trim()
  text = text.replace(/\s+/g, ' ')
  if (!text) return ''

  const cjk = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/.test(text)
  const limit = cjk ? maxCjk : maxLatin
  if (text.length > limit) {
    if (cjk) text = text.slice(0, limit)
    else {
      const words = text.split(' ')
      let kept = ''
      for (const word of words) {
        const next = kept ? `${kept} ${word}` : word
        if (next.length > limit) break
        kept = next
      }
      text = kept || text.slice(0, limit)
    }
    text = text.replace(TRAILING, '').trim()
  }
  text = text.replace(QUOTES, '').replace(TRAILING, '').trim()
  if (!text) return ''
  const weak = text.toLowerCase()
  if (WEAK_TITLES.has(weak) || WEAK_TITLES.has(text)) return ''
  return text
}

/**
 * 从模型响应里取标题。报错、被取消、空内容都返回 null；命中 token 上限时
 * 标题可能被截断，但只要仍是完整的一行就直接用——标题本来就只有一行。
 */
export function titleFromResponse(response) {
  if (!response) return null
  if (response.stopReason === 'error' || response.stopReason === 'aborted') return null
  const text = textOfContent(response.content)
  const name = normalizeSessionTitle(text)
  return name || null
}
