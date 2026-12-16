import { realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'

/**
 * Web 服务里「这个路径能不能给这次请求看」的判定。
 *
 * 会话里出现的文件路径经常在工作区之外：技能文档在 `~/.agents/skills`，
 * 同一台电脑上的另一个项目、`~/.pi` 里的配置都是。桌面端点这些链接直接在
 * 本机打开，不受任何根目录限制；Web 端却曾经一律要求落在工作区内，于是
 * 同一个链接在桌面端能开、在浏览器里报「路径不在允许范围内」。
 *
 * 两端的差别来自信任模型而不是功能：能连进本机回环端口的人本来就能直接读
 * 这台电脑上的文件，给这些请求再设一层根目录只会挡住正常操作。所以限制只
 * 保留给无法确认是本机用户的请求（远程、带令牌的移动端），由调用方决定
 * 是否使用根目录白名单。
 *
 * 单独成模块是为了能脱离 HTTP 直接测：这部分逻辑此前只埋在 server.ts 的
 * 闭包里，出问题时只能靠起服务、手动点链接来验证。
 */

/** 允许读取的根目录，`null` / 空串表示该条配置不存在 */
export type RootList = readonly (string | null | undefined)[]

/**
 * 解析真实路径，失败返回 null。
 * 真实路径必须参与比较：工作区里的软链可以指到区外，只看字面路径会误判。
 */
function realOrNull(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/** `child` 是否等于 `parent` 或位于其下（按路径分段，不按字符串前缀） */
export function isInsideRoot(child: string, parent: string): boolean {
  if (!child || !parent) return false
  const base = resolve(parent)
  const target = resolve(child)
  if (target === base) return true
  const prefix = base.endsWith(sep) ? base : base + sep
  return target.startsWith(prefix)
}

/**
 * 目标是否落在任意一个根目录里。
 *
 * 真实路径能解析时只认真实路径：工作区里一个指向 `/etc/passwd` 的软链字面上在区内，
 * 跟着它走却在区外，只看字面路径就是一条给远程请求的旁路。目标还不存在（草稿目录、
 * 尚未生成的文件）时没有真实路径可比，才退回字面判断。
 *
 * 根目录也按真实路径比：用户可能把软链路径存成工作区（macOS 的 `/tmp` 本身就是软链），
 * 这时字面根和真实根并不相同。
 */
export function insideAnyRoot(
  candidate: string,
  roots: RootList,
  resolveReal: (path: string) => string | null = realOrNull
): boolean {
  if (!candidate) return false
  const target = resolve(candidate)
  const realTarget = resolveReal(target)
  for (const root of roots) {
    if (typeof root !== 'string' || !root) continue
    const base = resolve(root)
    if (!realTarget) {
      if (isInsideRoot(target, base)) return true
      continue
    }
    const realBase = resolveReal(base)
    if (isInsideRoot(realTarget, realBase ?? base)) return true
  }
  return false
}
