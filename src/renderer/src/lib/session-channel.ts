/**
 * 会话通道：一个项目可以同时挂多条通道，每条通道跑一个会话。
 *
 * 之所以要抽出来，是因为「打开会话」不能再看「当前项目是不是正在运行」——
 * 那条限制会让用户在等一个会话跑完之前无法看别的会话。现在打开会话只需
 * 决定它落在哪条通道上：已经挂着就切过去（后台继续跑），没挂就新开一条。
 */

export interface ChannelSliceLike {
  workspace: string
  session: { file: string | null; id: string } | null
  streaming: boolean
  /** 刚分配、还没拿到会话快照的通道用它认领目标会话，避免连点开两条 host */
  pendingOpenFile?: string | null
}

export interface ChannelPlan {
  /** 要落到哪条通道上 */
  channel: string
  /** 这条通道是不是新开的（需要先 init host） */
  created: boolean
  /** 该会话是不是已经在后台跑着 */
  running: boolean
}

/** 会话键：工作区 + 会话文件，侧栏与会话通道映射都用它 */
export function channelSessionKey(workspace: string, file: string | null | undefined): string {
  return `${workspace}\u0000${file ?? ''}`
}

/**
 * 通道里现在装的是不是这个会话。
 *
 * 光看「通道还在」不够：分支、导入会话、归档后重开都会让同一个 host 换到
 * 另一个会话文件上，映射却还指着它。这时的映射已经过期，复用会让用户点回
 * 旧会话时界面一动不动（打开逻辑以为「已经在这个会话上了」）。
 */
export function channelHoldsSession(
  slice: ChannelSliceLike | undefined,
  file: string
): boolean {
  if (!slice) return false
  if (slice.session) return (slice.session.file ?? null) === file
  // 会话快照还没回来：刚分配的通道靠 pendingOpenFile 认领，
  // 否则连点同一会话会各开一条 host。
  return (slice.pendingOpenFile ?? null) === file
}

/**
 * 决定打开某个会话时应该用哪条通道。
 *
 * @param workspace      会话所属项目
 * @param file           要打开的会话文件
 * @param slices         现有通道切片
 * @param sessionChannels 会话键 -> 通道
 * @param allocate       新通道的键（只在需要时调用一次）
 */
export function planSessionChannel(
  workspace: string,
  file: string,
  slices: Record<string, ChannelSliceLike>,
  sessionChannels: Record<string, string>,
  allocate: () => string
): ChannelPlan {
  const key = channelSessionKey(workspace, file)
  const mapped = sessionChannels[key]
  if (mapped && slices[mapped]) {
    const slice = slices[mapped]
    // 映射只在通道确实装着这个会话时才算数；已经换了会话的通道要重新开，
    // 否则点回旧会话没有任何命令发出。
    if (slice.workspace === workspace && channelHoldsSession(slice, file)) {
      return { channel: mapped, created: false, running: slice.streaming === true }
    }
  }
  // 没登记过映射但某条通道正好停在这个会话上：复用它，避免重复开 host
  for (const [channel, slice] of Object.entries(slices)) {
    if (slice.workspace !== workspace) continue
    if (!channelHoldsSession(slice, file)) continue
    return { channel, created: false, running: slice.streaming === true }
  }
  return { channel: allocate(), created: true, running: false }
}

/**
 * 本页面内存里已经装着该会话的通道；没有就返回 null。
 * 与 planSessionChannel 的区别是不分配新通道，调用方据此决定是否先问宿主
 * 有没有别的页面/切换前就已经打开的同一会话。
 */
export function findSessionChannel(
  workspace: string,
  file: string,
  slices: Record<string, ChannelSliceLike>,
  sessionChannels: Record<string, string>
): string | null {
  const mapped = sessionChannels[channelSessionKey(workspace, file)]
  if (
    mapped &&
    slices[mapped]?.workspace === workspace &&
    channelHoldsSession(slices[mapped], file)
  ) {
    return mapped
  }
  for (const [channel, slice] of Object.entries(slices)) {
    if (slice.workspace !== workspace) continue
    if (channelHoldsSession(slice, file)) return channel
  }
  return null
}

/** 某个工作区当前打开的全部通道 */
export function channelsOf(slices: Record<string, ChannelSliceLike>, workspace: string): string[] {
  return Object.entries(slices)
    .filter(([, slice]) => slice.workspace === workspace)
    .map(([channel]) => channel)
}

/**
 * 打开会话的点击序号：同一个工作区里后点的赢。
 *
 * openSession 在发 open-session 之前要等宿主的通道清单（跨进程，几十毫秒起）。
 * 这段时间里用户可能已经点了另一个会话，先点的那次如果照样落地，就会把用户
 * 刚选的会话抢回去；反过来，如果只判断「当前通道有没有变」，先点的那次会把
 * 后点的那次顶掉，最后一次点击反而什么都没发生。两边都不能靠对比通道，
 * 只能按点击顺序判定：只有最新一次点击允许继续。
 */
export function createOpenIntents(): {
  begin: (workspace: string) => number
  isLatest: (workspace: string, token: number) => boolean
} {
  const latest = new Map<string, number>()
  let seq = 0
  return {
    begin(workspace) {
      seq += 1
      latest.set(workspace, seq)
      return seq
    },
    isLatest(workspace, token) {
      return latest.get(workspace) === token
    }
  }
}

/** 宿主上报的一条存活通道（页面刷新后用来认回原来的 host） */
export interface LiveChannel {
  channel: string
  workspace: string
  sessionFile: string | null
  streaming: boolean
}

/**
 * 宿主上已经有通道装着这个会话文件时返回它（优先正在跑的那条）。
 * 同一条会话绝不能在另一个 host 里再开一份：旧 host 还在生成，新 host
 * 不在流式，页面接上去就显示成「回复停住、会话空闲」。
 */
export function findLiveChannelForSession(
  workspace: string,
  file: string,
  live: LiveChannel[]
): LiveChannel | null {
  const owned = live.filter(
    (item) => item.workspace === workspace && item.channel && item.sessionFile === file
  )
  if (owned.length === 0) return null
  return owned.find((item) => item.streaming) ?? owned[0]
}

export interface AdoptionPlan {
  /** 页面应该接哪条通道；alive 为 false 时是主通道 */
  channel: string
  /** true 表示这条通道在宿主上已经跑着，只需发 attach-session 认领 */
  alive: boolean
}

/**
 * 刷新页面后决定「用哪条通道接回原来的会话」。
 *
 * 页面刚加载时内存里只有一条主通道（键 = 工作区），而宿主上的 host 进程
 * 并没有跟着刷新死掉。如果直接按 lastSessionFile 在主通道上重新 open-session，
 * 同一个会话文件就会被两个 host 各开一份：旧的那份还在生成，新的那份不流式，
 * 用户看到的就是「刷新一下，回复停住了」。
 *
 * 选择顺序：
 * 1. 宿主上正装着上次那个会话的通道（最贴近用户预期，正在跑也照样接）；
 * 2. 否则正在跑一条还没有落盘文件的草稿会话，且这样的通道只有一条（用户看的就是它，
 *    接错就等于「回复停了」）。不接「跑着别的已落盘会话」的通道：那多半是另一个
 *    标签页或手机端在用，把本条页面切过去等于劫持别人的视图；
 * 3. 都没有就空出主通道，由调用方正常 open-session——宁可多开一个 host，
 *    也不要让本条页面显示成别人的会话。
 *
 * 只接管一条、也不关闭别的通道：同一个项目可能还有另一个标签页或手机端
 * 正用着它们，刷新不该把别人的 host 一起收走。
 */
export function planChannelAdoption(
  workspace: string,
  lastSessionFile: string | null,
  live: LiveChannel[]
): AdoptionPlan {
  const primary = workspace
  const owned = live.filter((item) => item.workspace === workspace && item.channel)
  const byFile = lastSessionFile
    ? owned.find((item) => item.sessionFile === lastSessionFile)
    : undefined
  const runningDrafts = owned.filter((item) => item.streaming && !item.sessionFile)
  let chosen = byFile ?? (runningDrafts.length === 1 ? runningDrafts[0] : undefined)
  if (!chosen && !lastSessionFile) {
    // 刷新后不知道上次的会话文件（或刚切回一个本页面还没加载过的项目）：
    // 宿主上的通道都是同一会话、或只有一条在跑时，仍能安全地接回它。
    const withFile = owned.filter((item) => item.sessionFile)
    const files = new Set(withFile.map((item) => item.sessionFile))
    if (files.size === 1) {
      chosen = withFile.find((item) => item.streaming) ?? withFile[0]
    } else {
      const running = withFile.filter((item) => item.streaming)
      if (running.length === 1) chosen = running[0]
    }
  }
  if (!chosen) return { channel: primary, alive: false }
  return { channel: chosen.channel, alive: true }
}

/**
 * 当前显示哪条通道：优先用户最近点开的那条，否则回退到第一条。
 * 一条都没有时返回 null（调用方据此新建）。
 */
export function resolveActiveChannel(
  slices: Record<string, ChannelSliceLike>,
  activeChannels: Record<string, string>,
  workspace: string | null
): string | null {
  if (!workspace) return null
  const pinned = activeChannels[workspace]
  if (pinned && slices[pinned]?.workspace === workspace) return pinned
  return channelsOf(slices, workspace)[0] ?? null
}

/**
 * 挑出可以回收的通道：不回收当前显示的、也不回收还在跑的那条。
 * 每个会话一个 host 进程，只开不关内存会只涨不落。
 */
export function pickRecyclableChannels(
  slices: Record<string, ChannelSliceLike>,
  workspace: string,
  current: string | null,
  usedAt: Record<string, number>,
  limit: number
): string[] {
  const owned = Object.keys(slices).filter((channel) => slices[channel]?.workspace === workspace)
  if (owned.length <= limit) return []
  const candidates = owned
    .filter((channel) => channel !== current && slices[channel]?.streaming !== true)
    .sort((a, b) => (usedAt[a] ?? 0) - (usedAt[b] ?? 0))
  // 超出的数量要按「还能回收的通道」算：当前会话和正在跑的会被保留，
  // 用 owned.length 直接减 limit 会把它们也算进可回收里，多关一条。
  return candidates.slice(0, Math.max(0, owned.length - limit))
}
