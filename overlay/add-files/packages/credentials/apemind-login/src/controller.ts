import { Context } from '@deepseek-ai/cordis'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { loadBranding } from './branding.ts'
import { ChatSync } from './chat-sync.ts'
import { CliError, CliProcess } from './cli-process.ts'
import type {} from './models.ts'
import {
  approvePlaintextHost, plaintextCliEnv, plaintextHostApproved, plaintextRemoteHost, validPlaintextHost,
} from './plaintext.ts'
import type {
  AccountState, AccountView, BrandingView, ChatSyncInterval, ChatSyncKnowledgeBase, ChatSyncState,
  CredentialStatus, LoginProgress, OAuthAccountView,
} from './types.ts'
import type {} from '@deepseek-ai/dsh-session'

declare module '@deepseek-ai/cordis' {
  interface Context { authorizationController: AuthorizationController }
}

/** Branding changes rarely; re-read it at most this often per server. */
const BRANDING_TTL_MS = 10 * 60 * 1000

type CliConnection = {
  id: string
  server: string
  user_id: string
  username: string
  kind: 'oauth' | 'api-key'
  verified_at: string
  credential_storage?: string
}
type Status = {
  logged_in: boolean
  account: CliConnection | null
  credential_available?: boolean
  credential_error?: string
  /** Every local account and the current one, as reported by `auth status`. */
  accounts?: CliConnection[]
  current?: string | null
}

/** The Desktop UI is a presentation layer over the same CLI used by agents. */
export class AuthorizationController extends TypertRemoteService {
  private readonly cli = new CliProcess()
  private cliVersion: string | null = null
  private loginAbort: AbortController | undefined
  private loginProgress: LoginProgress | null = null
  /**
   * Plaintext servers whose one-time risk warning was acknowledged in this
   * app session. Memory only on purpose: the warning must come back after a
   * restart instead of being silenced for good.
   */
  private readonly plaintextAcknowledged = new Set<string>()
  /** Last branding read per server; public data, kept in memory only. */
  private brandingCache: { readonly at: number, readonly value: BrandingView } | undefined
  private brandingLoad: { readonly server: string, readonly promise: Promise<BrandingView> } | undefined

  /** Chat sync to a knowledge base, through the same bundled CLI (APEMIND-1210). */
  private readonly chatSync: ChatSync

  constructor(ctx: Context) {
    super(ctx, 'authorizationController', { namespace: 'apemindAuth' })
    this.chatSync = new ChatSync(this.cli, {
      env: plaintextCliEnv,
      warn: message => { ctx.logger.warn(message) },
    })
    // Sync a few minutes after a conversation Turn ends; never interrupts the conversation.
    ctx.on('session/event', (_session, event) => {
      if (event.type === 'turn/end') this.chatSync.turnEnded()
    })
    void this.chatSync.start()
    ctx.effect(() => () => { this.chatSync.dispose() }, 'apemind-login: chat sync timers')
  }

  /** Map a CLI failure to a Remote error that keeps the CLI code for localized recovery. */
  private async remote<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation() } catch (error) {
      if (error instanceof RemoteError) throw error
      if (error instanceof CliError) {
        const code = error.code === 'cancelled' ? 'gateway/cancelled' : 'gateway/bad-request'
        throw new RemoteError(code, error.message, { cliCode: error.code, exitCode: error.exitCode })
      }
      throw new RemoteError('gateway/bad-request', '本地 ApeMind 操作失败，请重试。', {})
    }
  }

  /** Re-read the account after it changed so the model selector follows it. */
  private async refreshModels(): Promise<void> {
    await this.ctx.get('apemindModels')?.refresh(true)
  }

  private async run<T>(args: string[], options: Parameters<CliProcess['run']>[1] = {}): Promise<T> {
    // Every CLI process receives the Desktop-approved plaintext hosts. The
    // CLI still enforces its own whitelist; an unapproved remote http server
    // fails with invalid_server and its approval hint, which the settings UI
    // turns into the explicit opt-in flow.
    try { return await this.cli.run<T>(args, { env: plaintextCliEnv(), ...options }) } catch (error) {
      if (error instanceof CliError) {
        const code = error.code === 'cancelled' ? 'gateway/cancelled' : 'gateway/bad-request'
        throw new RemoteError(code, error.message, { cliCode: error.code, exitCode: error.exitCode })
      }
      throw new RemoteError('gateway/bad-request', '本地 ApeMind 操作失败，请重试。', {})
    }
  }

  private view(connection: CliConnection): AccountView {
    return {
      id: connection.id, origin: connection.server, userId: connection.user_id, username: connection.username,
      verifiedAt: connection.verified_at,
    }
  }

  private oauthView(connection: CliConnection): OAuthAccountView {
    return {
      id: connection.id, origin: connection.server, userId: connection.user_id, username: connection.username,
      verifiedAt: connection.verified_at,
    }
  }

  private async version(): Promise<string | null> {
    if (this.cliVersion) return this.cliVersion
    try {
      const version = await this.cli.text(['--version'])
      if (/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
        this.cliVersion = version
      }
    } catch { /* A version lookup must not hide the account state. */ }
    return this.cliVersion
  }

  private credentialStatus(status: Status): CredentialStatus | null {
    if (!status.account) return null
    const available = status.credential_available ?? status.logged_in
    const error = status.credential_error === 'reauthentication_required'
      ? 'reauthentication_required'
      : !available || status.credential_error ? 'credential_unavailable' : null
    const storage = status.account.credential_storage
    return {
      connectionId: status.account.id,
      available: available && !error,
      error,
      storage: storage === 'system' || storage === 'encrypted-file' ? storage : null,
    }
  }

  private async snapshot(): Promise<Status> {
    // Desktop presents the current CLI account. The CLI itself may keep
    // multiple accounts for agent workflows, but the Desktop UI uses logout
    // followed by login instead of exposing account switching.
    return this.run<Status>(['auth', 'status'])
  }

  private async connection(id: string, kind: CliConnection['kind']): Promise<CliConnection> {
    if (!id) throw new RemoteError('gateway/bad-request', '请选择 ApeMind 连接。', {})
    const status = await this.run<Status>(['auth', 'status', '--account', id])
    if (!status.account || status.account.id !== id || status.account.kind !== kind
      || (!status.logged_in && !status.credential_error)) {
      throw new RemoteError('gateway/bad-request', '此连接已不可用，请退出后重新登录。', {})
    }
    return status.account
  }

  @Remote
  async state(): Promise<AccountState> {
    const status = await this.snapshot()
    const stored = status.account
    const credentialStatus = this.credentialStatus(status)
    const active = status.logged_in && credentialStatus?.available ? stored : null
    // "Connected over plaintext" describes a live connection only: a saved
    // account whose credentials are unavailable is not connected.
    const plaintextServer = active && plaintextRemoteHost(active.server) ? active.server : null
    const models = this.ctx.get('apemindModels')
    // An account switched outside Desktop is picked up when the settings page reads state.
    void models?.refresh()
    return {
      activeId: active?.kind === 'api-key' ? active.id : null,
      connections: stored?.kind === 'api-key' ? [this.view(stored)] : [],
      oauthConnections: stored?.kind === 'oauth' ? [this.oauthView(stored)] : [],
      oauth: active?.kind === 'oauth' ? this.oauthView(active) : null,
      cliVersion: await this.version(),
      credentialStatus,
      browserLoginPending: Boolean(this.loginAbort),
      loginProgress: this.loginProgress,
      plaintextServer,
      plaintextWarningPending: plaintextServer !== null && !this.plaintextAcknowledged.has(plaintextServer),
      ...models ? { models: models.state() } : {},
    }
  }

  /**
   * Public branding of the server the saved account belongs to, so Desktop
   * shows the platform name and compact logo the server is configured with
   * (APEMIND-1187). Signed out, there is no server and the ApeMind defaults
   * apply. A failed read keeps the last branding of the same server.
   */
  @Remote
  async branding(): Promise<BrandingView | null> {
    const server = (await this.snapshot()).account?.server
    if (!server) return null
    const cached = this.brandingCache
    if (cached?.value.server === server && Date.now() - cached.at < BRANDING_TTL_MS) return cached.value
    let load = this.brandingLoad
    if (load?.server !== server) {
      const promise: Promise<BrandingView> = loadBranding(server).finally(() => {
        if (this.brandingLoad?.promise === promise) this.brandingLoad = undefined
      })
      load = this.brandingLoad = { server, promise }
    }
    try {
      const value = await load.promise
      this.brandingCache = { at: Date.now(), value }
      return value
    } catch {
      return cached?.value.server === server ? cached.value : { server, title: null, mark: null }
    }
  }

  /**
   * Explicit user opt-in for one plaintext HTTP host. The Desktop writes its
   * own non-sensitive approval list and passes it to the bundled CLI as
   * APEMIND_INSECURE_HTTP_HOSTS on every invocation — plaintext stays an
   * explicit, revocable-by-file choice, never a silent default.
   */
  @Remote async approvePlaintextServer(server: string): Promise<void> {
    const host = plaintextRemoteHost(server)
    if (!host || !validPlaintextHost(host)) {
      throw new RemoteError('gateway/bad-request', '服务地址不是可批准的明文 HTTP 主机。', {})
    }
    approvePlaintextHost(host)
  }

  /** Record that the user acknowledged the plaintext risk warning for this server in this session. */
  @Remote async acknowledgePlaintextWarning(server: string): Promise<void> {
    if (plaintextRemoteHost(server)) this.plaintextAcknowledged.add(server)
  }

  @Remote async plaintextApproved(server: string): Promise<boolean> {
    const host = plaintextRemoteHost(server)
    return host !== null && plaintextHostApproved(host)
  }

  @Remote
  async oauthState(): Promise<OAuthAccountView | null> {
    const status = await this.snapshot()
    return status.logged_in && status.account?.kind === 'oauth' ? this.oauthView(status.account) : null
  }

  private async login(device: boolean, origin: string, connectionId?: string): Promise<OAuthAccountView> {
    if (this.loginAbort) throw new RemoteError('gateway/bad-request', '登录已经在进行中。', {})
    const controller = new AbortController(); this.loginAbort = controller
    try {
      // Model use is not in the CLI's default grant; Desktop asks for it so the
      // signed-in account's models can be offered in the model selector.
      const args = ['auth', 'login', '--server', origin, '--scope', 'model.invoke']
      if (connectionId) args.push('--account', connectionId)
      if (device) args.push('--device')
      this.loginProgress = null
      const connection = await this.run<CliConnection>(args, {
        signal: controller.signal,
        timeoutMs: 15 * 60 * 1000,
        onEvent: event => {
          if (event.type !== 'browser_opened' && event.type !== 'device_code' && event.type !== 'device_fallback') return
          const data = event.data as Record<string, unknown> | undefined
          const progress: LoginProgress = { type: event.type }
          if (typeof data?.verification_uri === 'string') progress.verificationUri = data.verification_uri
          if (typeof data?.verification_uri_complete === 'string') progress.verificationUriComplete = data.verification_uri_complete
          if (typeof data?.user_code === 'string') progress.userCode = data.user_code
          if (typeof data?.reason === 'string') progress.reason = data.reason
          this.loginProgress = progress
        },
      })
      await this.refreshModels()
      return this.oauthView(connection)
    } finally {
      if (this.loginAbort === controller) this.loginAbort = undefined
      this.loginProgress = null
    }
  }

  @Remote async startBrowserLogin(origin: string, connectionId?: string): Promise<OAuthAccountView> {
    return this.login(false, origin, connectionId)
  }
  @Remote async startDeviceLogin(origin: string): Promise<OAuthAccountView> {
    return this.login(true, origin)
  }
  @Remote async cancelBrowserLogin(): Promise<void> { this.loginAbort?.abort() }

  @Remote
  async openDevicePage(): Promise<void> {
    const signal = this.loginAbort?.signal
    const progress = this.loginProgress
    const address = progress?.verificationUriComplete || progress?.verificationUri
    if (!signal || signal.aborted || progress?.type !== 'device_code' || !address) {
      throw new RemoteError('gateway/bad-request', '设备码登录已结束，请重新开始登录。', {})
    }
    const url = new URL(address)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      throw new RemoteError('gateway/bad-request', '授权页面地址不可用，请重新开始登录。', {})
    }
    const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open'
    const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url.href] : [url.href]
    try {
      await promisify(execFile)(command, args, { signal, timeout: 20_000, windowsHide: true })
    } catch {
      throw new RemoteError('gateway/bad-request', '无法打开系统浏览器，请复制授权地址后手动打开。', {})
    }
  }

  @Remote async oauthLogout(connectionId: string): Promise<void> {
    await this.connection(connectionId, 'oauth')
    await this.run(['auth', 'logout', '--account', connectionId])
    await this.refreshModels()
  }

  @Remote
  async connect(origin: string, apiKey: string): Promise<AccountState> {
    if (!apiKey.trim()) throw new RemoteError('gateway/bad-request', '请输入 API Key。', {})
    await this.run<CliConnection>(['auth', 'connect', '--server', origin, '--api-key-stdin'], { input: apiKey })
    await this.refreshModels()
    return this.state()
  }

  /** "Sync chats to knowledge base" state; `supported: false` when the bundled CLI predates it. */
  @Remote async chatSyncState(): Promise<ChatSyncState> {
    return this.remote(() => this.chatSync.state())
  }

  @Remote async chatSyncKnowledgeBases(): Promise<ChatSyncKnowledgeBase[]> {
    return this.remote(() => this.chatSync.knowledgeBases())
  }

  @Remote async chatSyncEnable(knowledgeBase: string, workspace: string | null): Promise<ChatSyncState> {
    const state = await this.remote(() => this.chatSync.enable(knowledgeBase, workspace))
    this.chatSync.startRun()
    return { ...state, running: true }
  }

  @Remote async chatSyncDisable(): Promise<ChatSyncState> {
    return this.remote(() => this.chatSync.disable())
  }

  @Remote async chatSyncSetAgent(agent: string, enabled: boolean): Promise<ChatSyncState> {
    return this.remote(() => this.chatSync.setAgent(agent, enabled))
  }

  @Remote async chatSyncSetBackground(enabled: boolean): Promise<ChatSyncState> {
    return this.remote(() => this.chatSync.setBackground(enabled))
  }

  @Remote async chatSyncSetInterval(interval: ChatSyncInterval): Promise<ChatSyncState> {
    return this.remote(() => this.chatSync.setInterval(interval))
  }

  /** Start a sync now and return at once; Settings polls the state while it runs. */
  @Remote async chatSyncRunNow(): Promise<ChatSyncState> {
    this.chatSync.startRun()
    return this.remote(() => this.chatSync.state())
  }

  @Remote async disconnect(id: string): Promise<AccountState> {
    await this.run(['auth', 'logout', id])
    await this.refreshModels()
    return this.state()
  }
}

export default AuthorizationController
