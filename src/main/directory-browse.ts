import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

/**
 * Web 版没有系统目录选择框，前端只能靠这个接口逐个目录点进去。
 * 桌面窗口、独立 web 服务与手机访问服务都要回答同样形状的结果，
 * 所以实现放在一处，由各宿主把当前设置传进来。
 */

export interface DirectoryEntry {
  name: string
  path: string
}

export interface DirectoryListing {
  ok: true
  path: string
  parent: string | null
  home: string
  places: DirectoryEntry[]
  entries: DirectoryEntry[]
}

export interface DirectoryListingError {
  ok: false
  error: string
}

export interface ListingInput {
  /** 客户端请求的目录；空串表示「从最近的工作区或主目录开始」 */
  path?: string
  /** 当前打开的工作区，作为空路径时的起点 */
  workspace: string | null
  /** 最近打开过的项目，列进左侧快捷入口 */
  recentWorkspaces: string[]
  home?: string
}

/** 列表太长对手机没有意义，也容易一次拖垮渲染 */
const MAX_ENTRIES = 500
const MAX_PLACES = 8

export function listDirectories(input: ListingInput): DirectoryListing | DirectoryListingError {
  const home = input.home ?? homedir()
  const requested = (input.path ?? '').trim()
  const target = requested || input.workspace || home
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    return { ok: false, error: '目录不存在或不可访问' }
  }

  let names: string[]
  try {
    names = readdirSync(target)
  } catch (cause) {
    return { ok: false, error: `无法读取目录：${String(cause)}` }
  }

  const entries = names
    .filter((name) => {
      try {
        return statSync(join(target, name)).isDirectory()
      } catch {
        return false
      }
    })
    // 隐藏目录排在后面：多数时候用户是来找代码仓库的
    .sort((left, right) => {
      const hidden = Number(left.startsWith('.')) - Number(right.startsWith('.'))
      return hidden !== 0 ? hidden : left.localeCompare(right)
    })
    .slice(0, MAX_ENTRIES)
    .map((name) => ({ name, path: join(target, name) }))

  const parent = dirname(target)
  const places = [
    { name: '主目录', path: home },
    ...input.recentWorkspaces.slice(0, MAX_PLACES).map((item) => ({
      name: basename(item) || item,
      path: item
    }))
  ].filter(
    (place, index, all) =>
      existsSync(place.path) && all.findIndex((item) => item.path === place.path) === index
  )

  return {
    ok: true,
    path: target,
    parent: parent === target ? null : parent,
    home,
    places,
    entries
  }
}
