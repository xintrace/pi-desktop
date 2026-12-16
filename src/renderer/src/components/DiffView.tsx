import { useMemo, type ReactElement } from 'react'
import type { ToolDiff } from '../../../shared/protocol'
import { useAppStore } from '../store/app-store'
import { Icon } from './Icon'

interface DiffRow {
  type: 'add' | 'del' | 'ctx' | 'hunk' | 'meta'
  text: string
  oldNo?: number
  newNo?: number
}

const MAX_ROWS = 600

function parsePatch(patch: string): { rows: DiffRow[]; hidden: number } {
  const rows: DiffRow[] = []
  let oldNo = 0
  let newNo = 0
  let hidden = 0

  for (const line of patch.split('\n')) {
    if (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('===')) continue
    if (line.startsWith('--- ') || line.startsWith('+++ ')) continue

    if (line.startsWith('@@')) {
      const match = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
      if (match) {
        oldNo = Number(match[1])
        newNo = Number(match[2])
      }
      if (rows.length < MAX_ROWS) rows.push({ type: 'hunk', text: line })
      else hidden += 1
      continue
    }

    if (line.startsWith('\\')) {
      if (rows.length < MAX_ROWS) rows.push({ type: 'meta', text: line.trim() })
      continue
    }

    if (rows.length >= MAX_ROWS) {
      hidden += 1
      continue
    }

    if (line.startsWith('+')) rows.push({ type: 'add', text: line.slice(1), newNo: newNo++ })
    else if (line.startsWith('-')) rows.push({ type: 'del', text: line.slice(1), oldNo: oldNo++ })
    else rows.push({ type: 'ctx', text: line.slice(1), oldNo: oldNo++, newNo: newNo++ })
  }

  return { rows, hidden }
}

function relativePath(path: string | null, cwd: string | null): string {
  if (!path) return '变更'
  if (cwd && path.startsWith(cwd)) {
    const rel = path.slice(cwd.length).replace(/^[/\\]/, '')
    return rel || path
  }
  const parts = path.split(/[/\\]/)
  return parts.slice(-2).join('/')
}

export function DiffView({ diff, cwd }: { diff: ToolDiff; cwd: string | null }): ReactElement {
  const { rows, hidden } = useMemo(() => parsePatch(diff.patch), [diff.patch])
  const showToast = useAppStore((state) => state.showToast)

  return (
    <div className="diff">
      <div className="diff-head">
        <Icon name="file" size={13} />
        <button
          className="diff-path"
          type="button"
          title={`在默认应用打开 ${diff.path ?? ''}`}
          onClick={() => {
            if (!diff.path) return
            void window.pi.openPath(diff.path).then((error) => {
              if (error) showToast(error, 'error')
            })
          }}
        >
          {relativePath(diff.path, cwd)}
        </button>
        <span className="diff-stats">
          <span className="diff-add">+{diff.additions}</span>
          <span className="diff-del">−{diff.deletions}</span>
        </span>
        {diff.truncated ? <span className="diff-note">已截断</span> : null}
        {diff.ignored ? <span className="diff-note">已忽略</span> : null}
      </div>
      <div className="diff-body">
        {rows.map((row, index) => {
          if (row.type === 'hunk') {
            return (
              <div className="diff-hunk" key={index}>
                {row.text}
              </div>
            )
          }
          if (row.type === 'meta') {
            return (
              <div className="diff-meta" key={index}>
                {row.text}
              </div>
            )
          }
          return (
            <div className={`diff-row is-${row.type}`} key={index}>
              <span className="diff-gutter">{row.oldNo ?? ''}</span>
              <span className="diff-gutter">{row.newNo ?? ''}</span>
              <span className="diff-sign">{row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' '}</span>
              <span className="diff-code">{row.text || ' '}</span>
            </div>
          )
        })}
        {hidden > 0 ? <div className="diff-note-row">{`还有 ${hidden} 行未显示`}</div> : null}
      </div>
    </div>
  )
}
