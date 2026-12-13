import { execFile } from 'node:child_process'
import { httpUrl, egressIpv4, globalIpv6Addresses, localAddresses } from './addresses'
import { startWebServer, type RunningWebServer } from './server'

interface CliOptions {
  host?: string
  port?: number
  open: boolean
  local: boolean
}

/** Listen on every interface so public IPv6 and LAN devices can connect directly */
const ALL_INTERFACES = '::'
const LOOPBACK = '127.0.0.1'

const HELP = `pi-desktop web

Usage:
  npm run web:start -- [options]

Options:
  -H, --host <host>     Listener address, default :: (all interfaces, public IPv6 included)
  -p, --port <port>     Listener port, default 30141
      --local           Listen on 127.0.0.1 only; no public or LAN address
      --no-open         Do not open a browser automatically
      --open            Open a browser automatically

Environment:
  PI_HARNESS_WEB_TOKEN             Access token; generated when missing and listening remotely
  PI_HARNESS_WEB_LOCAL             Set to 1 for --local
  PI_HARNESS_WEB_DATA              Web settings and log directory
  PI_HARNESS_WEB_ALLOWED_ORIGINS   Origins allowed by the development proxy
  PI_HARNESS_WORKSPACE             Workspace to open on startup

The public address is a plain IPv6 address; the access token always applies, so never share them.
`

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    open: process.env.PI_HARNESS_WEB_NO_OPEN !== '1',
    local: process.env.PI_HARNESS_WEB_LOCAL === '1'
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--no-open') {
      options.open = false
    } else if (arg === '--open') {
      options.open = true
    } else if (arg === '--local' || arg === '--loopback') {
      options.local = true
    } else if (arg === '--no-local') {
      options.local = false
    } else if (arg === '--port' || arg === '-p') {
      options.port = Number(argv[++index])
    } else if (arg.startsWith('--port=')) {
      options.port = Number(arg.slice('--port='.length))
    } else if (arg === '--hostname' || arg === '--host' || arg === '-H') {
      options.host = argv[++index]
    } else if (arg.startsWith('--host=')) {
      options.host = arg.slice('--host='.length)
    } else if (arg === '--help' || arg === '-h') {
      console.log(HELP)
      process.exit(0)
    }
  }
  return options
}

function openBrowser(url: string): void {
  const command =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open'
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
  execFile(command, args, (error) => {
    if (error) console.error(`[web] could not open the browser: ${String(error)}`)
  })
}

async function main(): Promise<void> {
  const cli = parseArgs(process.argv.slice(2))
  const host = cli.host ?? (cli.local ? LOOPBACK : ALL_INTERFACES)
  const server: RunningWebServer = await startWebServer({
    host,
    port: cli.port,
    // Any non-loopback listener needs a token: generate and print one when unset
    generateToken: host !== LOOPBACK && host !== 'localhost'
  })

  const port = server.port
  const lines: string[] = []
  lines.push(`[web] local:  ${server.url}`)

  if (cli.local) {
    lines.push('[web] local only (--local); drop the flag to expose a public address')
  } else {
    const publicIpv6 = globalIpv6Addresses()
    if (publicIpv6.length > 0) {
      const [primary, ...rest] = publicIpv6
      lines.push(`[web] public: ${httpUrl(primary, port)}`)
      for (const address of rest) {
        lines.push(`[web] alt:    ${httpUrl(address, port)}`)
      }
    } else {
      lines.push('[web] public: no public IPv6 found; this machine may have no public entry')
    }
    const lan = localAddresses()
    if (lan.length > 0) {
      lines.push(`[web] lan:    ${lan.map((address) => httpUrl(address, port)).join(' ')}`)
    }
    const egress = await egressIpv4()
    if (egress) {
      lines.push(
        `[web] egress: ${egress} (carrier egress address; forward port ${port} on the router to reach this machine)`
      )
    }
  }

  if (server.token) {
    lines.push(
      `[web] token:  ${server.token}${server.generatedToken ? ' (generated for this run)' : ''}`
    )
    lines.push('[web] the local address needs no token; remote addresses require it')
    lines.push('[web] append ?token=<token> to a remote address once, or type it on the login page')
    lines.push('[web] anyone with the address and token can drive the agent here; keep them private')
  }

  console.log(lines.join('\n'))

  if (cli.open) {
    // 本机访问免令牌，直接在浏览器打开即可
    openBrowser(server.url)
  }

  let stopping = false
  const stop = async (): Promise<void> => {
    if (stopping) return
    stopping = true
    console.log('\n[web] stopping...')
    await server.close()
    process.exit(0)
  }
  process.on('SIGINT', () => void stop())
  process.on('SIGTERM', () => void stop())
}

main().catch((error) => {
  console.error(`[web] failed to start: ${String(error)}`)
  process.exit(1)
})
