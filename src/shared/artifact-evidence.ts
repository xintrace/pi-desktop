/**
 * 产物证据判定：一条「本轮改动」到底是不是真的产出。
 *
 * 记录来自两处：工具自己的 diff（write/edit，带 patch），以及宿主在轮次
 * 结束时按文件内容快照补出来的产物（脚本生成的 Excel/PDF，带 size 字节数）。
 * 两者必居其一，这就是「本次会话确实动过这个文件」的凭据。
 *
 * 早期版本只比较 mtime，于是缓存重建、`git switch` 恢复的文件，乃至目录
 * 遍历被文件数上限截断时错位的两个快照，都被记成「改了 N 行、但没有 patch
 * 也没有字节数」的条目。这类记录无法验证，展示出来就是误报，一律丢弃。
 */

/** 一条改动记录里与「内容确实变了」相关的字段 */
export interface ArtifactEvidence {
  patch?: string
  size?: number
}

/** 是否有证据表明这个文件本次真的被写过 */
export function hasArtifactEvidence(file: ArtifactEvidence | null | undefined): boolean {
  if (!file) return false
  if (typeof file.patch === 'string' && file.patch.length > 0) return true
  // 快照产物总能给出字节数（空文件是 0）。旧记录连这个字段都没有，
  // 所以「字段存在」本身就是凭据，不必要求大于 0。
  return typeof file.size === 'number'
}
