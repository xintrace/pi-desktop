import { createContext, memo, useContext, useState, type ReactElement, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useAppStore } from '../store/app-store'
import { isFileLink, resolveFileTarget, remarkFileLinks, type FileLinkTarget } from '../lib/file-link'
import { FileLink } from './FileLink'
import { Icon } from './Icon'

/**
 * 是否已经在一个 Markdown 链接里面。
 * 链接文字里常写路径（`[docs/a.md](https://…)`），若整段都变成可点按钮就会出现
 * `<a><button>` 这种嵌套交互元素：浏览器会拆掉外层标签，键盘也聚焦不到正确目标。
 */
const InsideLink = createContext(false)

function resolveImageSource(src: string | undefined, imageBasePath: string | undefined): string | undefined {
  if (!src || !imageBasePath) return src
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(src)) return src
  try {
    const base = imageBasePath.replace(/\\/g, '/')
    const directory = base.slice(0, base.lastIndexOf('/') + 1)
    const resolved = new URL(src, `file://${directory.startsWith('/') ? '' : '/'}${directory}`)
    if (resolved.protocol !== 'file:') return src
    let path = decodeURIComponent(resolved.pathname)
    // Windows file URL 会带一个前导 slash，本地路径本身不需要
    if (/^\/[a-z]:\//i.test(path)) path = path.slice(1)
    return `/api/workspace-raw?path=${encodeURIComponent(path)}`
  } catch {
    return src
  }
}

/**
 * 允许 `file://` 通过。
 *
 * react-markdown 默认只放行 http(s)/mailto，`[打开](file:///Users/…)` 会被清成空
 * href，链接直接失效。其余协议（javascript:、data: 等）仍然拦掉。
 */
function safeUrl(url: string): string {
  if (/^file:\/\//i.test(url)) return url
  return defaultUrlTransform(url)
}

function CodeBlock({ children }: { children?: ReactNode }): ReactElement {
  const [copied, setCopied] = useState(false)
  const child = Array.isArray(children) ? children[0] : children
  const props = (child as ReactElement<{ className?: string; children?: ReactNode }> | undefined)?.props
  const className = props?.className ?? ''
  const language = /language-([\w-]+)/.exec(className)?.[1] ?? 'text'
  const code = String(props?.children ?? '').replace(/\n$/, '')

  const copy = async (): Promise<void> => {
    await navigator.clipboard.writeText(code)
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }

  return (
    <div className="code-block">
      <div className="code-block-bar">
        <span className="code-lang">{language}</span>
        <button className="code-copy" onClick={copy} type="button">
          <Icon name={copied ? 'check' : 'copy'} size={13} />
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  )
}

/** 行内代码：像文件路径的变成可点入口，其余保持原样 */
function InlineCode({
  children,
  workspace,
  baseDirectory
}: {
  children?: ReactNode
  workspace: string | null
  baseDirectory?: string | null
}): ReactElement {
  const nested = useContext(InsideLink)
  const text = String(children ?? '')
  const target = isFileLink(text) ? resolveFileTarget(text, { workspace, directory: baseDirectory }) : null
  if (!target || nested) return <code className="inline-code">{children}</code>
  return (
    <FileLink target={target} title={`在默认应用打开 ${target.path}`}>
      <span className="file-link-code">{text}</span>
    </FileLink>
  )
}

/** 文件链接用同一个入口渲染：链接文字保留时只换外壳，文字就是路径时用 FileLink 自己的排版 */
function FileAnchor({ target, children }: { target: FileLinkTarget; children: ReactNode }): ReactElement {
  const label = typeof children === 'string' ? children.trim() : ''
  if (label && label !== target.path) {
    return (
      <FileLink target={target} title={`在默认应用打开 ${target.path}`}>
        {children}
      </FileLink>
    )
  }
  return <FileLink target={target} />
}

export const Markdown = memo(function Markdown({
  text,
  imageBasePath,
  baseDirectory
}: {
  text: string
  /** Web 文件预览：把相对图片解析到工作区文件接口 */
  imageBasePath?: string
  /**
   * 相对路径的基准目录。
   * 文件面板里预览 Markdown 时是「这个文件所在的目录」，对话里留空走工作区根目录。
   */
  baseDirectory?: string | null
}): ReactElement {
  // 订阅工作区：切项目后相对路径要跟着换根，不能停在旧项目上
  const workspace = useAppStore((state) => state.active)

  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkFileLinks]}
        urlTransform={safeUrl}
        components={{
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          code: ({ className, children }) =>
            className ? (
              <code className={className}>{children}</code>
            ) : (
              <InlineCode workspace={workspace} baseDirectory={baseDirectory}>
                {children}
              </InlineCode>
            ),
          a: ({ href, children }) => {
            const raw = href ?? ''
            const target = isFileLink(raw)
              ? resolveFileTarget(raw, { workspace, directory: baseDirectory })
              : null
            if (target) return <FileAnchor target={target}>{children}</FileAnchor>
            return (
              <a
                href={href}
                onClick={(event) => {
                  event.preventDefault()
                  if (!href) return
                  if (/^https?:\/\//i.test(href)) useAppStore.getState().openBrowser(href)
                  else void window.pi.openExternal(href)
                }}
              >
                <InsideLink.Provider value={true}>{children}</InsideLink.Provider>
              </a>
            )
          },
          img: ({ node: _node, src, ...props }) => (
            <img
              {...props}
              src={resolveImageSource(src, imageBasePath)}
              loading={imageBasePath ? 'lazy' : undefined}
            />
          )
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
})
