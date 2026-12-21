import { useEffect, type ReactElement } from 'react'
import { useAppStore } from '../store/app-store'
import { Icon } from './Icon'

/** 归档后的轻提示：确认结果，并留一个撤销入口 */
export function ArchiveUndoNotice(): ReactElement | null {
  const undo = useAppStore((state) => state.archiveUndo)
  const undoArchive = useAppStore((state) => state.undoArchive)
  const dismiss = useAppStore((state) => state.dismissArchiveUndo)

  useEffect(() => {
    if (!undo) return
    const timer = window.setTimeout(dismiss, 6000)
    return () => window.clearTimeout(timer)
  }, [undo, dismiss])

  if (!undo) return null

  return (
    <div className="archive-notice" role="status">
      <Icon name="archive" size={13} />
      <span className="archive-notice-text" title={undo.title}>
        {`已归档「${undo.title}」`}
      </span>
      <button className="archive-notice-undo" type="button" onClick={undoArchive}>
        撤销
      </button>
      <button className="archive-notice-close" type="button" title="关闭" onClick={dismiss}>
        <Icon name="x" size={14} />
      </button>
    </div>
  )
}
