import assert from 'node:assert/strict'
import test from 'node:test'
import { hasArtifactEvidence } from '../src/shared/artifact-evidence.ts'

test('a patch is direct evidence that the file was written', () => {
  assert.equal(hasArtifactEvidence({ patch: '@@ -1 +1 @@', additions: 0, deletions: 0 }), true)
})

test('a snapshot artifact carries a byte size instead of a patch', () => {
  assert.equal(hasArtifactEvidence({ patch: '', size: 8192, additions: 8192, deletions: 0 }), true)
})

test('line counts alone are not verifiable evidence', () => {
  // 行数是从 patch 数出来的；没有 patch 的行数说明不了来源
  assert.equal(hasArtifactEvidence({ patch: '', additions: 3, deletions: 0 }), false)
  // 快照产物的字节数也可能是 0（脚本生成了空文件），字段存在就说明扫到过它
  assert.equal(hasArtifactEvidence({ patch: '', size: 0 }), true)
})

test('the old mtime-only records are dropped', () => {
  // 旧版本按 mtime 记下的条目：status=modified、0 行、无 patch、无字节数
  assert.equal(hasArtifactEvidence({ patch: '', additions: 0, deletions: 0 }), false)
  assert.equal(hasArtifactEvidence({}), false)
  assert.equal(hasArtifactEvidence(null), false)
  assert.equal(hasArtifactEvidence(undefined), false)
})
