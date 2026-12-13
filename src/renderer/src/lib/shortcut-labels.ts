/**
 * 快捷键提示的按键文案。
 *
 * 之前菜单、命令面板、设置页三处都把 ⌘ 写死在字符串里，结果 Windows /
 * Linux 用户和手机浏览器看到的都是 Mac 键位。这里统一按平台换算：
 * macOS 用符号（⌘ ⇧ ⌥），其它平台用可读的英文键名加号连接。
 */

/** 是否 Apple 平台；iPad 上的 Safari 会把 UA 写成 Mac，也一并按 ⌘ 显示 */
export const IS_APPLE_PLATFORM: boolean = (() => {
  if (typeof navigator === 'undefined') return true
  const source = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`
  return /Mac|iPhone|iPad|iPod/i.test(source)
})()

const MOD = IS_APPLE_PLATFORM ? '⌘' : 'Ctrl'
const SHIFT = IS_APPLE_PLATFORM ? '⇧' : 'Shift'
const ALT = IS_APPLE_PLATFORM ? '⌥' : 'Alt'

/** 触屏设备通常没有物理键盘，提示键位只会干扰 */
export const HAS_PHYSICAL_KEYBOARD: boolean = (() => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
  return !window.matchMedia('(hover: none) and (pointer: coarse)').matches
})()

/** 按键组合，例如 shortcutKeys('N') → ['⌘', 'N'] */
export function shortcutKeys(key: string, options: { shift?: boolean; alt?: boolean } = {}): string[] {
  const keys = [MOD]
  if (options.shift) keys.push(SHIFT)
  if (options.alt) keys.push(ALT)
  keys.push(key)
  return keys
}

/** 单行提示，例如 shortcutLabel('N') → '⌘N'，非 Apple 平台为 'Ctrl+N' */
export function shortcutLabel(key: string, options: { shift?: boolean; alt?: boolean } = {}): string {
  const keys = shortcutKeys(key, options)
  return IS_APPLE_PLATFORM ? keys.join('') : keys.join('+')
}

/** 视图切换提示，数字键固定带 Shift */
export function viewShortcutLabelFor(digit: number | undefined): string | null {
  return digit === undefined ? null : shortcutLabel(String(digit), { shift: true })
}
