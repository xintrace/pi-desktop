/**
 * 工具 PATH 补齐。
 *
 * 从 Finder / Dock 启动的 macOS 应用继承的是启动器的最小 PATH
 * （通常只有 /usr/bin:/bin:/usr/sbin:/sbin），而不是登录 shell 的 PATH。
 * 于是应用里 spawn 出来的任何进程都看不到用户自己装的工具：
 * pi 扩展 pi-memory 用 execFile('qmd') 探测 qmd，探测失败就提示
 * 「memory_search requires qmd」，即使 qmd 明明已经装好。
 *
 * 这里把登录 shell 通常会补上的目录算出来，合并进 PATH：
 * Node 版本管理器（nvm / fnm / volta / asdf）、~/.local/bin、~/.bun/bin、
 * Homebrew，以及系统目录。已有条目和顺序都保留，只做去重追加。
 */
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const POSIX_SYSTEM_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']

function separatorFor(platform) {
  return platform === 'win32' ? ';' : ':'
}

function splitPath(value, platform) {
  return String(value ?? '')
    .split(separatorFor(platform))
    .filter(Boolean)
}

/** 去掉空值与重复项，保持首次出现的顺序 */
function uniqueDirs(dirs) {
  const seen = new Set()
  const result = []
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue
    seen.add(dir)
    result.push(dir)
  }
  return result
}

/**
 * 登录环境会补上的工具目录（按优先级排序）。
 *
 * @param {object} [options]
 * @param {string} [options.home] 用户主目录
 * @param {NodeJS.ProcessEnv} [options.env] 用于读取 NVM_BIN / VOLTA_HOME 等
 * @param {NodeJS.Platform} [options.platform]
 * @param {(dir: string) => string[]} [options.readdir] 目录列举，便于测试注入
 */
export function commonToolDirs(options = {}) {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const home = options.home ?? env.HOME ?? homedir()
  const readdir = options.readdir ?? ((dir) => readdirSync(dir))
  const dirs = []

  const scanVersions = (base, suffix) => {
    try {
      const versions = readdir(base).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      for (const version of versions) dirs.push(join(base, version, suffix))
    } catch {
      // 目录不存在时忽略
    }
  }

  if (platform === 'win32') {
    if (env.APPDATA) dirs.push(join(env.APPDATA, 'npm'))
    return uniqueDirs(dirs)
  }

  if (env.NVM_BIN) dirs.push(env.NVM_BIN)
  scanVersions(join(home, '.nvm', 'versions', 'node'), 'bin')
  scanVersions(join(home, '.fnm', 'node-versions'), join('installation', 'bin'))
  scanVersions(join(home, '.local', 'share', 'fnm', 'node-versions'), join('installation', 'bin'))
  if (env.VOLTA_HOME) dirs.push(join(env.VOLTA_HOME, 'bin'))
  dirs.push(
    join(home, '.volta', 'bin'),
    join(home, '.asdf', 'shims'),
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.cargo', 'bin')
  )
  // Homebrew 的 node 装在 /opt/homebrew/opt/node@XX/bin，不在默认 PATH 里
  try {
    for (const name of readdir('/opt/homebrew/opt')) {
      if (name === 'node' || name.startsWith('node@')) dirs.push(join('/opt/homebrew/opt', name, 'bin'))
    }
  } catch {
    // 没有 Homebrew 时忽略
  }
  dirs.push(...POSIX_SYSTEM_DIRS)
  return uniqueDirs(dirs)
}

/**
 * 计算补齐后的 PATH：把 missing 目录插到前面，原有条目全部保留。
 *
 * @param {string} currentPath 当前 PATH
 * @param {object} [options]
 * @param {NodeJS.Platform} [options.platform]
 * @param {(dir: string) => boolean} [options.exists] 判断目录是否存在
 * @param {string[]} [options.dirs] 待补目录，默认 commonToolDirs()
 * @returns {string}
 */
export function augmentPath(currentPath, options = {}) {
  const platform = options.platform ?? process.platform
  const exists = options.exists ?? ((dir) => existsSync(dir))
  const dirs = options.dirs ?? commonToolDirs(options)
  const current = splitPath(currentPath, platform)
  const present = new Set(current)
  const missing = dirs.filter((dir) => exists(dir) && !present.has(dir))
  return [...missing, ...current].join(separatorFor(platform))
}

/**
 * 就地补齐 env.PATH，返回是否发生了改动。
 * 在启动任何子进程之前调用一次，后续所有 spawn / execFile 都会继承。
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {object} [options] 透传给 augmentPath
 * @returns {boolean}
 */
export function augmentProcessPath(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform
  const next = augmentPath(env.PATH ?? env.Path ?? '', { ...options, platform })
  if (!next) return false
  if (next === (env.PATH ?? env.Path ?? '')) return false
  env.PATH = next
  return true
}
