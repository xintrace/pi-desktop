import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildTreeRows,
  countForks,
  MAX_INDENT,
  passesFilter,
  splitHighlight,
  treePrefix
} from '../src/renderer/src/lib/session-tree.ts'

let seq = 0
function node(id, kind, parentId, children = [], extra = {}) {
  return {
    id,
    parentId,
    kind,
    text: extra.text ?? '',
    at: extra.at ?? ++seq,
    active: extra.active ?? false,
    current: extra.current ?? false,
    children,
    ...extra
  }
}

/** 一条主链 + 一个分叉：u1 → a1 → (u2 → a2 | u3 → a3) */
function branchedTree() {
  const a2 = node('a2', 'assistant', 'u2', [], { text: '第二个回答', active: true, current: true })
  const a3 = node('a3', 'assistant', 'u3', [], { text: '另一个分支的回答' })
  const u2 = node('u2', 'user', 'a1', [a2], { text: '继续做 B', active: true })
  const u3 = node('u3', 'user', 'a1', [a3], { text: '换个思路做 C' })
  const a1 = node('a1', 'assistant', 'u1', [u2, u3], { text: '第一个回答', active: true })
  const u1 = node('u1', 'user', null, [a1], { text: '开始做 A', active: true })
  return [u1]
}

test('conversation mode hides tool results and bookkeeping entries', () => {
  const tool = node('t1', 'tool', null, [], { toolName: 'bash' })
  const usage = node('use1', 'usage', null)
  const model = node('m1', 'model_change', null, [], { text: 'anthropic/claude' })
  const user = node('u1', 'user', null, [], { text: '你好' })

  assert.equal(passesFilter(tool, 'conversation'), false)
  assert.equal(passesFilter(usage, 'conversation'), false)
  assert.equal(passesFilter(model, 'conversation'), false)
  assert.equal(passesFilter(user, 'conversation'), true)
  // 「全部记录」才是完整视图
  assert.equal(passesFilter(tool, 'all'), true)
  assert.equal(passesFilter(model, 'all'), true)
})

test('assistant messages with only tool calls stay out, errors stay in', () => {
  const empty = node('a1', 'assistant', null, [], { text: '' })
  const failed = node('a2', 'assistant', null, [], { text: '', isError: true })
  assert.equal(passesFilter(empty, 'conversation'), false)
  assert.equal(passesFilter(failed, 'conversation'), true)
})

test('tool results stay out of conversation mode even when they failed', () => {
  // 工具结果不能当「从这句继续」的锚点；失败的那条仍然在「全部记录」里可查
  const failed = node('t1', 'tool', null, [], { toolName: 'bash', isError: true })
  assert.equal(passesFilter(failed, 'conversation'), false)
  assert.equal(passesFilter(failed, 'all'), true)
})

test('extension notices are not navigation anchors either', () => {
  // 子代理回执这类 custom_message 在对话视图里是噪音，全部记录里才显示
  const notice = node('c1', 'custom_message', null, [], { text: 'Background task completed: explore' })
  assert.equal(passesFilter(notice, 'conversation'), false)
  assert.equal(passesFilter(notice, 'all'), true)
})

test('the current node is always visible so the user can see where they are', () => {
  const current = node('use1', 'usage', null, [], { current: true })
  assert.equal(passesFilter(current, 'conversation'), true)
  assert.equal(passesFilter(current, 'user'), true)
})

test('user-only mode keeps questions and branch summaries only', () => {
  const assistant = node('a1', 'assistant', null, [], { text: '回答' })
  const summary = node('s1', 'branch_summary', null, [], { text: '摘要' })
  assert.equal(passesFilter(assistant, 'user'), false)
  assert.equal(passesFilter(summary, 'user'), true)
})

test('a linear chat stays flat instead of indenting on every message', () => {
  const u2 = node('u2', 'user', 't2', [], { text: '接着问' })
  const t2 = node('t2', 'tool', 't1', [u2])
  const t1 = node('t1', 'tool', 'a1', [t2])
  const a1 = node('a1', 'assistant', 'u1', [t1], { text: '回答' })
  const u1 = node('u1', 'user', null, [a1], { text: '提问' })

  // 一问一答串成直线时缩进没有信息量，全部停在同一层
  const rows = buildTreeRows([u1], { filter: 'conversation' })
  assert.deepEqual(
    rows.map((row) => [row.node.id, row.depth]),
    [
      ['u1', 0],
      ['a1', 0],
      ['u2', 0]
    ]
  )
  assert.equal(rows[rows.length - 1].depth, 0)
  assert.equal(treePrefix(rows[rows.length - 1]), '')
  // 全部记录里多出两条工具结果，结构仍是直线，深度不涨
  const all = buildTreeRows([u1], { filter: 'all' })
  assert.deepEqual(new Set(all.map((row) => row.depth)), new Set([0]))
})

test('depth grows only at a fork and holds for its descendants', () => {
  const rows = buildTreeRows(branchedTree(), { filter: 'conversation' })
  const depthOf = (id) => rows.find((row) => row.node.id === id)?.depth
  assert.equal(depthOf('u1'), 0)
  assert.equal(depthOf('a1'), 0)
  // a1 有两个可见子节点，两条分支各进一层
  assert.equal(depthOf('u2'), 1)
  assert.equal(depthOf('u3'), 1)
  assert.equal(depthOf('a2'), 2)
  assert.equal(depthOf('a3'), 2)
})

test('deeply nested forks stop indenting instead of running off screen', () => {
  // 每层都分叉一次：深度一路涨到上限，再往下收成省略号
  let root = node('n0', 'user', null, [], { text: '根' })
  let parent = root
  for (let index = 1; index <= 20; index++) {
    const branch = node(`b${index}`, 'user', parent.id, [], { text: `分支 ${index}` })
    const next = node(`n${index}`, 'user', parent.id, [], { text: `主链 ${index}` })
    parent.children = [next, branch]
    parent = next
  }
  const rows = buildTreeRows([root], { filter: 'conversation' })
  const deepest = rows.reduce((best, row) => (row.depth > best.depth ? row : best), rows[0])
  assert.ok(deepest.depth > MAX_INDENT, `deepest depth ${deepest.depth}`)
  const prefix = treePrefix(deepest)
  assert.ok(prefix.includes('⋯'), prefix)
  assert.ok(prefix.length <= MAX_INDENT * 2 + 6, prefix)
})

test('siblings are connected with ├ and the last one with └', () => {
  const rows = buildTreeRows(branchedTree(), { filter: 'conversation' })
  const u2 = rows.find((row) => row.node.id === 'u2')
  const u3 = rows.find((row) => row.node.id === 'u3')
  // 两条提问挂在 a1 下，是第一次分叉，缩进一层
  assert.equal(treePrefix(u2), '├─')
  assert.equal(treePrefix(u3), '└─')
  // u2 后面还有兄弟 u3，所以它的子节点左侧要续一段竖线
  const a2 = rows.find((row) => row.node.id === 'a2')
  assert.equal(treePrefix(a2), '│ └─')
  // u3 是最后一个兄弟，左侧不画竖线
  const a3 = rows.find((row) => row.node.id === 'a3')
  assert.equal(treePrefix(a3), '  └─')
})

test('fork count tells how many branch points the view shows', () => {
  const rows = buildTreeRows(branchedTree(), { filter: 'conversation' })
  assert.equal(countForks(rows), 1)
  assert.equal(countForks(buildTreeRows([node('u1', 'user', null, [], { text: '线性' })], { filter: 'conversation' })), 0)
})

test('folding hides an old branch but keeps the node and its count', () => {
  /*
   * u3 是旧分支：折叠 a1 后，位于活动链上的 u2 仍然展开（否则看不到「我在哪」），
   * 旧分支 u3 才算真的收起。
   */
  const rows = buildTreeRows(branchedTree(), { filter: 'conversation', collapsed: new Set(['u3']) })
  assert.deepEqual(
    rows.map((row) => row.node.id),
    ['u1', 'a1', 'u2', 'a2', 'u3']
  )
  const u3 = rows.find((row) => row.node.id === 'u3')
  assert.equal(u3?.folded, true)
  assert.equal(u3?.childCount, 1)
})

test('the path to the current location is never folded away', () => {
  // 折叠整条链后仍然要能看到「当前位置」，否则这个面板失去意义
  const rows = buildTreeRows(branchedTree(), {
    filter: 'conversation',
    collapsed: new Set(['u1', 'a1', 'u2'])
  })
  assert.ok(rows.some((row) => row.node.current), JSON.stringify(rows.map((r) => r.node.id)))
  assert.equal(rows.find((row) => row.node.id === 'a1')?.folded, false)
})

test('search keeps matching ancestors as dimmed context', () => {
  const rows = buildTreeRows(branchedTree(), { filter: 'conversation', query: '换个思路' })
  assert.deepEqual(
    rows.map((row) => [row.node.id, row.contextOnly]),
    [
      ['u1', true],
      ['a1', true],
      ['u3', false]
    ]
  )
})

test('search context does not resurrect rows the filter hides', () => {
  // a1 下面是 300 个工具结果再接到 a2；搜索命中 a2 时不能把工具行当上下文补回来
  let parent = node('a1', 'assistant', 'u1', [], { text: '回答' })
  const a1 = parent
  for (let index = 0; index < 20; index++) {
    const tool = node(`t${index}`, 'tool', parent.id, [], { toolName: 'bash', text: 'ls' })
    parent.children = [tool]
    parent = tool
  }
  const a2 = node('a2', 'assistant', parent.id, [], { text: '命中的回答' })
  parent.children = [a2]
  const u1 = node('u1', 'user', null, [a1], { text: '提问' })

  const rows = buildTreeRows([u1], { filter: 'conversation', query: '命中' })
  assert.ok(!rows.some((row) => row.node.kind === 'tool'), JSON.stringify(rows.map((r) => r.node.id)))
  assert.ok(rows.some((row) => row.node.id === 'a2'))
})

test('search matches labels, tool names and kind names', () => {
  const tree = branchedTree()
  tree[0].children[0].children[0].label = '发布节点'
  const byLabel = buildTreeRows(tree, { filter: 'conversation', query: '发布' })
  assert.deepEqual(
    byLabel.filter((row) => !row.contextOnly).map((row) => row.node.id),
    ['u2']
  )
  const toolTree = [node('t1', 'tool', null, [], { toolName: 'apply_patch' })]
  const byTool = buildTreeRows(toolTree, { filter: 'all', query: 'apply_patch' })
  assert.equal(byTool.length, 1)
})

test('highlight marks the first match only', () => {
  const segments = splitHighlight('先读文件，再读配置', '读')
  assert.deepEqual(segments, [
    { text: '先', hit: false },
    { text: '读', hit: true },
    { text: '文件，再读配置', hit: false }
  ])
  assert.deepEqual(splitHighlight('没有命中', 'abc'), [{ text: '没有命中', hit: false }])
})
