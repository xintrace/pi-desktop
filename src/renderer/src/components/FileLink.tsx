import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useAppStore } from '../store/app-store'
import { Icon } from './Icon'
import type { FileLinkTarget } from '../lib/file-link'

/**
 * 会话里的一枚文件链接。
 *
 * 左键：交给系统默认应用（macOS 上是「打开方式」里登记的那个，Finder 双击同一个）。
 * 右键：再给 Finder、右侧文件面板和复制路径三条出口 —— 只是看一眼的文件没必要
 * 为它启动一个应用，而只会在 Finder 里找文件的场景也不该被迫打开编辑器。
 */
export function FileLink({
  target,
  children,
  title
}: {
  target: FileLinkTarget
  children?: ReactNode
  title?: string
}): ReactElement {
  const openFilePanel = useAppStore((state) => state.openFilePanel)
  const showToast = useAppStore((state) => state.showToast)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!menu) return
    const close = (event: Event): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      setMenu(null)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(null)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
    }
  }, [menu])

  // 菜单是浮层：挂到 body 上，避免被段落的行内排版裁掉，也不让 <div> 落在 <p> 里
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return
    const rect = menuRef.current.getBoundingClientRect()
    const overflowX = menu.x + rect.width - window.innerWidth + 8
    const overflowY = menu.y + rect.height - window.innerHeight + 8
    if (overflowX > 0 || overflowY > 0) {
      setMenu((current) =>
        current
          ? {
              x: overflowX > 0 ? Math.max(8, current.x - overflowX) : current.x,
              y: overflowY > 0 ? Math.max(8, current.y - overflowY) : current.y
            }
          : current
      )
    }
  }, [menu])

  const fail = (error: string | null): void => {
    if (error) showToast(error, 'error')
  }

  const open = (): void => {
    void window.pi.openPath(target.path).then(fail)
  }

  const label = children ?? (target.line ? `${target.path}:${target.line}` : target.path)

  return (
    <>
      <button
        className="file-link"
        type="button"
        title={title ?? target.path}
        onClick={open}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setMenu({ x: event.clientX, y: event.clientY })
        }}
      >
        <Icon name="file" size={11} />
        <span className="file-link-label">{label}</span>
      </button>
      {menu
        ? createPortal(
            <div
              ref={menuRef}
              className="session-menu file-link-menu"
              style={{ left: menu.x, top: menu.y }}
            >
              <button type="button" onClick={open}>
                <Icon name="external" size={12} />
                在默认应用打开
              </button>
              <button
                type="button"
                onClick={() => {
                  void window.pi.showInFolder(target.path).then(fail)
                  setMenu(null)
                }}
              >
                <Icon name="folder" size={12} />
                在 Finder 中显示
              </button>
              <button
                type="button"
                onClick={() => {
                  openFilePanel(target.path)
                  setMenu(null)
                }}
              >
                <Icon name="panel" size={12} />
                在文件面板打开
              </button>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(target.path)
                    .then(() => showToast('已复制路径', 'info'))
                    .catch(() => undefined)
                  setMenu(null)
                }}
              >
                <Icon name="copy" size={12} />
                复制路径
              </button>
            </div>,
            document.body
          )
        : null}
    </>
  )
}
