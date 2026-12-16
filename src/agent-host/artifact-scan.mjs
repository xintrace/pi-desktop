/**
 * 产物扫描：判断「这一轮到底产出了哪些文件」。
 *
 * 早期实现只比较 size/mtime，于是测试缓存重建（`runtime/`）、依赖安装
 * （`vendor/`）、`git switch` 恢复文件都会算成本次会话的产物；文件数触顶
 * 时遍历被截断，两次快照的文件集合还会错位，凭空冒出几百个「新增」。
 *
 * 现在分三步判定：
 *   1. 候选集合来自 git：已跟踪文件 + 未被忽略的新文件 + 被忽略但不在
 *      依赖/缓存目录里的产物。`.gitignore` 说了算，依赖目录按名字剪掉，
 *      不会再被遍历上限截断。
 *   2. 只有内容指纹（sha1）真的变了才算产物，mtime 抖动不再误报。
 *   3. 收尾时再与「相对 HEAD 脏」的文件取交集：`git switch`/`git checkout`
 *      把别的分支内容搬进工作区时内容确实变了，但那不是本会话的产出。
 *
 * 被忽略的产物（脚本写进 `reports/`、`logs/` 的 Excel、日志）照旧报出来，
 * 由 git-ignore 打 `ignored` 标记，只是不计入「变更文件」。依赖目录与
 * 仓库根级的构建目录整目录跳过：它们每次安装/构建都整体重建，里面的
 * 文件不是「本会话的产出」，逐个比对只会拖慢每一轮。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

/**
 * 依赖目录：出现在任意层级都剪掉。它们由包管理器整目录重建，
 * 里面的变动与「本次会话产出了什么」无关。
 */
const DEPENDENCY_DIRS = new Set([
  'node_modules',
  'bower_components',
  'jspm_packages',
  'vendor',
  'site-packages',
  '.git',
  '.hg',
  '.svn',
  '.jj',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  'Pods',
  'DerivedData',
  '.gradle',
  '.dart_tool',
  '.terraform'
])

/**
 * 构建输出与工具缓存：只在仓库根目录剪掉。子目录里同名的
 * （例如 `app/runtime/`、`src/build/`）可能是真正的源码。
 * 这些判定只作用于「被忽略/未跟踪」的文件，已跟踪文件一律保留。
 */
const ROOT_OUTPUT_DIRS = new Set([
  'dist',
  'build',
  'out',
  'output',
  'target',
  'coverage',
  'htmlcov',
  'runtime',
  'cache',
  'tmp',
  '.next',
  '.nuxt',
  '.output',
  '.svelte-kit',
  '.angular',
  '.cache',
  '.turbo',
  '.parcel-cache',
  '.nyc_output',
  'release',
  '.release',
  '.idea',
  '.vscode',
  '.fleet',
  '.yarn',
  '.pnpm-store'
])

/** 系统与编辑器制造的一次性文件：出现就剪掉 */
const NOISE_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '.directory', '.localized'])

/** 单次扫描最多记这么多文件，避免超大仓库拖慢每一轮 */
const MAX_TRACKED_FILES = 50_000

/** 单个文件超过这个大小就不做内容比对，避免读取大文件本身成为负担 */
const MAX_TRACKED_BYTES = 512 * 1024 * 1024

/** 超过这个大小只记大小与修改时间：读几十 MB 的产物不值得 */
const MAX_HASH_BYTES = 16 * 1024 * 1024

/**
 * 单次扫描最多读多少字节来算指纹。超预算后剩下的文件退回 size/mtime 比较：
 * 极端仓库里（几十万个文件、每个都很大）不能为了精确性把一轮拖到几十秒。
 */
const MAX_SCAN_HASH_BYTES = 512 * 1024 * 1024

/** 单次问 git 的超时：产物扫描不该拖住一轮的收尾 */
const GIT_TIMEOUT = 10_000

/** stat 缓存最多记这么多条，超出后整体清空，避免长时间运行后无限增长 */
const MAX_CACHE_ENTRIES = 200_000

/**
 * 进程内的 stat 缓存：绝对路径 -> { size, mtimeMs, hash }。
 * 一轮结束时只有少数文件真的变过，命中缓存就不必重新读取内容。
 */
const statCache = new Map()

/**
 * 路径是否落在依赖/缓存目录里，或本身就是系统垃圾文件。
 * 判定只看目录名：`app/runtime.ts` 会被保留，`runtime/x.json` 会被剪掉。
 */
export function isNoiseArtifactPath(path) {
  if (typeof path !== 'string' || !path) return false
  const parts = path.split(/[/\\]/).filter(Boolean)
  if (parts.length === 0) return false
  if (NOISE_FILES.has(parts[parts.length - 1])) return true
  for (let index = 0; index < parts.length - 1; index += 1) {
    if (DEPENDENCY_DIRS.has(parts[index])) return true
    if (index === 0 && ROOT_OUTPUT_DIRS.has(parts[index])) return true
  }
  return false
}

/** 跑一条 git 查询，返回 stdout；失败返回 null */
function gitOutput(root, args) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      timeout: GIT_TIMEOUT,
      maxBuffer: 128 * 1024 * 1024,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    })
  } catch {
    return null
  }
}

/** 跑一条 git 查询，返回以 NUL 分隔的路径列表；失败返回 null */
function gitPathList(root, args) {
  const output = gitOutput(root, args)
  return output === null ? null : output.split('\u0000').filter(Boolean)
}

/**
 * 问 git 要候选文件：已跟踪的 + 未忽略的新文件 + 被忽略的产物文件。
 *
 * 已跟踪和未忽略的文件照单全收——它们是仓库里真正的内容，路径里带
 * `build/`、`storage/` 也只是目录名。被忽略的名单才是噪音来源
 * （依赖、缓存、日志可能几十万个），按目录名剪掉。
 *
 * 不是仓库（或 git 不可用）时返回 null，由调用方退回遍历。
 */
function gitCandidates(root) {
  const tracked = gitPathList(root, ['ls-files', '-z', '-c', '-o', '--exclude-standard'])
  if (!tracked) return null
  const ignored = gitPathList(root, ['ls-files', '-z', '-o', '-i', '--exclude-standard']) ?? []
  const seen = new Set(tracked)
  for (const path of ignored) {
    if (seen.has(path) || isNoiseArtifactPath(path)) continue
    seen.add(path)
    tracked.push(path)
  }
  return tracked
}

/**
 * 收尾时的候选集：工作区里真正「脏」的文件。
 *
 * 相对 HEAD 有差异的文件（改动、新增、被忽略的新产物）才算；`git switch`
 * 搬进来的内容在切换后是干净的，因此不会被当成本会话产物。用
 * `--ignored=traditional` 而不是 `matching`：后者会把整个被忽略目录折叠成
 * 一行，落在里面的新产物（脚本写进被忽略目录的 Excel）就看不见了。
 *
 * 返回 null 表示不是仓库或解析失败，调用方退回完整扫描。
 */
function gitChangedPaths(root) {
  const output = gitOutput(root, [
    'status',
    '--porcelain',
    '-z',
    '--untracked-files=all',
    '--ignored=traditional'
  ])
  if (output === null) return null
  // `status` 输出的是仓库根相对路径，而候选集合要以工作区（cwd）为基准：
  // 工作区是仓库子目录时，得把前缀剥掉，落在工作区外的条目直接丢弃。
  const prefix = (gitOutput(root, ['rev-parse', '--show-prefix']) ?? '').trim()
  const paths = new Set()
  const entries = output.split('\u0000')
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    // 记录格式是「XY 路径」；重命名/复制后面还跟着一条原路径，需要跳过
    if (entry.length < 4) continue
    const code = entry.slice(0, 2)
    const raw = entry.slice(3)
    if (code.startsWith('R') || code.startsWith('C')) index += 1
    // 删除的文件没有内容可算，产物列表本来也只列现存文件
    if (code.includes('D')) continue
    let path = raw.split(sep).join('/')
    // 折叠的整目录（`!! vendor/`）没有具体文件
    if (path.endsWith('/')) continue
    if (prefix) {
      if (!path.startsWith(prefix)) continue
      path = path.slice(prefix.length)
    }
    if (!path) continue
    // 只对未跟踪/被忽略的条目做剪枝：仓库里已跟踪的 `build/`、`runtime/`
    // 目录里的文件同样是源码，改了就该出现在产物里。
    const untracked = code === '??' || code === '!!'
    if (untracked && isNoiseArtifactPath(path)) continue
    paths.add(path)
  }
  return paths
}

/** 没有 git 时遍历整个工作区，跳过依赖、缓存与隐藏目录 */
function walkCandidates(root) {
  const paths = []
  const walk = (dir) => {
    if (paths.length >= MAX_TRACKED_FILES) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (paths.length >= MAX_TRACKED_FILES) return
      if (entry.isDirectory()) {
        const atRoot = dir === root
        if (DEPENDENCY_DIRS.has(entry.name)) continue
        if (atRoot && ROOT_OUTPUT_DIRS.has(entry.name)) continue
        if (entry.name.startsWith('.')) continue
        walk(join(dir, entry.name))
        continue
      }
      if (!entry.isFile()) continue
      if (NOISE_FILES.has(entry.name)) continue
      paths.push(relative(root, join(dir, entry.name)).split(sep).join('/'))
    }
  }
  walk(root)
  return paths
}

/** 读内容算指纹；读不到（权限、刚被删）时返回空串，由大小/时间兜底判定 */
function contentHashOf(full, info) {
  const cached = statCache.get(full)
  if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) return cached.hash
  let hash = ''
  try {
    hash = createHash('sha1').update(readFileSync(full)).digest('hex')
  } catch {
    hash = ''
  }
  if (statCache.size >= MAX_CACHE_ENTRIES) statCache.clear()
  statCache.set(full, { size: info.size, mtimeMs: info.mtimeMs, hash })
  return hash
}

/**
 * 扫一遍工作区，返回「相对路径 -> 大小/修改时间/内容指纹」。
 *
 * 默认扫全部候选（轮次开始时记基线）；`onlyChanged` 为真时只扫工作区里
 * 相对 HEAD 有差异的文件（收尾用），这能挡掉分支切换之类的「内容变了但
 * 不是本会话产出」。候选文件触顶时 Map 上带 `truncated` 标记：此时两次
 * 快照不再覆盖同一批文件，调用方必须放弃「新增」判定，否则又会冒出幽灵产物。
 */
export function scanWorkspace(root, options = {}) {
  const result = new Map()
  if (!root || !existsSync(root)) return result

  const changed = options.onlyChanged ? gitChangedPaths(root) : null
  const candidates = changed ? [...changed] : (gitCandidates(root) ?? walkCandidates(root))
  const truncated = candidates.length >= MAX_TRACKED_FILES
  let hashBudget = MAX_SCAN_HASH_BYTES
  for (const path of candidates) {
    if (result.size >= MAX_TRACKED_FILES) break
    const full = join(root, path)
    try {
      const info = statSync(full)
      if (!info.isFile() || info.size > MAX_TRACKED_BYTES) continue
      const hashable = info.size <= MAX_HASH_BYTES && info.size <= hashBudget
      const hash = hashable ? contentHashOf(full, info) : ''
      if (hashable) hashBudget -= info.size
      result.set(path.split(sep).join('/'), { size: info.size, mtimeMs: info.mtimeMs, hash })
    } catch {
      // 权限不足、符号链接或文件刚被删：跳过即可
    }
  }
  if (truncated) result.truncated = true
  return result
}

/** 两次快照里的同一个文件是否还是同一份内容 */
function sameContent(prev, next) {
  if (prev.hash && next.hash) return prev.hash === next.hash
  // 读不到内容（超大文件、权限问题）时只能退回大小与修改时间
  return prev.size === next.size && prev.mtimeMs === next.mtimeMs
}

/**
 * 比较两次扫描，找出新增或被改动的文件。
 *
 * 只有内容真的变了才算——`touch`、缓存被重写成一样的内容都不会再出现。
 * 纯文本改动不在这里判断：那条链路已有精确 diff，这里只补齐没被
 * write/edit 覆盖的产物（脚本生成的文件、二进制文件等）。
 */
export function diffScans(before, after) {
  const changes = []
  const truncated = !!after?.truncated
  // 没有基线快照（会话是接管/恢复来的，没经过 agent_start）时无法判断
  // 什么是「新增」，宁可这一轮不报产物，也不能把整个工作区报成新增。
  if (!before || typeof before.get !== 'function') return changes
  for (const [path, stamp] of after) {
    const prev = before.get(path)
    if (!prev) {
      // 候选文件被截断时，缺项可能只是这次没扫到，不能当成新增
      if (!truncated) changes.push({ path, size: stamp.size, status: 'added' })
      continue
    }
    if (sameContent(prev, stamp)) continue
    changes.push({ path, size: stamp.size, status: 'modified' })
  }
  // 候选集来自 git 或目录遍历，顺序不可依赖：统一按路径排序，结果可复现
  return changes.sort((a, b) => a.path.localeCompare(b.path))
}

/** 清空 stat 缓存：切换会话或切换工作区后，指纹没有复用价值 */
export function resetScanCache() {
  statCache.clear()
}

/** 常见二进制文档的类型判断，用于在产物列表里给出合适的图标与说明 */
const BINARY_EXTENSIONS = new Set([
  'xlsx',
  'xls',
  'xlsm',
  'docx',
  'doc',
  'pptx',
  'ppt',
  'pdf',
  'zip',
  'gz',
  'tar',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'mp4',
  'mov',
  'mp3',
  'wav',
  'sqlite',
  'db'
])

/** 是否为不适合展示 diff 的二进制文件 */
export function isBinaryArtifact(path) {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  return BINARY_EXTENSIONS.has(ext)
}
