import { Context, Service } from '@deepseek-ai/cordis'
import { LlmError, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import type { AdapterRegistrationHandle } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai'
import type { PiAiProviderProfile, ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import type {} from '@deepseek-ai/dsh-fs'
import { CliError, CliProcess } from './cli-process.ts'
import { REAUTHORIZE_CODES, startModelBridge, type ModelBridge } from './model-bridge.ts'
import { plaintextCliEnv } from './plaintext.ts'
import type { ModelStatus } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { apemindModels: ApeMindModels }
}

interface Workspace { id: string; name?: string; type?: string; status?: string }
interface Account {
  id: string
  server: string
  user_id: string
  username: string
  kind: string
  workspace_id?: string
  workspaces?: Workspace[] | null
  scope?: string
}
interface Status { logged_in: boolean; account: Account | null; credential_error?: string }
interface Model {
  id: string
  name: string
  source: { kind: string; id: string; name: string }
  context_window: number | null
  max_output_tokens: number | null
  supports_vision: boolean
}
/** One running bridge, valid only for the account identity it was started with and pinned to one workspace. */
interface Entry { identity: string; account: Account; workspace: Workspace; bridge: ModelBridge; models: Model[]; listedAt: number }

const MODEL_SCOPE = 'model.invoke'
const POLL_MS = 60_000
const CATALOG_TTL_MS = 5 * 60_000

function identityKey(account: Account): string {
  return JSON.stringify([account.id, account.server, account.user_id, account.kind])
}

/**
 * Route id for one account's workspace. It names both, so a Session that used
 * one account never silently continues under another.
 * @param accountId - CLI account id.
 * @param workspaceId - ApeMind workspace id.
 * @returns the LLM provider route.
 */
export function apemindRoute(accountId: string, workspaceId: string): string { return `apemind-${accountId}-${workspaceId}` }

/**
 * The workspaces whose models are offered: the CLI's current workspace when
 * one is selected, otherwise every active workspace the account can use.
 * Desktop has no workspace picker, so an account in several organizations
 * without a selected workspace sees one model group per workspace.
 */
function targetWorkspaces(account: Account): Workspace[] {
  const current = account.workspace_id?.trim()
  const known = account.workspaces ?? []
  if (current) return [known.find(item => item.id === current) ?? { id: current }]
  return known.filter(item => item.id.trim() && item.status === 'active' && (item.type === 'personal' || item.type === 'organization'))
}

/**
 * Serves the current CLI account's chat models through Host-owned
 * `apemind model serve` loopback bridges, one per offered workspace. Signing
 * out, switching accounts, or changing the current workspace withdraws or
 * replaces the routes.
 */
export class ApeMindModels extends Service {
  static inject = ['llm']
  private readonly cli = new CliProcess()
  private readonly entries = new Map<string, Entry>()
  private profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile> = new Map()
  private readonly keys = new WeakMap<ResolvedPiAiProviderProfile, string>()
  private registration: AdapterRegistrationHandle | undefined
  private pending: Promise<void> | undefined
  private disposed = false
  private status: ModelStatus = { state: 'pending', count: 0 }
  private readonly adapter: PiAiAdapter

  constructor(ctx: Context) {
    super(ctx, 'apemindModels')
    this.adapter = new PiAiAdapter({
      profiles: () => this.profiles,
      resolveApiKey: async (_provider, profile) => {
        const key = this.keys.get(profile)
        if (!key) throw new LlmError('请重新连接 ApeMind 模型。', 'MISSING_CREDENTIAL')
        return key
      },
      // No provider login flows and no ambient credential lookup: the only key
      // is the Host-private loopback capability of the running bridge.
      auth: {
        credentials: {
          read: async (provider) => {
            const profile = this.profiles.get(provider)
            const key = profile && this.keys.get(profile)
            return key ? { type: 'api_key', key } : undefined
          },
          list: async () => [...this.profiles.keys()].map(providerId => ({ providerId, type: 'api_key' as const })),
          modify: async () => { throw new Error('ApeMind credentials are managed by the ApeMind CLI') },
          delete: async () => {},
        },
        authContext: { env: async () => undefined, fileExists: async () => false },
      },
      resolveAttachments: () => ctx.get('attachments'),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
        attachments, hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath), ref,
      ),
    })
    void this.refresh()
    const timer = setInterval(() => { void this.refresh() }, POLL_MS)
    timer.unref()
    ctx.effect(() => () => {
      this.disposed = true
      clearInterval(timer)
      for (const entry of this.entries.values()) entry.bridge.stop()
      this.entries.clear()
    }, 'apemind-models: close CLI bridges')
  }

  /** @returns the current model availability, without any credential value. */
  state(): ModelStatus { return { ...this.status } }

  /**
   * Re-read the CLI account and update the offered models.
   * @param force - also refresh the model catalogs and queue behind a running refresh.
   * @returns resolves when the refresh finished.
   */
  refresh(force: boolean = false): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.pending && !force) return this.pending
    // Never rejects: callers fire and forget, and the Host exits on any unhandled rejection.
    const next = (this.pending ?? Promise.resolve()).then(() => this.disposed ? undefined : this.sync(force)).catch((error: unknown) => {
      if (this.disposed) return
      this.ctx.logger.warn(`apemind-models: refresh failed: ${error instanceof Error ? error.message : String(error)}`)
      try { this.withdraw({ state: 'unavailable', count: 0 }) } catch { /* Next refresh retries. */ }
    })
    this.pending = next
    void next.finally(() => { if (this.pending === next) this.pending = undefined })
    return next
  }

  private drop(workspaceId: string): void {
    this.entries.get(workspaceId)?.bridge.stop()
    this.entries.delete(workspaceId)
  }

  private withdraw(status: ModelStatus): void {
    for (const id of [...this.entries.keys()]) this.drop(id)
    this.status = status
    this.publish()
  }

  private publish(): void {
    if (this.disposed) return
    const configs: Record<string, PiAiProviderProfile> = {}
    for (const entry of this.entries.values()) {
      configs[apemindRoute(entry.account.id, entry.workspace.id)] = {
        displayName: entry.workspace.name ? `ApeMind · ${entry.workspace.name}` : 'ApeMind',
        api: 'openai-completions',
        baseURL: entry.bridge.baseURL,
        compat: { supportsStore: false, supportsDeveloperRole: false },
        defaultContextWindow: 32_768,
        defaultMaxTokens: 4_096,
        // Requests cannot outgrow the CLI bridge's 16 MiB body limit.
        maxRequestImageBytes: 8 * 1024 * 1024,
        models: entry.models.map(model => ({
          id: model.id,
          name: model.source.kind === 'organization' ? `${model.name} · ${model.source.name}` : model.name,
          ...model.context_window ? { contextWindow: model.context_window } : {},
          ...model.max_output_tokens ? { maxTokens: model.max_output_tokens } : {},
          input: model.supports_vision ? ['text', 'image'] : ['text'],
        })),
      }
    }
    const profiles = resolveProfiles(configs, 'deferred')
    for (const entry of this.entries.values()) {
      const profile = profiles.get(apemindRoute(entry.account.id, entry.workspace.id))
      if (profile) this.keys.set(profile, entry.bridge.apiKey)
    }
    this.profiles = profiles
    const routes = [...profiles.keys()]
    if (this.registration) this.registration.replace(routes)
    else if (routes.length) this.registration = this.ctx.llm.registerAdapter(routes, this.adapter)
  }

  private async sync(force: boolean): Promise<void> {
    const env = plaintextCliEnv()
    let status: Status
    try {
      status = await this.cli.run<Status>(['auth', 'status'], { env })
    } catch {
      // A local CLI/store failure cannot be repaired by keeping or borrowing an identity.
      this.withdraw({ state: 'unavailable', count: 0 })
      return
    }
    if (this.disposed) return
    const account = status.account
    if (!account || !status.logged_in) {
      this.withdraw({ state: account && status.credential_error ? 'authorization_required' : 'signed_out', count: 0 })
      return
    }
    if (account.kind === 'oauth' && !` ${account.scope ?? ''} `.includes(` ${MODEL_SCOPE} `)) {
      this.withdraw({ state: 'authorization_required', count: 0 })
      return
    }
    const identity = identityKey(account)
    if ([...this.entries.values()].some(entry => entry.identity !== identity)) this.withdraw({ state: 'pending', count: 0 })
    const targets = targetWorkspaces(account)
    const wanted = new Set(targets.map(item => item.id))
    for (const id of [...this.entries.keys()]) if (!wanted.has(id)) this.drop(id)
    if (targets.length === 0) { this.withdraw({ state: 'workspace_required', count: 0 }); return }
    let failed = false
    for (const workspace of targets) {
      const cached = this.entries.get(workspace.id)
      if (cached && !force && Date.now() - cached.listedAt < CATALOG_TTL_MS) {
        this.entries.set(workspace.id, { ...cached, account, workspace })
        continue
      }
      let models: Model[]
      try {
        const result = await this.cli.run<{ items: Model[] }>(
          ['model', 'list', '--account', account.id, '--workspace', workspace.id], { env },
        )
        models = result.items
      } catch (error) {
        const code = error instanceof CliError ? error.code : 'model_unavailable'
        if (REAUTHORIZE_CODES.has(code)) { this.withdraw({ state: 'authorization_required', count: 0 }); return }
        // A workspace this account cannot use offers nothing; a transient
        // failure keeps the cached catalog, since the server authorizes every call.
        if (code === 'permission_denied' || code.startsWith('workspace_')) this.drop(workspace.id)
        else failed ||= !cached
        continue
      }
      if (this.disposed) return
      if (models.length === 0) { this.drop(workspace.id); continue }
      // Reuse the bridge only if it is still the live one: it may have exited
      // (and been dropped) while the catalog was being listed.
      if (cached && this.entries.get(workspace.id)?.bridge === cached.bridge) {
        this.entries.set(workspace.id, { ...cached, account, workspace, models, listedAt: Date.now() })
        continue
      }
      let bridge: ModelBridge
      try {
        bridge = await startModelBridge(this.cli, account.id, workspace.id, env, () => {
          if (this.entries.get(workspace.id)?.bridge !== bridge) return
          this.drop(workspace.id)
          this.status = this.entries.size ? this.status : { state: 'unavailable', count: 0 }
          this.publish()
        })
      } catch (error) {
        const code = error instanceof CliError ? error.code : 'model_unavailable'
        if (REAUTHORIZE_CODES.has(code)) { this.withdraw({ state: 'authorization_required', count: 0 }); return }
        failed = true
        continue
      }
      if (this.disposed) { bridge.stop(); return }
      this.entries.set(workspace.id, { identity, account, workspace, bridge, models, listedAt: Date.now() })
    }
    const count = [...this.entries.values()].reduce((total, entry) => total + entry.models.length, 0)
    this.status = count ? { state: 'ready', count } : { state: failed ? 'unavailable' : 'empty', count: 0 }
    this.publish()
  }
}
