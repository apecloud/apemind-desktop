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

/** Runtime marker keeps the public ./types export resolvable in webworker packs. */
export const APEMIND_LOGIN_TYPES = true
