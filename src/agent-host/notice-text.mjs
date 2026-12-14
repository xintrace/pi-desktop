/**
 * 子代理 / 工作流完成通知的展示文本。
 *
 * pi-subagents 的 custom 消息是给模型读的：带 markdown 加粗、英文状态标签、
 * 以及 `/var/folders/...` 这种几十个字符的临时目录。原样塞进对话区，用户看到
 * 的就是一大片路径噪音，界面还得为它折行。
 *
 * 这里只做「展示层」整理，不改消息本身：去掉加粗记号、把固定标签换成当前语言、
 * 长路径收成尾部两段。真正的内容（运行 ID、结论正文、返回值）全部保留。
 */

/** 给模型看的内部指令；从这里开始后面都不是给用户看的 */
const INTERNAL_LINE =
  /^\s*(Retention-managed async directory|Session file|Parent action):/i

/** 超过这个长度的路径只留尾部两段，前面用省略号代替 */
const PATH_MAX_CHARS = 56

const LABELS = [
  { prefix: 'workflow receipt', zh: '回执：', en: 'Receipt: ', path: true },
  { prefix: 'workflow run', zh: '工作流：', en: 'Workflow: ', path: false },
  { prefix: 'child run', zh: '子代理运行：', en: 'Child run: ', path: false },
  { prefix: 'output', zh: '产物：', en: 'Output: ', path: true },
  { prefix: 'status', zh: '状态：', en: 'Status: ', path: false }
]

function stripEmphasis(line) {
  // 只处理 **加粗**：`代码` 和 URL 里的星号要原样留着
  return line.replace(/\*\*([^*]+)\*\*/g, '$1')
}

function shortenPath(value) {
  const text = String(value ?? '').trim()
  if (text.length <= PATH_MAX_CHARS) return text
  const parts = text.split('/').filter(Boolean)
  if (parts.length <= 2) return text
  return `…/${parts.slice(-2).join('/')}`
}

function statusText(value, t) {
  const text = String(value ?? '').trim()
  if (/^workflow still running$/i.test(text)) return t('工作流仍在运行', 'workflow still running')
  if (/^workflow completed$/i.test(text)) return t('工作流已完成', 'workflow completed')
  return text
}

/** 首行的「XX 完成：名字」结构统一成一句本地化标题 */
function relabelHead(line, t) {
  const match = /^(?:Background task|Workflow child)\s+(completed|finished|stopped|failed):\s*(.*)$/i.exec(
    line
  )
  if (!match) return null
  const state = match[1].toLowerCase()
  const name = match[2].trim()
  if (state === 'stopped') return t(`子代理已停止：${name}`, `Subagent stopped: ${name}`)
  if (state === 'failed') return t(`子代理失败：${name}`, `Subagent failed: ${name}`)
  return t(`子代理完成：${name}`, `Subagent finished: ${name}`)
}

function relabelLine(line, t) {
  const head = relabelHead(line, t)
  if (head !== null) return head

  const summary = /^Workflow completed with (\d+) child run\(s\)\./.exec(line)
  if (summary) {
    const count = summary[1]
    return line.replace(
      summary[0],
      t(`工作流已完成，共 ${count} 个子运行。`, `Workflow finished with ${count} child run(s).`)
    )
  }

  const label = /^(Workflow receipt|Workflow run|Child run|Output|Status):\s*(.*)$/i.exec(line)
  if (!label) return line
  const entry = LABELS.find((item) => item.prefix === label[1].toLowerCase())
  if (!entry) return line
  const raw = label[2].trim()
  const value = entry.path ? shortenPath(raw) : /^status$/i.test(entry.prefix) ? statusText(raw, t) : raw
  return `${t(entry.zh, entry.en)}${value}`
}

/**
 * @param {string} text custom 消息原文
 * @param {(zh: string, en: string) => string} t 语言选择器；默认中文
 */
export function cleanCustomNotice(text, t = (zh) => zh) {
  if (!text) return ''
  const lines = String(text).split('\n')
  const kept = []
  for (const line of lines) {
    if (INTERNAL_LINE.test(line)) break
    kept.push(line)
  }
  const body = kept
    .map((line) => {
      const cleaned = stripEmphasis(line).trimEnd()
      return cleaned.trim() ? relabelLine(cleaned, t) : ''
    })
    .join('\n')
    // 首尾空行和连续空行压掉，折叠时高度才可预测
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return body
}
