/**
 * 新建会话的「落点」：这一次新建会话到底开在哪个目录。
 *
 * 单独抽出纯函数，是因为这里曾有一个只在跨项目时暴露的 bug：落点被持久化成
 * 某个目录后一直压过「当前打开的项目」——用户从默认工作区切到别的项目、
 * 再新建会话，会话又跳回落点所在的老目录，看起来就是「切了项目，会话却没
 * 跟过去」。根因不是切换失败，而是切换项目并不搬动那个被钉住的落点。
 *
 * 现在的语义：
 * - **默认落点 = 当前打开的项目**，切到哪个项目就在哪个项目里开新会话；
 * - **内置默认工作区**用哨兵 `'scratch'` 表示，是唯一值得跨重启记住的落点；
 * - **项目路径不落盘**：那等于把「无论切到哪都开回这个目录」写死，
 *   正是上面那个 bug。要临时在别的项目里开会话，直接切项目即可。
 *
 * 主进程读写设置、渲染层算落点都走这里，两端判断才一致。
 */

/** 落点取这个哨兵值时，表示内置默认工作区（不属于任何项目） */
export const SCRATCH_WORKSPACE = 'scratch'

/** 落点的存储形态：哨兵、项目路径（旧版遗留），或 null（跟随当前项目） */
export type LandingPin = string | null | undefined

/**
 * 落点是不是内置默认工作区。
 * 设置里可能存哨兵 `'scratch'`，也可能存草稿目录的真实路径（旧版写法），两种都认。
 */
export function isScratchLanding(pin: LandingPin, scratch: string | null): boolean {
  if (!pin) return false
  if (pin === SCRATCH_WORKSPACE) return true
  return Boolean(scratch) && pin === scratch
}

/**
 * 把落点规整成可以落盘的取值。
 *
 * 只有内置默认工作区值得记住；项目路径一律记成 `null`（跟随当前项目）。
 * 把项目写进设置正是「切了项目还开回老目录」的来源，这里不再允许。
 */
export function normalizeLanding(pin: LandingPin, scratch: string | null): string | null {
  return isScratchLanding(pin, scratch) ? SCRATCH_WORKSPACE : null
}

/**
 * 把落点解析成真实目录。
 *
 * 没设落点就跟随当前打开的项目；钉在默认工作区时取草稿目录，
 * 拿不到路径（主进程还没回）也退回当前项目。
 */
export function resolveLanding(
  pin: LandingPin,
  scratch: string | null,
  active: string | null
): string | null {
  if (!pin) return active
  if (isScratchLanding(pin, scratch)) return scratch ?? active
  return pin
}

/**
 * 启动时校准落点：落点必须指向真正打开的项目，指不到就回到「跟随当前项目」。
 *
 * 旧设置里的落点可能钉在另一个目录上，直接沿用会让用户切过去以后新建的
 * 会话仍旧开在旧目录。校准只保留与当前项目一致的那一种落点。
 */
export function reconcileLanding(
  pin: LandingPin,
  scratch: string | null,
  active: string | null
): string | null {
  const normalized = normalizeLanding(pin, scratch)
  if (!normalized) return null
  return resolveLanding(normalized, scratch, active) === active ? normalized : null
}
