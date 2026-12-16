/**
 * 输入框引用：把外部文件读成可引用的数据，并给它们安排互不冲突的身份。
 *
 * 这里单独抽出来，是因为「一次添加多个图片」有两个容易踩的点：
 * 1. 剪贴板截图和浏览器里选的文件没有磁盘路径，按名字去重会把第二张静默丢掉；
 * 2. 同名的卡片并排放着，用户分不清哪张是哪张。
 * 所以有真实路径的才按路径去重，其余每次都是一份新引用，并自动编号。
 */
import type { ComposerRef, RefFileData } from '../../../shared/protocol'

/** 单张图片上限：超过让用户自己压缩，避免把大图塞进请求 */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024
/** 单个内联文本上限：更大的文件改用 @ 让 pi 自己读 */
export const MAX_TEXT_BYTES = 256 * 1024
/** 一次最多收下多少个文件，避免一次拖进几百张把输入框撑爆 */
export const MAX_FILES_PER_ADD = 12

let fallbackSeq = 0

/**
 * 按扩展名猜 MIME。
 * 从 Finder 拖入或粘贴的本机文件常常没有 type（Chromium 只按扩展名兜底），
 * 只信 file.type 会把图片当文本读成乱码。
 */
const EXTENSION_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp'
}

export function mimeOfFileName(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return ''
  return EXTENSION_MIME[name.slice(dot + 1).toLowerCase()] ?? ''
}

/** 只有真实磁盘路径才算「同一个文件」；名字、相对路径都不足以去重 */
export function realPathOf(path: string | undefined): string {
  if (!path) return ''
  if (path.startsWith('/')) return path
  if (/^[A-Za-z]:[\\/]/.test(path)) return path
  return ''
}

function stemOf(label: string): { stem: string; ext: string } {
  const dot = label.lastIndexOf('.')
  if (dot <= 0) return { stem: label, ext: '' }
  return { stem: label.slice(0, dot), ext: label.slice(dot) }
}

/** 同名卡片自动编号：image.png、image 2.png、image 3.png */
export function uniqueLabel(label: string, taken: Set<string>): string {
  const base = label.trim() || 'file'
  if (!taken.has(base)) return base
  const { stem, ext } = stemOf(base)
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${stem} ${index}${ext}`
    if (!taken.has(candidate)) return candidate
  }
  return `${stem} ${Date.now()}${ext}`
}

export interface RefPlan {
  added: ComposerRef[]
  /** 因为真实路径已经在输入框里而跳过的条数 */
  skipped: number
}

/**
 * 把一批读好的文件排成新的引用卡片。
 * - 有真实路径的按路径去重，重复添加直接跳过
 * - 没有路径的（剪贴板图片、浏览器里选的文件）每次都算新的一件，id 用 seed 保证不撞
 */
export function planRefFiles(
  existing: ComposerRef[],
  incoming: RefFileData[],
  options: { seed?: () => string; limit?: number } = {}
): RefPlan {
  const limit = Math.max(1, options.limit ?? MAX_FILES_PER_ADD)
  const seed = options.seed ?? ((): string => `${Date.now()}-${++fallbackSeq}`)
  const ids = new Set(existing.map((ref) => ref.id))
  const labels = new Set(existing.map((ref) => ref.label))
  const added: ComposerRef[] = []
  let skipped = 0

  for (const file of incoming.slice(0, limit)) {
    const kind: ComposerRef['kind'] = file.kind === 'image' ? 'image' : 'file'
    const key = realPathOf(file.path)
    const id = key ? `${kind}:${key}` : `${kind}:ref-${seed()}`
    if (ids.has(id)) {
      skipped += 1
      continue
    }
    ids.add(id)
    const label = uniqueLabel(file.name || (key ? key.split(/[\\/]/).pop() ?? '' : ''), labels)
    labels.add(label)
    added.push({
      id,
      kind,
      label,
      ...(key ? { path: key } : {}),
      ...(file.dataUrl ? { dataUrl: file.dataUrl } : {}),
      ...(file.mimeType ? { mimeType: file.mimeType } : {}),
      ...(file.content !== undefined ? { content: file.content } : {}),
      ...(file.size ? { size: file.size } : {}),
      ...(file.error ? { error: file.error } : {})
    })
  }

  return { added, skipped }
}

/** 浏览器运行时把 File 直接读成引用数据：桌面端拿不到磁盘路径时也走这条路 */
export function readLocalFile(file: File): Promise<RefFileData> {
  const base = { path: '', name: file.name || 'file', size: file.size }
  const mimeType = file.type || mimeOfFileName(file.name || '')
  const image = mimeType.startsWith('image/')
  if (image && file.size > MAX_IMAGE_BYTES) {
    return Promise.resolve({ ...base, kind: 'image', mimeType, error: '图片超过 8 MB，请先压缩' })
  }
  if (!image && file.size > MAX_TEXT_BYTES) {
    return Promise.resolve({
      ...base,
      kind: 'binary',
      mimeType,
      error: '文件超过 256 KB，请改用 @ 引用让 pi 自己读'
    })
  }
  if (image && file.size === 0) {
    return Promise.resolve({ ...base, kind: 'image', mimeType, error: '无法解析这张图片' })
  }
  return new Promise((resolve) => {
    const reader = new FileReader()
    const fail = (): void => resolve({ ...base, kind: image ? 'image' : 'text', mimeType, error: '读取失败' })
    reader.onerror = fail
    reader.onload = () => {
      const result = reader.result
      if (typeof result !== 'string') {
        fail()
        return
      }
      resolve(
        image
          ? { ...base, kind: 'image', mimeType: mimeType || 'image/png', dataUrl: result }
          : { ...base, kind: 'text', mimeType, content: result }
      )
    }
    if (image) reader.readAsDataURL(file)
    else reader.readAsText(file)
  })
}

/** 粘贴事件里带的图片文件；剪贴板只给了类型没给文件时返回空数组 */
export function imageFilesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) return []
  const isImage = (file: File): boolean =>
    (file.type || mimeOfFileName(file.name || '')).startsWith('image/')
  const files: File[] = []
  const seen = new Set<string>()
  for (const file of Array.from(data.files ?? [])) {
    if (!isImage(file)) continue
    const key = `${file.name}:${file.size}:${file.lastModified}`
    if (seen.has(key)) continue
    seen.add(key)
    files.push(file)
  }
  if (files.length > 0) return files
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
    const file = item.getAsFile()
    if (!file) continue
    if (!isImage(file)) continue
    const key = `${file.name}:${file.size}:${file.lastModified}`
    if (seen.has(key)) continue
    seen.add(key)
    files.push(file)
  }
  return files
}

/** 剪贴板里是否声明了图片（有些应用只放类型，paste 事件里拿不到文件内容） */
export function clipboardHasImage(data: DataTransfer | null): boolean {
  if (!data) return false
  return Array.from(data.items ?? []).some((item) => item.type.startsWith('image/'))
}
