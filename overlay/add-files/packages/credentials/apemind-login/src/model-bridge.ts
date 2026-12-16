import { spawn } from 'node:child_process'
import { CliError, type CliProcess } from './cli-process.ts'

/** Host-only temporary credential. Never return this through Typert or persist it. */
export interface ModelBridge {
  baseURL: string
  apiKey: string
  stop(): void
}

const READY_TIMEOUT_MS = 30_000
const OUTPUT_LIMIT = 64_000
/** CLI error codes that mean the account must sign in again before models work. */
export const REAUTHORIZE_CODES = new Set([
  'scope_required', 'model_authorization_required', 'authentication_required', 'credential_unavailable',
  'reauthentication_required', 'invalid_grant', 'identity_changed',
])

/**
 * Start `apemind model serve` for one account and resolve once it reports a
 * loopback OpenAI-compatible endpoint. The child keeps serving until `stop()`
 * closes its stdin; `onExit` fires only when it stops on its own after ready.
 * @param cli - the bundled CLI.
 * @param accountId - the CLI account the endpoint is pinned to.
 * @param workspaceId - the workspace every request of this endpoint runs in.
 * @param env - extra environment for the CLI process.
 * @param onExit - called when a ready bridge exits without `stop()`.
 * @returns the endpoint and its temporary credential.
 */
export function startModelBridge(
  cli: CliProcess, accountId: string, workspaceId: string, env: Record<string, string>, onExit: () => void,
): Promise<ModelBridge> {
  return new Promise((resolve, reject) => {
    const child = spawn(cli.binary, [
      'model', 'serve', '--account', accountId, '--workspace', workspaceId, '--format', 'stream-json',
    ], {
      shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env },
    })
    let output = ''
    let diagnostics = ''
    let total = 0
    let ready = false
    let settled = false
    let stopping = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const stop = (): void => {
      if (stopping) return
      stopping = true
      child.stdin.end()
      killTimer = setTimeout(() => child.kill('SIGKILL'), 5_000)
      killTimer.unref()
    }
    const fail = (error: CliError): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      stop()
      reject(error)
    }
    const timer = setTimeout(() => fail(new CliError('timeout', '连接 ApeMind 模型超时，请重试。')), READY_TIMEOUT_MS)
    timer.unref()
    child.stdin.on('error', () => { /* The child may exit before reading stdin; close handles the outcome. */ })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (text: string) => {
      if (diagnostics.length < OUTPUT_LIMIT) diagnostics += text
    })
    child.stdout.on('data', (text: string) => {
      if (ready) return
      total += Buffer.byteLength(text)
      if (total > OUTPUT_LIMIT) { fail(new CliError('invalid_response', '模型连接返回了无效信息。')); return }
      output += text
      let end: number
      while (!settled && (end = output.indexOf('\n')) >= 0) {
        const line = output.slice(0, end)
        output = output.slice(end + 1)
        if (!line.trim()) continue
        try {
          const event = JSON.parse(line) as { type?: unknown; data?: Record<string, unknown> }
          if (event.type !== 'model_ready') continue
          const data = event.data ?? {}
          const url = new URL(String(data.base_url))
          if (data.account_id !== accountId || data.protocol !== 'openai-completions'
            || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port
            || url.pathname !== '/v1' || url.username || url.password || url.search || url.hash
            || typeof data.api_key !== 'string' || !/^[a-f0-9]{64}$/.test(data.api_key)) throw new Error('invalid ready event')
          ready = true
          settled = true
          clearTimeout(timer)
          resolve({ baseURL: url.href, apiKey: data.api_key, stop })
        } catch {
          fail(new CliError('invalid_response', '模型连接返回了无效信息。'))
        }
      }
    })
    child.on('error', () => fail(new CliError('cli_unavailable', '无法启动 ApeMind 模型连接，请更新桌面应用。')))
    child.on('close', () => {
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      if (ready) { if (!stopping) onExit(); return }
      let code = 'model_unavailable'
      try {
        const error = JSON.parse(diagnostics.trim()) as { error?: { code?: unknown } }
        if (typeof error.error?.code === 'string' && REAUTHORIZE_CODES.has(error.error.code)) code = error.error.code
      } catch { /* Raw diagnostics may contain credentials; never surface them. */ }
      fail(new CliError(code, REAUTHORIZE_CODES.has(code) ? '请重新登录 ApeMind，授权使用对话模型。' : 'ApeMind 模型连接暂时不可用。'))
    })
  })
}
