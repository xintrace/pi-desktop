import type { CSSProperties, ReactElement } from 'react'

/** 24 网格 lucide 图标缩放后的线宽，作为全局图标的视觉基准 */
const LUCIDE_STROKE = 1.3
const LUCIDE_SCALE = 0.66667
/** 16 网格手绘图标使用与缩放后 lucide 相同的等效线宽 */
const STROKE_WIDTH = LUCIDE_STROKE * LUCIDE_SCALE

const strokeProps = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: STROKE_WIDTH,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const
}

/** 24 网格图标按 2/3 缩到 16 网格，线宽随缩放变细，保持导航栏的轻盈感 */
function lucide(children: ReactElement, strokeWidth = LUCIDE_STROKE): ReactElement {
  return (
    <g transform={`scale(${LUCIDE_SCALE})`} strokeWidth={strokeWidth}>
      {children}
    </g>
  )
}

const paths: Record<string, ReactElement> = {
  chart: <><path d="M2.8 2.8v10.4h10.4M5.5 10.7V7.5M8.5 10.7V4.8M11.5 10.7V6.3" /></>,
  plus: <path d="M8 3.2v9.6M3.2 8h9.6" />,
  // 跳到最新消息
  'arrow-down': <path d="M8 3v9.6M4.4 9 8 12.7l3.6-3.7" />,
  // 全屏查看 / 退出全屏
  expand: <path d="M6.2 2.8H2.8v3.4M9.8 2.8h3.4v3.4M6.2 13.2H2.8V9.8M9.8 13.2h3.4V9.8" />,
  collapse: <path d="M2.8 6.2h3.4V2.8M13.2 6.2H9.8V2.8M2.8 9.8h3.4v3.4M13.2 9.8H9.8v3.4" />,
  'chevron-down': <path d="m4 6 4 4 4-4" />,
  'chevron-right': <path d="m6 4 4 4-4 4" />,
  'chevron-left': <path d="m10 4-4 4 4 4" />,
  send: <path d="M8 12.6V3.6M4.4 7.2 8 3.5l3.6 3.7" />,
  stop: <rect x="3.6" y="3.6" width="8.8" height="8.8" rx="2.1" fill="currentColor" stroke="none" />,
  folder: <path d="M2.4 4.6c0-.6.5-1 1-1h2.3l1.3 1.5h5.6c.6 0 1 .4 1 1v5.9c0 .6-.4 1-1 1H3.4c-.5 0-1-.4-1-1z" />,
  'folder-open': lucide(
    <path d="m6 14 1.45-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" />
  ),
  message: <path d="M13.2 8.4c0 2.4-2.3 4.4-5.2 4.4-.7 0-1.4-.1-2-.4L3 13.4l.8-2.3c-.7-.7-1.1-1.7-1.1-2.7C2.7 6 5 4 7.9 4s5.3 2 5.3 4.4Z" />,
  terminal: <><path d="m3.4 5.2 3 2.8-3 2.8" /><path d="M8.4 11.4h4.2" /></>,
  globe: (
    <>
      <circle cx="8" cy="8" r="5.4" />
      <path d="M2.8 8h10.4M8 2.6c1.5 1.5 2.3 3.3 2.3 5.4S9.5 11.9 8 13.4M8 2.6C6.5 4.1 5.7 5.9 5.7 8s.8 3.9 2.3 5.4" />
    </>
  ),
  file: <><path d="M4 2.6h5l3 3v7.8H4z" /><path d="M9 2.6v3h3" /></>,
  search: <><circle cx="7.2" cy="7.2" r="4.2" /><path d="m10.4 10.4 2.4 2.4" /></>,
  settings: <><circle cx="8" cy="8" r="2.2" /><path d="M8 2.2v1.4M8 12.4v1.4M2.2 8h1.4M12.4 8h1.4M3.9 3.9l1 1M11.1 11.1l1 1M12.1 3.9l-1 1M4.9 11.1l-1 1" /></>,
  home: lucide(
    <>
      <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
      <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </>
  ),
  layers: <><path d="M8 2.6 13.6 5.5 8 8.4 2.4 5.5z" /><path d="m2.4 8.4 5.6 2.9 5.6-2.9" /><path d="m2.4 11.2 5.6 2.9 5.6-2.9" /></>,
  sun: <><circle cx="8" cy="8" r="3" /><path d="M8 1.8v1.1M8 13.1v1.1M1.8 8h1.1M13.1 8h1.1M3.6 3.6l.8.8M11.6 11.6l.8.8M12.4 3.6l-.8.8M4.4 11.6l-.8.8" /></>,
  moon: <path d="M12.8 9.6A5.2 5.2 0 0 1 6.4 3.2a5.2 5.2 0 1 0 6.4 6.4Z" />,
  check: <path d="m3.4 8.4 3 3 6.2-6.8" />,
  star: <path d="M8 2.3l1.75 3.55 3.92.57-2.84 2.77.67 3.9L8 11.25l-3.5 1.84.67-3.9-2.84-2.77 3.92-.57z" />,
  x: <path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" />,
  alert: <><path d="M8 2.8 14 13H2z" /><path d="M8 6.4v3.2M8 11.2v.6" /></>,
  shield: <path d="M8 2.2 13.2 4v3.8c0 2.9-2.1 5-5.2 6-3.1-1-5.2-3.1-5.2-6V4z" />,
  'shield-check': (
    <>
      <path d="M8 2.2 13.2 4v3.8c0 2.9-2.1 5-5.2 6-3.1-1-5.2-3.1-5.2-6V4z" />
      <path d="m5.9 8 1.5 1.5L10.3 6.6" />
    </>
  ),
  question: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M6.3 6.2a1.9 1.9 0 1 1 3.2 1.5c-.8.7-1.5.9-1.5 2.1" />
      <path d="M8 11.8v.2" />
    </>
  ),
  'check-circle': (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="m5.2 8.1 1.8 1.8 3.8-4" />
    </>
  ),
  'lock-open': (
    <>
      <rect x="3.1" y="7" width="9.8" height="6.4" rx="1.4" />
      <path d="M5.3 7V5.2a2.7 2.7 0 0 1 5.2-1" />
      <path d="M8 9.4v1.7" />
    </>
  ),
  copy: <><rect x="5.4" y="5.4" width="7.2" height="7.2" rx="1.4" /><path d="M10.6 5.4V4.2c0-.6-.5-1-1-1H4.2c-.6 0-1 .4-1 1v5.4c0 .6.4 1 1 1h1.2" /></>,
  external: <><path d="M9.4 2.8h3.8v3.8" /><path d="m13.2 2.8-5 5" /><path d="M11.8 9.2v3.4c0 .6-.4 1-1 1H3.9c-.6 0-1-.4-1-1V5.7c0-.6.4-1 1-1h3.4" /></>,
  sparkle: <path d="M8 1.9 9.2 6l4.1 1.2-4.1 1.2L8 12.5 6.8 8.4 2.7 7.2 6.8 6z" />,
  // 思考：灯泡轮廓，比四角星更贴合「推理过程」的语义
  thought: (
    <>
      <path d="M5.4 10.1a4.6 4.6 0 1 1 5.2 0v1.3c0 .5-.4.9-.9.9H6.3c-.5 0-.9-.4-.9-.9z" />
      <path d="M6.5 12.9v.5c0 .6.5 1 1 1h1c.6 0 1-.4 1-1v-.5" />
      <path d="M6.9 7.6c0-1.2 1-2.1 2.2-2.1" />
    </>
  ),
  // 拖动排序用的抓取把手
  grip: (
    <>
      <circle cx="6" cy="4.2" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="10" cy="4.2" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="6" cy="8" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="10" cy="8" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="6" cy="11.8" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="10" cy="11.8" r="1.05" fill="currentColor" stroke="none" />
    </>
  ),
  cpu: <><rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.6" /><path d="M6.6 1.8v2.4M9.4 1.8v2.4M6.6 11.8v2.4M9.4 11.8v2.4M1.8 6.6h2.4M1.8 9.4h2.4M11.8 6.6h2.4M11.8 9.4h2.4" /></>,
  panel: <><rect x="2.4" y="2.8" width="11.2" height="10.4" rx="2" /><path d="M6.2 2.8v10.4" /></>,
  'arrow-right': <path d="M3 8h10M9.4 4.4 13 8l-3.6 3.6" />,
  monitor: (
    <>
      <rect x="2.2" y="3" width="11.6" height="7.4" rx="1.4" />
      <path d="M6 13h4M8 10.4V13" />
    </>
  ),
  refresh: <path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.8v2.6h-2.6" />,
  minus: <path d="M3.2 8h9.6" />,
  'check-square': <><rect x="2.6" y="2.6" width="10.8" height="10.8" rx="2.2" /><path d="m5.2 8.1 1.9 1.9 3.8-4" /></>,
  play: <path d="M5.2 3.4v9.2L12.6 8z" />,
  pause: <><path d="M5.4 3.4v9.2M10.6 3.4v9.2" /></>,
  book: <><path d="M3 3.4h4.4c.9 0 1.6.7 1.6 1.6v7.6c0-.9-.7-1.6-1.6-1.6H3z" /><path d="M13 3.4H8.6c-.9 0-1.6.7-1.6 1.6v7.6c0-.9.7-1.6 1.6-1.6H13z" /></>,
  users: <><circle cx="6" cy="5.6" r="2.2" /><path d="M2.6 12.6c0-1.9 1.5-3.2 3.4-3.2s3.4 1.3 3.4 3.2" /><circle cx="11.4" cy="6.4" r="1.7" /><path d="M10.4 9.6c1.6 0 3 1.1 3 2.9" /></>,
  // 插件：叠加的模块块，小尺寸下比拼图更清晰
  box: lucide(
    <>
      <rect width="7" height="7" x="14" y="3" rx="1" />
      <path d="M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3" />
    </>
  ),
  plug: <><path d="M6.2 2.4v3M9.8 2.4v3" /><path d="M4.4 5.4h7.2v2.2a3.6 3.6 0 0 1-7.2 0z" /><path d="M8 11.2v2.4" /></>,
  info: <><circle cx="8" cy="8" r="5.6" /><path d="M8 7.2v4M8 4.9v.6" /></>,
  wrench: (
    <path d="M10.7 2.3a3.6 3.6 0 0 0-4.1 4.6l-3.8 3.8a1.7 1.7 0 0 0 2.4 2.4l3.8-3.8a3.6 3.6 0 0 0 4.6-4.1l-2 2-2-2z" />
  ),
  'git-branch': (
    <>
      <circle cx="4.2" cy="4" r="1.7" />
      <circle cx="4.2" cy="12" r="1.7" />
      <circle cx="11.8" cy="6" r="1.7" />
      <path d="M4.2 5.7v4.6M11.8 7.7v1.4c0 1.5-1.2 2.7-2.7 2.7H5.9" />
    </>
  ),
  // 置顶会话
  pin: (
    <>
      <path d="M6.2 2.8h3.6l-.5 3.1 2.2 2.2v1.1H4.5V8.1l2.2-2.2z" />
      <path d="M8 9.2v4" />
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M8 4.8V8l2.2 1.4" />
    </>
  ),
  database: (
    <>
      <ellipse cx="8" cy="4" rx="4.8" ry="1.9" />
      <path d="M3.2 4v4c0 1 2.1 1.9 4.8 1.9s4.8-.9 4.8-1.9V4" />
      <path d="M3.2 8v4c0 1 2.1 1.9 4.8 1.9s4.8-.9 4.8-1.9V8" />
    </>
  ),
  pencil: (
    <>
      <path d="M10.6 2.9l2.5 2.5-7.6 7.6-3.1.6.6-3.1z" />
      <path d="m9.6 3.9 2.5 2.5" />
    </>
  ),
  'chat-plus': lucide(
    <>
      <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z" />
      <path d="M8 12h8M12 8v8" />
    </>
  ),
  archive: (
    <>
      <rect x="2.6" y="3" width="10.8" height="2.7" rx="0.9" />
      <path d="M3.6 5.7v6.2c0 .6.4 1 1 1h6.8c.6 0 1-.4 1-1V5.7" />
      <path d="M6.6 8.4h2.8" />
    </>
  ),
  quote: (
    <>
      <path d="M6.1 5.4c-1.8 0-3.2 1.4-3.2 3.2 0 1.7 1.3 3.1 3 3.1.6 0 1.2-.2 1.6-.5-.3 1.3-1.3 2.3-2.7 2.6" />
      <path d="M13.2 5.4c-1.8 0-3.2 1.4-3.2 3.2 0 1.7 1.3 3.1 3 3.1.6 0 1.2-.2 1.6-.5-.3 1.3-1.3 2.3-2.7 2.6" />
    </>
  ),
  key: (
    <>
      <circle cx="5.2" cy="8" r="2.4" />
      <path d="M7.6 8h5.6M11.2 8v2.4M9.4 8v1.6" />
    </>
  ),
  logout: (
    <>
      <path d="M6.4 2.8H3.4v10.4h3" />
      <path d="M9.4 5.4L12 8l-2.6 2.6" />
      <path d="M12 8H6.6" />
    </>
  ),
  more: (
    <>
      <circle cx="4" cy="8" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="12" cy="8" r="1.15" fill="currentColor" stroke="none" />
    </>
  ),
  trash: (
    <>
      <path d="M3.2 4.6h9.6M6.2 2.6h3.6" />
      <path d="M5 4.6l.5 8.4h5l.5-8.4" />
      <path d="M6.8 7v3.6M9.2 7v3.6" />
    </>
  ),
  sliders: (
    <>
      <path d="M2.8 4.5h10.4M2.8 8h10.4M2.8 11.5h10.4" />
      <circle cx="6" cy="4.5" r="1.3" />
      <circle cx="10" cy="8" r="1.3" />
      <circle cx="5" cy="11.5" r="1.3" />
    </>
  ),
  // 运行参数：两组横线加旋钮，比三组滑块在 13px 下更清楚
  controls: (
    <>
      <path d="M2.8 5h10.4M2.8 11h10.4" />
      <circle cx="10.2" cy="5" r="1.35" />
      <circle cx="5.8" cy="11" r="1.35" />
    </>
  ),
  // 模式：罗盘，表示可切换的工作方式预设
  mode: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M11.1 4.9 9.4 9.4 4.9 11.1 6.6 6.6z" fill="currentColor" stroke="none" />
    </>
  ),
  // 计划：带勾选和条目行的清单
  plan: (
    <>
      <rect x="3.4" y="2.8" width="9.2" height="10.4" rx="1.4" />
      <path d="M6.2 2.8V2h3.6v.8" />
      <path d="m5.4 7.3 1.1 1.1 2-2.2" />
      <path d="M5.4 10.9h5.2" />
    </>
  ),
  // 合并会话列表
  list: (
    <>
      <path d="M5.6 4.4h8M5.6 8h8M5.6 11.6h8" />
      <circle cx="2.9" cy="4.4" r="1" fill="currentColor" stroke="none" />
      <circle cx="2.9" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="2.9" cy="11.6" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  // 设置里的快捷键页
  command: lucide(
    <>
      <path d="M9 6V5a2 2 0 1 1 2 2H8a2 2 0 1 0 2 2v8a2 2 0 1 0 2-2H8" />
      <path d="M15 6V5a2 2 0 1 1 2 2h-3a2 2 0 1 0 2 2v8a2 2 0 1 0 2-2h-7" />
    </>
  ),
  // 侧栏收起 / 展开：与 macOS 侧栏按钮同形
  sidebar: lucide(
    <>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M9 3v18" />
    </>
  ),
  gear: lucide(
    <>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </>
  )
}

interface IconProps {
  name: keyof typeof paths | string
  size?: number
  className?: string
  style?: CSSProperties
}

export function Icon({ name, size = 16, className, style }: IconProps): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      className={className}
      style={style}
      aria-hidden="true"
      {...strokeProps}
    >
      {paths[name] ?? paths.file}
    </svg>
  )
}
