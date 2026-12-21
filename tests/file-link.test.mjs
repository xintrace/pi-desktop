import assert from 'node:assert/strict'
import test from 'node:test'
import {
  directoryOf,
  fileUrlToPath,
  isFileLink,
  looksLikeFilePath,
  normalizePath,
  pathToFileUrl,
  remarkFileLinks,
  resolveFileTarget,
  resolveImageTarget,
  splitFileLinks,
  splitLineSuffix
} from '../src/renderer/src/lib/file-link.ts'

const WORKSPACE = '/Users/tester/project'

test('file:// urls survive percent encoding and spaces', () => {
  assert.equal(
    fileUrlToPath('file:///Users/tester/my%20docs/a.md'),
    '/Users/tester/my docs/a.md'
  )
  assert.equal(fileUrlToPath('file:///Users/tester/docs/%E9%A1%B5%E9%9D%A2.html'), '/Users/tester/docs/页面.html')
  // Windows 盘符解出来带前导斜杠，本地路径不需要
  assert.equal(fileUrlToPath('file:///C:/dev/a.ts'), 'C:/dev/a.ts')
  // 网络共享不在本机打开范围内
  assert.equal(fileUrlToPath('file://server/share/a.md'), null)
  assert.equal(fileUrlToPath('https://example.com/a.md'), null)
})

test('line suffixes are split off the path', () => {
  assert.deepEqual(splitLineSuffix('/a/b.ts:24'), { path: '/a/b.ts', line: 24 })
  assert.deepEqual(splitLineSuffix('/a/b.ts:24:3'), { path: '/a/b.ts', line: 24 })
  assert.deepEqual(splitLineSuffix('/a/b.ts#L24'), { path: '/a/b.ts', line: 24 })
  assert.deepEqual(splitLineSuffix('/a/b.ts#L24-L30'), { path: '/a/b.ts', line: 24 })
  // 没有行号就原样返回
  assert.deepEqual(splitLineSuffix('/a/b.ts'), { path: '/a/b.ts' })
  // 只剩行号说明整段不是路径
  assert.deepEqual(splitLineSuffix(':24'), { path: ':24' })
})

test('inline code is only treated as a file when it really looks like one', () => {
  assert.equal(looksLikeFilePath('docs/页面访问情况-明细列表-交互原型.html'), true)
  assert.equal(looksLikeFilePath('/Users/tester/a.ts'), true)
  assert.equal(looksLikeFilePath('~/notes/a.md'), true)
  assert.equal(looksLikeFilePath('src/main/index.ts:24'), true)
  assert.equal(looksLikeFilePath('file:///Users/tester/a.md'), true)
  // 命令、分支名、目录、裸单词都不算文件
  assert.equal(looksLikeFilePath('npm run build'), false)
  assert.equal(looksLikeFilePath('feat/file-links'), false)
  assert.equal(looksLikeFilePath('src/main'), false)
  assert.equal(looksLikeFilePath('README'), false)
  assert.equal(looksLikeFilePath('https://pi.dev/docs.md'), false)
})

test('file links resolve absolute, home and workspace-relative paths', () => {
  assert.deepEqual(resolveFileTarget('/Users/tester/a.ts', { workspace: WORKSPACE }), {
    path: '/Users/tester/a.ts'
  })
  // ~/ 留给主进程展开，渲染层不猜家目录
  assert.deepEqual(resolveFileTarget('~/a.ts', { workspace: WORKSPACE }), { path: '~/a.ts' })
  assert.deepEqual(resolveFileTarget('docs/a.md', { workspace: WORKSPACE }), {
    path: '/Users/tester/project/docs/a.md'
  })
  assert.deepEqual(resolveFileTarget('./docs/a.md', { workspace: WORKSPACE }), {
    path: '/Users/tester/project/docs/a.md'
  })
  // 行号跟着目标走
  assert.deepEqual(resolveFileTarget('src/main/index.ts:24', { workspace: WORKSPACE }), {
    path: '/Users/tester/project/src/main/index.ts',
    line: 24
  })
  // 文件面板里预览 Markdown 时以文件所在目录为基准
  assert.deepEqual(
    resolveFileTarget('./img/logo.png', { workspace: WORKSPACE, directory: '/Users/tester/project/docs/' }),
    { path: '/Users/tester/project/docs/img/logo.png' }
  )
  // 没有工作区时相对路径解不出来，交给原链接处理
  assert.equal(resolveFileTarget('docs/a.md', { workspace: null }), null)
  // 普通网页链接不是文件
  assert.equal(resolveFileTarget('https://pi.dev', { workspace: WORKSPACE }), null)
})

test('markdown images resolve from the workspace or containing document', () => {
  assert.deepEqual(resolveFileTarget('outputs/diagrams/01-workflow-scan.png', { workspace: WORKSPACE }), {
    path: '/Users/tester/project/outputs/diagrams/01-workflow-scan.png'
  })
  assert.deepEqual(
    resolveFileTarget('../assets/预览.png', {
      workspace: WORKSPACE,
      directory: '/Users/tester/project/docs/'
    }),
    { path: '/Users/tester/project/assets/预览.png' }
  )
  assert.deepEqual(
    resolveImageTarget('outputs/diagrams/workflow%20scan.png', { workspace: WORKSPACE }),
    { path: '/Users/tester/project/outputs/diagrams/workflow scan.png' }
  )
  assert.equal(
    pathToFileUrl('/Users/tester/project/outputs/diagrams/01-workflow-scan.png'),
    'file:///Users/tester/project/outputs/diagrams/01-workflow-scan.png'
  )
})

test('normalizePath folds . and .. without escaping the anchor', () => {
  assert.equal(normalizePath('/a/b/../c.ts'), '/a/c.ts')
  assert.equal(normalizePath('/a/./b//c.ts'), '/a/b/c.ts')
  assert.equal(normalizePath('~/a/../b.ts'), '~/b.ts')
  assert.equal(normalizePath('a/../b.ts'), 'b.ts')
  // 相对路径的 .. 不能凭空吃掉上一级
  assert.equal(normalizePath('a/../../b.ts'), '../b.ts')
})

test('isFileLink keeps ordinary links out', () => {
  assert.equal(isFileLink('file:///Users/tester/a.md'), true)
  assert.equal(isFileLink('docs/a.md'), true)
  assert.equal(isFileLink('https://pi.dev'), false)
  assert.equal(isFileLink('mailto:a@b.com'), false)
  assert.equal(isFileLink('feat/file-links'), false)
})

test('bare paths inside prose are split out and splice back exactly', () => {
  const text = '原型在 /Users/tester/docs/页面.html 里，改完记得看。'
  const segments = splitFileLinks(text)
  assert.deepEqual(segments, [
    { text: '原型在 ' },
    { path: '/Users/tester/docs/页面.html' },
    { text: ' 里，改完记得看。' }
  ])
  // 拼回去必须与原文完全一致，否则渲染会丢字
  assert.equal(segments.map((segment) => ('text' in segment ? segment.text : segment.path)).join(''), text)

  // 句末标点不吞进路径
  const withPeriod = splitFileLinks('见 /Users/tester/a.ts。')
  assert.deepEqual(withPeriod, [{ text: '见 ' }, { path: '/Users/tester/a.ts' }, { text: '。' }])

  // 没有路径时不产生任何分段
  assert.deepEqual(splitFileLinks('普通一句话'), [{ text: '普通一句话' }])
  assert.deepEqual(splitFileLinks(''), [{ text: '' }])
})

test('the remark plugin rewrites text nodes but leaves code alone', () => {
  const tree = {
    type: 'root',
    children: [
      { type: 'paragraph', children: [{ type: 'text', value: '看 /Users/tester/a.ts 这里' }] },
      { type: 'code', value: '/Users/tester/b.ts' },
      { type: 'paragraph', children: [{ type: 'inlineCode', value: '/Users/tester/c.ts' }] }
    ]
  }
  remarkFileLinks()(tree)

  const paragraph = tree.children[0]
  assert.equal(paragraph.children.length, 3)
  assert.deepEqual(paragraph.children[1], {
    type: 'link',
    url: 'file:///Users/tester/a.ts',
    children: [{ type: 'text', value: '/Users/tester/a.ts' }]
  })
  // 代码块与行内代码不动：那里通常是命令，不是文件入口
  assert.equal(tree.children[1].value, '/Users/tester/b.ts')
  assert.equal(tree.children[2].children[0].value, '/Users/tester/c.ts')
})

test('pathToFileUrl encodes each segment', () => {
  assert.equal(pathToFileUrl('/Users/tester/a b.md'), 'file:///Users/tester/a%20b.md')
  // `#` 必须编码，否则会被当成片段
  assert.equal(pathToFileUrl('/Users/tester/a#b.md'), 'file:///Users/tester/a%23b.md')
})

test('directoryOf returns the containing directory', () => {
  assert.equal(directoryOf('/Users/tester/docs/a.md'), '/Users/tester/docs/')
  assert.equal(directoryOf('a.md'), null)
})

test('expandPath turns ~ into the home directory', async () => {
  const { expandPath } = await import('../src/main/path-expand.ts')
  assert.equal(expandPath('~/docs/a.md', '/Users/tester'), '/Users/tester/docs/a.md')
  assert.equal(expandPath('~', '/Users/tester'), '/Users/tester')
  // 绝对路径与普通相对路径原样返回，不带 ~ 时主进程不做任何猜测
  assert.equal(expandPath('/Users/tester/a.md', '/Users/tester'), '/Users/tester/a.md')
  assert.equal(expandPath('docs/a.md', '/Users/tester'), 'docs/a.md')
  // 空白路径保持空白，调用方据此报「路径为空」
  assert.equal(expandPath('   ', '/Users/tester'), '')
})
