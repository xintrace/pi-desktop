/**
 * git 忽略规则判定：区分「这一轮产出了什么」与「仓库里改了什么」。
 *
 * 产物靠「执行前后 stat 差集」补出来，于是构建输出、缓存、`.DS_Store`
 * 这类文件同样会变。它们仍然是产物，但不算仓库里的变更，
 * 所以直接问 git：`check-ignore` 只匹配「未被跟踪的忽略文件」，
 * 强制 `git add -f` 过的文件因此仍然会被当成正常改动。
 */
import { execFile } from 'node:child_process'
import { resolve, sep } from 'node:path'

/** 单次询问的超时：忽略判定不该拖慢一轮的收尾 */
const TIMEOUT = 5_000

/** 一批喂给 git 的路径条数：避免输入过大，也便于尽快放弃 */
const MAX_BATCH = 500

function isInside(cwd, path) {
  const root = resolve(cwd)
  const absolute = resolve(path)
  return absolute === root || absolute.startsWith(`${root}${sep}`)
}

/** 问一次 git：返回被忽略的绝对路径列表（git 原样回显输入） */
function checkIgnore(cwd, paths) {
  return new Promise((resolvePromise) => {
    const child = execFile(
      'git',
      ['check-ignore', '--stdin', '-z'],
      {
        cwd,
        timeout: TIMEOUT,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
      },
      (_error, stdout) => {
        // 不是仓库时 git 以 128 退出且没有输出：那就一个都不忽略
        resolvePromise(String(stdout ?? ''))
      }
    )
    // git 提前退出时写入 stdin 会 EPIPE，忽略即可
    child.stdin?.on('error', () => {})
    child.stdin?.end(paths.length > 0 ? `${paths.join('\u0000')}\u0000` : '')
  })
}

/**
 * 从一批路径里挑出被 `.gitignore` / `.git/info/exclude` 忽略的那些。
 *
 * 只检查工作区内的路径：`check-ignore` 遇到仓库外的路径会直接报错退出，
 * 一次报错会把同一批里后面的判定结果一起丢掉。返回值保持调用方传入的原字符串，
 * 调用方可以直接用恒等比较来过滤自己持有的记录。
 */
export async function ignoredPaths(cwd, paths) {
  const ignored = new Set()
  if (!cwd || !Array.isArray(paths) || paths.length === 0) return ignored

  /** 绝对路径 -> 调用方传入的原始字符串 */
  const originals = new Map()
  for (const path of paths) {
    if (typeof path !== 'string' || !path) continue
    if (!isInside(cwd, path)) continue
    const absolute = resolve(path)
    const list = originals.get(absolute)
    if (list) list.push(path)
    else {
      originals.set(absolute, [path])
    }
  }
  if (originals.size === 0) return ignored

  const candidates = [...originals.keys()]
  for (let index = 0; index < candidates.length; index += MAX_BATCH) {
    const batch = candidates.slice(index, index + MAX_BATCH)
    const output = await checkIgnore(cwd, batch)
    for (const matched of output.split('\u0000')) {
      if (!matched) continue
      for (const original of originals.get(matched) ?? [matched]) ignored.add(original)
    }
  }
  return ignored
}

/**
 * 给命中忽略规则的条目打上 `ignored: true`，其余原样保留。
 *
 * 不直接删掉：被忽略的文件同样是这一轮的产物（脚本生成的 Excel、
 * 构建出来的压缩包），产物面板要看得到；只是「变更文件」不该统计它们。
 * 没有命中时返回原数组，调用方可以放心比较引用。
 */
export async function markIgnored(cwd, items) {
  if (!Array.isArray(items) || items.length === 0) return items ?? []
  const ignored = await ignoredPaths(
    cwd,
    items.map((item) => item?.path)
  )
  if (ignored.size === 0) return items
  return items.map((item) => (item?.path && ignored.has(item.path) ? { ...item, ignored: true } : item))
}
