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

/** 某个工作区当前打开的全部通道 */
export function channelsOf(slices: Record<string, ChannelSliceLike>, workspace: string): string[] {
  return Object.entries(slices)
    .filter(([, slice]) => slice.workspace === workspace)
    .map(([channel]) => channel)
}

/** 宿主上报的一条存活通道（页面刷新后用来认回原来的 host） */
export interface LiveChannel {
  channel: string
  workspace: string
  sessionFile: string | null
  streaming: boolean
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
  const chosen = byFile ?? (runningDrafts.length === 1 ? runningDrafts[0] : undefined)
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
