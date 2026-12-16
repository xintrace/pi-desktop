import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { CodeFold, FilePreview } from '../../../shared/protocol'
import { computeFolds, isFoldable } from '../lib/folds'
import { highlightCode, languageOf } from '../lib/highlight'
import { absolutePreviewPath, isHtmlPreviewPath } from '../lib/web-preview'
import { directoryOf } from '../lib/file-link'
import { Icon } from './Icon'
import { Markdown } from './Markdown'

interface FileViewerProps {
  preview: FilePreview
  /** 用于判断语言与 Markdown 的文件路径 */
  path: string
  /** 当前工作区根目录，用于解析 Markdown 里的相对图片 */
  workspaceRoot?: string | null
  onSelectText?: (event: React.MouseEvent<HTMLElement>) => void
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.round(size / 102.4) / 10} KB`
  return `${Math.round(size / 104857.6) / 10} MB`
}

const KIND_ICON: Record<CodeFold['kind'], string> = {
  function: 'terminal',
  class: 'box',
  block: 'panel',
  import: 'arrow-right',
  comment: 'message'
}

/** 代码视图：高亮 + 可折叠块（按语言解析方法/类） */
function CodeView({
  code,
  path,
  onSelectText
}: {
  code: string
  path: string
  onSelectText?: (event: React.MouseEvent<HTMLElement>) => void
}): ReactElement {
  const language = languageOf(path)
  const lines = useMemo(() => code.split('\n'), [code])
  const html = useMemo(() => highlightCode(code, path), [code, path])
  // 高亮结果是逐行拼接的，按行切回来才能和折叠区间对应
  const htmlLines = useMemo(() => html.split('\n'), [html])
  const folds = useMemo(
    () => (isFoldable(language) ? computeFolds(code, language) : []),
    [code, language]
  )
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set())

  // 切换文件时清空折叠状态
  useEffect(() => setCollapsed(new Set()), [path])

  /** 被折叠区间覆盖的行（区间内但非起始行）不渲染 */
  const hidden = useMemo(() => {
    const set = new Set<number>()
    for (const fold of folds) {
      if (!collapsed.has(fold.start)) continue
      for (let line = fold.start + 1; line <= fold.end; line++) set.add(line)
    }
    return set
  }, [folds, collapsed])

  const foldAt = useMemo(() => {
    const map = new Map<number, CodeFold>()
    for (const fold of folds) map.set(fold.start, fold)
    return map
  }, [folds])

  const toggle = (start: number): void => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(start)) next.delete(start)
      else next.add(start)
      return next
    })
  }

  return (
    <div className="code-view" data-no-i18n>
      <div className="code-view-rail">
        {lines.map((_, index) => {
          const line = index + 1
          const fold = foldAt.get(line)
          const isCollapsed = fold ? collapsed.has(line) : false
          if (hidden.has(line)) return null
          return (
            <div className="code-gutter" key={line}>
              {fold ? (
                <button
                  className={`code-fold ${isCollapsed ? 'is-collapsed' : ''}`}
                  type="button"
                  title={isCollapsed ? `展开 ${fold.label}` : `折叠 ${fold.label}`}
                  onClick={() => toggle(line)}
                >
                  <Icon name={isCollapsed ? 'chevron-right' : 'chevron-down'} size={10} />
                </button>
              ) : (
                <span className="code-fold-spacer" />
              )}
              <span className="code-ln">{line}</span>
            </div>
          )
        })}
      </div>
      <pre className="code-body" onMouseUp={onSelectText}>
        {lines.map((_, index) => {
          const line = index + 1
          if (hidden.has(line)) return null
          const fold = foldAt.get(line)
          const isCollapsed = fold ? collapsed.has(line) : false
          return (
            <div className={`code-line ${fold ? 'is-fold-start' : ''}`} key={line}>
              <span
                className="code-text hljs"
                // 高亮结果是 highlight.js 生成的受控 HTML，不含用户输入标签
                dangerouslySetInnerHTML={{ __html: htmlLines[index] ?? ' ' }}
              />
              {fold && isCollapsed ? (
                <button className="code-fold-hint" type="button" onClick={() => toggle(line)}>
                  <Icon name={KIND_ICON[fold.kind]} size={10} />
                  {fold.end - fold.start + 1} 行已折叠
                </button>
              ) : null}
            </div>
          )
        })}
      </pre>
    </div>
  )
}

export function FileViewer({
  preview,
  path,
  workspaceRoot,
  onSelectText
}: FileViewerProps): ReactElement {
  const isMarkdown = /\.(md|mdx|markdown)$/i.test(path)
  const isHtml = isHtmlPreviewPath(path)
  const canPreview = isMarkdown || isHtml
  const [mode, setMode] = useState<'preview' | 'source'>(canPreview ? 'preview' : 'source')
  const isWeb = window.pi.runtime === 'web'
  const [htmlUrl, setHtmlUrl] = useState<string | null>(null)
  const [htmlError, setHtmlError] = useState<string | null>(null)

  useEffect(() => {
    setMode(canPreview ? 'preview' : 'source')
  }, [canPreview, path])

  // Web 端 HTML 预览走服务端独立路径：脚本可执行，相对资源按文件目录解析
  useEffect(() => {
    if (!isWeb || !isHtml) {
      setHtmlUrl(null)
      setHtmlError(null)
      return
    }
    let cancelled = false
    setHtmlUrl(null)
    setHtmlError(null)
    void fetch('/api/html-preview', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: absolutePreviewPath(preview.path, workspaceRoot) })
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(await response.text())
        return (await response.json()) as { url?: string }
      })
      .then((data) => {
        if (cancelled) return
        if (data.url) setHtmlUrl(data.url)
        else setHtmlError('无法生成预览链接')
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setHtmlError(String(error instanceof Error ? error.message : error))
      })
    return () => {
      cancelled = true
    }
  }, [isWeb, isHtml, preview.path, workspaceRoot])

  const content = preview.content ?? ''
  const language = languageOf(path)

  return (
    <>
      <div className="file-panel-meta">
        <span className="file-panel-name">{path.split('/').pop()}</span>
        <span className="file-panel-path mono">{preview.path}</span>
        <span className="file-lang">{language}</span>
        {canPreview ? (
          <span
            className="file-mode-switch"
            role="group"
            aria-label={isHtml ? 'HTML 显示模式' : 'Markdown 显示模式'}
          >
            <button
              className={mode === 'preview' ? 'is-active' : ''}
              type="button"
              onClick={() => setMode('preview')}
            >
              预览
            </button>
            <button
              className={mode === 'source' ? 'is-active' : ''}
              type="button"
              onClick={() => setMode('source')}
            >
              源码
            </button>
          </span>
        ) : null}
        <span className="file-panel-size">{formatSize(preview.size)}</span>
      </div>
      {preview.binary ? (
        <div className="file-panel-empty">二进制文件，无法预览</div>
      ) : mode === 'preview' && isMarkdown ? (
        <div className="file-markdown" data-no-i18n>
          <Markdown
            text={content}
            baseDirectory={directoryOf(absolutePreviewPath(preview.path, workspaceRoot))}
            imageBasePath={
              window.pi.runtime === 'web'
                ? absolutePreviewPath(preview.path, workspaceRoot)
                : undefined
            }
          />
        </div>
      ) : mode === 'preview' && isHtml ? (
        isWeb ? (
          htmlUrl ? (
            <iframe
              className="file-html"
              title={preview.path}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              src={htmlUrl}
            />
          ) : (
            <div className="file-panel-empty">{htmlError ?? '正在加载预览…'}</div>
          )
        ) : (
          <iframe
            className="file-html"
            title={preview.path}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={content}
          />
        )
      ) : (
        <CodeView code={content} path={path} onSelectText={onSelectText} />
      )}
      {preview.truncated ? <div className="file-panel-note">已截断，仅显示前 256 KB</div> : null}
    </>
  )
}
