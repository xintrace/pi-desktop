import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { useAppStore } from '../store/app-store'
import { Icon } from './Icon'

/**
 * 底部居中的轻提示。
 *
 * 只用于「点了一下但没结果」这类即时反馈：打开文件失败、路径已复制。
 * 不写进对话流，否则历史里会攒下一堆一次性条目。
 *
 * 位置要躲开输入框：输入框高度随内容变化，固定 bottom 会把提示压在它身上，
 * 所以按输入框实际高度算一次偏移，窗口尺寸变化时重算。
 */
export function Toast(): ReactElement | null {
  const toast = useAppStore((state) => state.toast)
  const dismiss = useAppStore((state) => state.dismissToast)
  const [bottom, setBottom] = useState(24)
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(dismiss, toast.level === 'error' ? 6000 : 2400)
    return () => window.clearTimeout(timer)
  }, [toast, dismiss])

  useLayoutEffect(() => {
    if (!toast) return
    const measure = (): void => {
      const dock = document.querySelector('.composer-dock')
      const height = dock instanceof HTMLElement ? dock.getBoundingClientRect().height : 0
      setBottom(Math.round(Math.max(24, height + 12)))
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [toast])

  if (!toast) return null

  return (
    <div className={`toast is-${toast.level}`} role="status" ref={ref} style={{ bottom }}>
      <Icon name={toast.level === 'error' ? 'alert' : 'check'} size={12} />
      {/* 路径常常长到被省略号截断，悬停时给完整文案 */}
      <span className="toast-text" title={toast.text}>
        {toast.text}
      </span>
      <button className="toast-close" type="button" title="关闭" onClick={dismiss}>
        <Icon name="x" size={11} />
      </button>
    </div>
  )
}
