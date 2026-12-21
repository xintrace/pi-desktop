/**
 * Computer Use helper 的 JSONL 客户端。
 *
 * helper 是唯一的原生进程，持有辅助功能与屏幕录制权限；这里只做
 * 进程生命周期、超时、响应大小限制和结构校验，不碰任何原生 ABI。
 *
 * helper 装在独立的 .app 里，通过 LaunchServices 启动：macOS 的隐私授权按
 * 「责任进程」归属，只有让 helper 拥有自己的 bundle 身份，用户授权才是稳定的。
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { isAbsolute, join } from 'node:path'

const DEFAULT_TIMEOUT_MS = 20_000
const MAX_RESPONSE_BYTES = 24 * 1024 * 1024
/** LaunchServices 拉起 App 到它连上 socket 的等待上限 */
const LAUNCH_TIMEOUT_MS = 15_000

export class ComputerUseError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ComputerUseError'
    this.code = code
  }
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export class ComputerUseClient {
  #buffer = ''
  #socket = null
  #pending = new Map()

  constructor({ helperPath, timeoutMs = DEFAULT_TIMEOUT_MS }) {
    if (!isAbsolute(helperPath)) throw new Error('computer-use helperPath 必须是绝对路径')
    if (!(timeoutMs > 0)) throw new Error('computer-use timeoutMs 必须大于 0')
    this.helperPath = helperPath
    this.timeoutMs = timeoutMs
  }

  get running() {
    return this.#socket !== null
  }

  async start(signal) {
    if (process.platform !== 'darwin') throw new ComputerUseError('UNSUPPORTED_PLATFORM', '电脑控制仅支持 macOS')
    if (this.#socket !== null) return

    const socketPath = join(
      process.env.TMPDIR || '/tmp',
      `pi-desktop-cu-${process.pid}-${randomUUID().slice(0, 8)}.sock`
    )
    const socket = await this.#listen(socketPath, signal)
    this.#socket = socket
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => this.#consume(chunk))
    socket.on('error', (error) => {
      if (this.#socket === socket) this.#stop(error)
    })
    socket.once('close', () => {
      if (this.#socket !== socket) return
      this.#stop(new ComputerUseError('HELPER_EXITED', 'computer-use helper 已退出'))
    })
    await this.request('ping', {}, signal)
  }

  async request(method, params = {}, signal) {
    if (signal?.aborted) throw signal.reason
    if (this.#socket === null) {
      if (method === 'ping') throw new ComputerUseError('HELPER_NOT_STARTED', 'computer-use helper 尚未启动')
      await this.start(signal)
    }
    const socket = this.#socket
    if (socket === null) throw new ComputerUseError('HELPER_NOT_STARTED', 'computer-use helper 启动失败')

    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const onAbort = () => this.#stop(signal?.reason instanceof Error ? signal.reason : new Error('电脑控制已中止'))
      const timer = setTimeout(
        () => this.#stop(new ComputerUseError('HELPER_TIMEOUT', `computer-use helper 响应超时（${method}）`)),
        this.timeoutMs
      )
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
      const finish = (callback) => {
        if (!this.#pending.delete(id)) return
        cleanup()
        callback()
      }
      this.#pending.set(id, {
        reject: (error) => finish(() => reject(error)),
        resolve: (value) => finish(() => resolve(value))
      })
      signal?.addEventListener('abort', onAbort, { once: true })
      socket.write(`${JSON.stringify({ id, method, params })}\n`, (error) => {
        if (error) finish(() => reject(error))
      })
    })
  }

  /** 查询或申请 macOS 权限；helper 未启动时按需拉起。 */
  async permissions({ request, signal } = {}) {
    return this.request(
      request ? 'request_permission' : 'get_permissions',
      request ? { permission: request } : {},
      signal
    )
  }

  /**
   * 重启 helper 进程。
   *
   * macOS 的辅助功能与屏幕录制授权结果在进程内缓存，用户在系统设置里改完
   * 授权后只有换一个进程才能读到最新状态。
   */
  async restart(signal) {
    this.#stop(new ComputerUseError('HELPER_RESTARTED', '电脑控制已刷新，请重新执行上一次操作'))
    await this.start(signal)
  }

  close() {
    this.#stop(new ComputerUseError('HELPER_CLOSED', 'computer-use 客户端已关闭'))
  }

  /**
   * 建好监听 socket，再用 LaunchServices 拉起 helper App。
   *
   * 不用 spawn：那样 helper 的责任进程是 Electron/终端，macOS 会把授权算到它们
   * 头上；`open -n -g -a` 让 helper 以自己的 bundle 身份运行。
   */
  #listen(socketPath, signal) {
    return new Promise((resolve, reject) => {
      const server = createServer()
      let settled = false
      // 沙箱或只读临时目录下建不了 socket：给出能看懂的失败原因，而不是裸 EPERM
      const fail = (code, message) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        server.close()
        rmSync(socketPath, { force: true })
        reject(new ComputerUseError(code, message))
      }
      const finish = (error, socket) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        server.close()
        rmSync(socketPath, { force: true })
        if (error) reject(error)
        else resolve(socket)
      }
      const timer = setTimeout(
        () => finish(new ComputerUseError('HELPER_LAUNCH_TIMEOUT', 'computer-use helper 启动超时')),
        LAUNCH_TIMEOUT_MS
      )
      server.once('error', (error) =>
        fail(
          'HELPER_SOCKET_FAILED',
          `无法为电脑控制 helper 建立本地通道（${error.code ?? error.message}）`
        )
      )
      server.once('connection', (socket) => finish(null, socket))
      server.listen(socketPath, () => {
        if (signal?.aborted) {
          finish(signal.reason instanceof Error ? signal.reason : new Error('电脑控制已中止'))
          return
        }
        execFile(
          '/usr/bin/open',
          ['-n', '-g', '-a', this.helperPath, '--args', '--connect', socketPath],
          (error) => {
            if (error) finish(new ComputerUseError('HELPER_LAUNCH_FAILED', `无法启动电脑控制 helper：${error.message}`))
          }
        )
      })
    })
  }

  #consume(chunk) {
    this.#buffer += chunk
    if (Buffer.byteLength(this.#buffer) > MAX_RESPONSE_BYTES) {
      this.#stop(new ComputerUseError('HELPER_RESPONSE_TOO_LARGE', 'computer-use helper 响应超过限制'))
      return
    }
    for (;;) {
      const newline = this.#buffer.indexOf('\n')
      if (newline < 0) return
      const line = this.#buffer.slice(0, newline)
      this.#buffer = this.#buffer.slice(newline + 1)
      if (!line.trim()) continue
      this.#consumeLine(line)
    }
  }

  #consumeLine(line) {
    let value
    try {
      value = JSON.parse(line)
    } catch {
      this.#stop(new ComputerUseError('HELPER_PROTOCOL_ERROR', 'computer-use helper 返回了无效 JSON'))
      return
    }
    if (!isPlainObject(value) || typeof value.id !== 'string' || typeof value.ok !== 'boolean') {
      this.#stop(new ComputerUseError('HELPER_PROTOCOL_ERROR', 'computer-use helper 返回了无效响应'))
      return
    }
    const pending = this.#pending.get(value.id)
    if (!pending) return
    if (value.ok) pending.resolve(value.result)
    else {
      const error = isPlainObject(value.error) ? value.error : {}
      pending.reject(new ComputerUseError(String(error.code ?? 'HELPER_FAILED'), String(error.message ?? '电脑控制失败')))
    }
  }

  #stop(error) {
    const socket = this.#socket
    this.#socket = null
    if (socket !== null) socket.destroy()
    for (const pending of this.#pending.values()) pending.reject(error)
    this.#pending.clear()
    this.#buffer = ''
  }
}
