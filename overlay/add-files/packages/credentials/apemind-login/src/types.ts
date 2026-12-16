/** Public account projections. Credential values and workspace data never cross the Remote boundary. */
export interface AccountView {
  id: string
  origin: string
  userId: string
  username: string
  verifiedAt: string
}

export interface AccountState {
  activeId: string | null
  connections: AccountView[]
  oauthConnections?: OAuthAccountView[]
  oauth?: OAuthAccountView | null
  cliVersion?: string | null
  credentialStatus?: CredentialStatus | null
  browserLoginPending?: boolean
  loginProgress?: LoginProgress | null
  /**
   * The saved connection's plaintext HTTP server address, or null when the
   * connection uses HTTPS (or loopback). The settings UI keeps the plaintext
   * warning visible for as long as this is set.
   */
  plaintextServer?: string | null
  /**
   * Whether the one-time plaintext risk warning is still due for
   * `plaintextServer` in this app session. The Host remembers each
   * acknowledged server in memory only, so a restart shows it once again.
   */
  plaintextWarningPending?: boolean
  /** Whether the current account's ApeMind chat models are offered in the model selector. */
  models?: ModelStatus
}

/**
 * Availability of the current account's ApeMind chat models. `authorization_required`
 * means the account must sign in again to grant model use.
 */
export interface ModelStatus {
  state: 'pending' | 'ready' | 'empty' | 'signed_out' | 'authorization_required' | 'workspace_required' | 'unavailable'
  count: number
}

export interface CredentialStatus {
  connectionId: string
  available: boolean
  error: 'credential_unavailable' | 'reauthentication_required' | null
  storage: 'system' | 'encrypted-file' | null
}

export interface LoginProgress {
  type: 'browser_opened' | 'device_code' | 'device_fallback'
  verificationUri?: string
  verificationUriComplete?: string
  userCode?: string
  reason?: string
}

export interface OAuthAccountView {
  id: string
  origin: string
  userId: string
  username: string
  verifiedAt: string
}

/**
 * Public branding of the connected ApeMind server: the deployment defaults in
 * `/settings.js` overridden by the administrator's saved `/api/v2/branding`.
 */
export interface BrandingView {
  /** The server the branding belongs to. */
  server: string
  /** Custom platform name, or null when the server keeps the ApeMind default. */
  title: string | null
  /** Compact logo as a data URI, or null when the server keeps the ApeMind mark. */
  mark: string | null
}

/** Sync interval offered in Settings; each one the CLI scheduler accepts. */
export type ChatSyncInterval = '15m' | '30m' | '1h' | '2h' | '6h' | '12h' | '24h'

/** Another coding agent on this computer whose chats can sync into the same knowledge base. */
export interface ChatSyncAgent {
  id: string
  name: string
  detected: boolean
  /** Whether the CLI can sync this agent's chat logs. */
  supported: boolean
  /** Whether a sync task for it is saved. */
  enabled: boolean
  note?: string
}

/** One sync run: Desktop's own (auto/manual) or the last one the CLI recorded (scheduled). */
export interface ChatSyncRun {
  at: string
  ok: boolean
  trigger: 'auto' | 'manual' | 'scheduled'
  tasks?: number
  uploaded?: number
  updated?: number
  failed?: number
  failedTasks?: string[]
  error: string | null
  errorCode: string | null
}

/** Settings view of "Sync chats to knowledge base". `supported: false` hides the area. */
export interface ChatSyncState {
  supported: boolean
  enabled: boolean
  knowledgeBase: string | null
  workspace: string | null
  interval: ChatSyncInterval
  /** Whether the OS scheduled job is installed (syncs while Desktop is closed). */
  background: boolean
  backgroundInterval: string | null
  running: boolean
  /** The last Desktop run just found a scheduled run already uploading. */
  busyElsewhere?: boolean
  lastRun: ChatSyncRun | null
  agents: ChatSyncAgent[]
}

export interface ChatSyncKnowledgeBase {
  id: string
  name: string
  /** Workspace the knowledge base belongs to; null for an API key account (its only workspace). */
  workspace: string | null
  workspaceName: string | null
}

/** Runtime marker keeps the public ./types export resolvable in webworker packs. */
export const APEMIND_LOGIN_TYPES = true
