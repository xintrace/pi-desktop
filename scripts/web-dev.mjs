import { spawn } from 'node:child_process'
import { context } from 'esbuild'
import { createServer } from 'vite'

const backendPort = Number(process.env.PI_HARNESS_WEB_BACKEND_PORT ?? 30142)
const frontendPort = Number(process.env.PI_HARNESS_WEB_DEV_PORT ?? 30141)
const backendUrl = `http://127.0.0.1:${backendPort}`
const frontendUrl = `http://127.0.0.1:${frontendPort}`

let child = null
let restartTimer = null
let stopping = false

function stopBackend() {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) {
      child = null
      resolve()
      return
    }
    const current = child
    child = null
    current.once('exit', () => resolve())
    current.kill('SIGTERM')
    setTimeout(() => {
      if (current.exitCode === null) current.kill('SIGKILL')
    }, 1000).unref()
  })
}

async function startBackend() {
  await stopBackend()
  if (stopping) return
  child = spawn(process.execPath, ['out/web-server/index.cjs', '--no-open'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      PI_HARNESS_WEB_HOST: '127.0.0.1',
      PI_HARNESS_WEB_PORT: String(backendPort),
      PI_HARNESS_WEB_NO_OPEN: '1',
      // 开发模式后端只给 Vite 代理用，公网直连会绕过前端热更新，因此固定只监听本机
      PI_HARNESS_WEB_LOCAL: '1',
      PI_HARNESS_WEB_ALLOWED_ORIGINS: [frontendUrl, backendUrl].join(',')
    }
  })
  child.once('exit', (code, signal) => {
    if (!stopping && code !== 0) {
      console.error(`[web] backend exited (${code ?? signal})`)
    }
  })
}

const buildContext = await context({
  entryPoints: ['src/web/main.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: 'out/web-server/index.cjs',
  packages: 'external',
  sourcemap: 'inline',
  logLevel: 'info',
  plugins: [
    {
      name: 'restart-web-server',
      setup(build) {
        let initial = true
        build.onEnd((result) => {
          if (initial) {
            initial = false
            return
          }
          if (result.errors.length > 0) return
          clearTimeout(restartTimer)
          restartTimer = setTimeout(() => {
            restartTimer = null
            void startBackend()
          }, 120)
        })
      }
    }
  ]
})

await buildContext.rebuild()
await buildContext.watch()
await startBackend()

const vite = await createServer({
  configFile: 'vite.web.config.ts',
  clearScreen: false
})
await vite.listen()

console.log(`\nPi Desktop Web dev: ${frontendUrl}`)
console.log(`API backend: ${backendUrl}`)
console.log('Dev mode listens on loopback only; use npm run web:start for a public address.\n')

async function stop() {
  if (stopping) return
  stopping = true
  clearTimeout(restartTimer)
  await vite.close()
  await buildContext.dispose()
  await stopBackend()
  process.exit(0)
}

process.on('SIGINT', () => void stop())
process.on('SIGTERM', () => void stop())
