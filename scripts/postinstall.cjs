const { chmodSync, existsSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')

const helper = join(
  __dirname,
  '..',
  'node_modules',
  'node-pty',
  'prebuilds',
  `${process.platform}-${process.arch}`,
  'spawn-helper'
)

if (process.platform !== 'win32' && existsSync(helper)) chmodSync(helper, 0o755)

// 开发环境也尽量准备好电脑控制 helper；缺 Xcode 命令行工具时只提示，不阻断安装。
if (process.platform === 'darwin') {
  const result = spawnSync(process.execPath, [join(__dirname, 'build-computer-use.mjs')], {
    stdio: 'inherit'
  })
  if (result.status !== 0) {
    console.warn('computer-use helper: not built (install Xcode Command Line Tools to enable it)')
  }
}
