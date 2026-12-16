import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * 把用户可见路径换成本机绝对路径。
 *
 * 会话里出现的路径有三种写法：`~/x`、文件面板里带来的相对路径、以及带行号的
 * `/a/b.ts:24`（编辑器跳转格式）。渲染层已经拼好了绝对路径，这里只兜底展开
 * 家目录 —— 主进程不能假设渲染层一定读过工作区设置。
 *
 * 单独放在这个模块是为了能脱离 Electron 直接测（settings 会拉起整个应用）。
 */
export function expandPath(input: string, home = process.env.HOME || homedir()): string {
  const value = String(input ?? '').trim()
  if (!value) return value
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(home, value.slice(2))
  return value
}
