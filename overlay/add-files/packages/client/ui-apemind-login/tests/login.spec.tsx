// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AccountState, ChatSyncState, OAuthAccountView } from '@deepseek-ai/dsh-apemind-login/types'
import { LoginSection } from '../src/client/index.tsx'
import type { LoginSectionProps } from '../src/client/index.tsx'
import { createPlaintextStatus, PlaintextBadge, type PlaintextBadgeProps, type PlaintextStatus } from '../src/client/plaintext-status.tsx'
import { en } from '../src/client/locales.ts'
import {
  BrandMark, brandInitials, createBrandingStore, SidebarBrandName, type SidebarBrandNameProps,
} from '../src/client/branding.tsx'

afterEach(cleanup)

function translate(key: keyof typeof en, vars?: Record<string, string | number>): string {
  let value = en[key] as string
  for (const [name, replacement] of Object.entries(vars ?? {})) value = value.replace(`{${name}}`, String(replacement))
  return value
}

function renderLogin(remote: unknown, plaintext?: PlaintextStatus): () => void {
  const props = {
    login: { remote: { apemindAuth: remote } },
    plaintext,
    t: translate,
  } as unknown as LoginSectionProps
  return render(<LoginSection {...props} />).unmount
}

function renderBadge(plaintext: PlaintextStatus, openSettings: () => void, wide = true): void {
  const props = { wide, plaintext, openSettings, t: translate } as unknown as PlaintextBadgeProps
  render(<PlaintextBadge {...props} />)
}

/** Host-side stand-in: acknowledgements live for one Host (app) session. */
function plaintextHost(state: AccountState) {
  const acknowledged = new Set<string>()
  return {
    state: vi.fn(async () => ({
      ok: true as const,
      value: { ...state, plaintextWarningPending: Boolean(state.plaintextServer) && !acknowledged.has(state.plaintextServer!) },
    })),
    acknowledgePlaintextWarning: vi.fn(async (server: string) => {
      acknowledged.add(server)
      return { ok: true as const, value: undefined }
    }),
  }
}

const account: OAuthAccountView = {
  id: 'oauth-a',
  origin: 'https://apemind.ai',
  username: 'Alice',
  userId: 'alice',
  verifiedAt: '2026-09-15T00:00:00Z',
}

const connected: AccountState = {
  activeId: null,
  connections: [],
  oauthConnections: [account],
  oauth: account,
  cliVersion: 'v0.7.42',
  credentialStatus: { connectionId: account.id, available: true, error: null, storage: 'system' },
}

it('keeps the signed-out screen focused on login and opening ApeMind Web', async () => {
  renderLogin({ state: vi.fn(async () => ({ ok: true as const, value: { activeId: null, connections: [] } })) })
  expect(await screen.findByRole('heading', { name: en.connectTitle })).toBeTruthy()
  expect(screen.getByRole('button', { name: en.browserSignIn })).toBeTruthy()
  expect(screen.getByRole('heading', { name: en.apiKeyTitle })).toBeTruthy()
  expect(screen.getByRole('button', { name: en.verifySignIn })).toBeTruthy()
  expect(screen.getByText(en.serverAddress)).toBeTruthy()
  expect(document.querySelectorAll('details')).toHaveLength(1)
  expect(screen.queryByText(/Advanced|高级连接/)).toBeNull()
  expect(screen.queryByRole('combobox')).toBeNull()
  const web = screen.getByRole('link', { name: new RegExp(en.openApeMind) })
  expect(web.getAttribute('href')).toBe('https://apemind.ai')
  expect(web.getAttribute('target')).toBe('_blank')
  expect(screen.queryByText(/knowledge|model|workspace/i)).toBeNull()
})

it('shows the signed-in account, Web shortcut, and sign out without account switching', async () => {
  const remote = {
    state: vi.fn(async () => ({ ok: true as const, value: connected })),
    oauthLogout: vi.fn(async () => ({ ok: true as const, value: undefined })),
  }
  renderLogin(remote)
  expect(await screen.findByRole('heading', { name: en.connected })).toBeTruthy()
  expect(screen.getByText('Alice')).toBeTruthy()
  expect(screen.getByRole('link', { name: new RegExp(en.openApeMind) }).getAttribute('href')).toBe('https://apemind.ai')
  expect(screen.queryByText(/knowledge|model|workspace/i)).toBeNull()

  expect(screen.queryByRole('button', { name: en.signInAgain })).toBeNull()
  expect(screen.queryByRole('combobox')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.signOut }))
  await waitFor(() => { expect(remote.oauthLogout).toHaveBeenCalledWith(account.id) })
})

it('shows ApeMind model availability and re-authorizes model use through browser sign-in', async () => {
  let models: AccountState['models'] = { state: 'authorization_required', count: 0 }
  const remote = {
    state: vi.fn(async () => ({ ok: true as const, value: { ...connected, models } })),
    startBrowserLogin: vi.fn(async () => {
      models = { state: 'ready', count: 2 }
      return { ok: true as const, value: account }
    }),
  }
  renderLogin(remote)
  expect(await screen.findByText(en.modelsAuthorizationRequired)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.modelsAuthorize }))
  await waitFor(() => { expect(remote.startBrowserLogin).toHaveBeenCalledWith(account.origin, account.id) })
  expect(await screen.findByText(en.modelsReady)).toBeTruthy()
  expect(screen.queryByRole('button', { name: en.modelsAuthorize })).toBeNull()
})

it('presents an API key connection as a connected account without account switching', async () => {
  const key = {
    id: 'key-a', origin: 'https://apemind.ai', userId: 'alice', username: 'Alice', verifiedAt: account.verifiedAt,
  }
  const state: AccountState = {
    activeId: key.id,
    connections: [key],
    credentialStatus: { connectionId: key.id, available: true, error: null, storage: 'encrypted-file' },
  }
  const remote = {
    state: vi.fn(async () => ({ ok: true as const, value: state })),
    disconnect: vi.fn(async () => ({ ok: true as const, value: { activeId: null, connections: [] } })),
  }
  renderLogin(remote)
  expect(await screen.findByRole('heading', { name: en.connected })).toBeTruthy()
  expect(screen.getByRole('link', { name: new RegExp(en.openApeMind) }).getAttribute('href')).toBe('https://apemind.ai')
  expect(screen.getByRole('button', { name: en.signOut })).toBeTruthy()
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByText(/knowledge|model|workspace/i)).toBeNull()
})

it('keeps an unreadable connection selected and offers recovery without exposing data controls', async () => {
  const state: AccountState = {
    activeId: null,
    connections: [],
    oauthConnections: [account],
    credentialStatus: { connectionId: account.id, available: false, error: 'credential_unavailable', storage: 'system' },
  }
  const remote = {
    state: vi.fn(async () => ({ ok: true as const, value: state })),
  }
  renderLogin(remote)
  expect(await screen.findByRole('heading', { name: en.credentialUnavailableTitle })).toBeTruthy()
  expect(screen.getByText(en.credentialUnavailableDescription)).toBeTruthy()
  expect(screen.getByRole('link', { name: new RegExp(en.openApeMind) })).toBeTruthy()
  expect(screen.getByRole('button', { name: en.signOut })).toBeTruthy()
  expect(screen.queryByText(/knowledge|model|workspace/i)).toBeNull()
})

it('reauthenticates a saved connection and explains an account conflict', async () => {
  let state: AccountState = {
    activeId: null,
    connections: [],
    oauthConnections: [account],
    credentialStatus: { connectionId: account.id, available: false, error: 'reauthentication_required', storage: 'system' },
  }
  let attempts = 0
  const remote = {
    state: vi.fn(async () => ({ ok: true as const, value: state })),
    startBrowserLogin: vi.fn(async (_origin: string, connectionId?: string) => {
      attempts += 1
      if (connectionId && attempts === 1) return {
        ok: false as const,
        error: { code: 'gateway/bad-request', message: 'conflict', details: { cliCode: 'identity_changed' } },
      }
      state = connected
      return { ok: true as const, value: account }
    }),
  }
  renderLogin(remote)
  fireEvent.click(await screen.findByRole('button', { name: en.signInAgain }))
  await waitFor(() => { expect(screen.getByRole('heading', { name: en.accountConflictTitle })).toBeTruthy() })
  expect(screen.getAllByRole('button', { name: en.signInAgain })).toHaveLength(1)
  expect(screen.queryByRole('button', { name: /switch account/i })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.signInAgain }))
  await waitFor(() => {
    expect(remote.startBrowserLogin).toHaveBeenLastCalledWith(account.origin, account.id)
    expect(screen.getByRole('heading', { name: en.connected })).toBeTruthy()
  })
})

it('opens the active device authorization through the Host', async () => {
  let state: AccountState = { activeId: null, connections: [], browserLoginPending: true, loginProgress: {
    type: 'device_code', userCode: 'TEST-CODE',
    verificationUriComplete: 'https://apemind.ai/api/v2/oauth/device/verify?user_code=TEST-CODE',
  } }
  const remote = {
    state: vi.fn(async () => ({ ok: true as const, value: state })),
    openDevicePage: vi.fn(async () => ({ ok: true as const, value: undefined })),
    cancelBrowserLogin: vi.fn(async () => {
      state = { activeId: null, connections: [], browserLoginPending: false }
      return { ok: true as const, value: undefined }
    }),
  }
  renderLogin(remote)
  expect(await screen.findByRole('heading', { name: en.deviceWaitingTitle })).toBeTruthy()
  expect(screen.getByText('TEST-CODE').tagName).toBe('CODE')
  fireEvent.click(screen.getByRole('button', { name: en.openDevicePage }))
  await waitFor(() => { expect(remote.openDevicePage).toHaveBeenCalledWith() })
  fireEvent.click(screen.getByRole('button', { name: en.cancelSignIn }))
  await waitFor(() => { expect(remote.cancelBrowserLogin).toHaveBeenCalledWith() })
})

it('offers a copyable address when opening the device page fails', async () => {
  const address = 'https://apemind.ai/api/v2/oauth/device/verify'
  const remote = {
    state: vi.fn(async () => ({ ok: true as const, value: {
      activeId: null, connections: [], browserLoginPending: true,
      loginProgress: { type: 'device_code', userCode: 'TEST-CODE', verificationUri: address },
    } })),
    openDevicePage: vi.fn().mockRejectedValueOnce(new Error('private-process-diagnostic')).mockResolvedValue({ ok: true, value: undefined }),
  }
  renderLogin(remote)
  fireEvent.click(await screen.findByRole('button', { name: en.openDevicePage }))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', en.openDevicePageError)
  expect(screen.getByLabelText<HTMLInputElement>(en.authorizationAddress).value).toBe(address)
  expect(screen.queryByText('private-process-diagnostic')).toBeNull()
})

const plaintextAccount: OAuthAccountView = { ...account, origin: 'http://10.20.30.40:8000' }
const plaintextConnected: AccountState = {
  activeId: null,
  connections: [],
  oauthConnections: [plaintextAccount],
  oauth: plaintextAccount,
  cliVersion: 'v0.7.59',
  credentialStatus: { connectionId: plaintextAccount.id, available: true, error: null, storage: 'system' },
  plaintextServer: 'http://10.20.30.40:8000',
}

it('shows the plaintext warning once per session and keeps the plaintext indicator on the connected account', async () => {
  const host = plaintextHost(plaintextConnected)
  const unmount = renderLogin(host)
  expect(await screen.findByRole('alertdialog', { name: en.plaintextWarningTitle })).toBeTruthy()
  expect(screen.getByText(en.plaintextBadge)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.plaintextWarningConfirm }))
  await waitFor(() => { expect(screen.queryByRole('alertdialog', { name: en.plaintextWarningTitle })).toBeNull() })
  expect(host.acknowledgePlaintextWarning).toHaveBeenCalledWith('http://10.20.30.40:8000')
  // The persistent indicator stays after dismissing the prominent warning.
  expect(screen.getByText(en.plaintextBadge)).toBeTruthy()
  expect(document.querySelector('.apemind-plaintext-strip')).toBeTruthy()

  // Leaving and reopening Settings in the same session does not warn again.
  unmount()
  renderLogin(host)
  expect(await screen.findByRole('heading', { name: en.connected })).toBeTruthy()
  expect(screen.queryByRole('alertdialog', { name: en.plaintextWarningTitle })).toBeNull()
  expect(document.querySelector('.apemind-plaintext-strip')).toBeTruthy()
  cleanup()

  // A new app session (fresh Host) warns once again for the same server.
  renderLogin(plaintextHost(plaintextConnected))
  expect(await screen.findByRole('alertdialog', { name: en.plaintextWarningTitle })).toBeTruthy()
})

it('publishes the plaintext connection to the main-window badge and opens ApeMind settings from it', async () => {
  const plaintext = createPlaintextStatus(async () => ({ ok: true as const, value: { activeId: null, connections: [] } }))
  const openSettings = vi.fn()
  renderBadge(plaintext, openSettings)
  expect(screen.queryByText(en.plaintextBadge)).toBeNull()

  renderLogin(plaintextHost(plaintextConnected), plaintext)
  const badge = await waitFor(() => {
    const element = document.querySelector<HTMLButtonElement>('[data-apemind-plaintext]')
    expect(element).toBeTruthy()
    return element!
  })
  expect(badge.textContent).toContain(en.plaintextBadge)
  expect(badge.textContent).toContain('10.20.30.40:8000')
  fireEvent.click(badge)
  expect(openSettings).toHaveBeenCalledTimes(1)

  // Switching to an HTTPS connection removes the badge.
  act(() => { plaintext.publish({ plaintextServer: null }) })
  expect(document.querySelector('[data-apemind-plaintext]')).toBeNull()
})

it('keeps the badge compact in the collapsed sidebar rail', () => {
  const plaintext = createPlaintextStatus(async () => ({ ok: false as const }))
  plaintext.publish({ plaintextServer: 'http://10.20.30.40:8000' })
  renderBadge(plaintext, vi.fn(), false)
  const badge = screen.getByRole('button', { name: new RegExp(en.plaintextBadge) })
  expect(badge.className).toContain('apemind-plaintext-footer-rail')
  expect(badge.textContent).toBe('⚠')
})

it('refreshes the badge from the Host and ignores reads superseded by a newer publish', async () => {
  let resolveRead: (value: { ok: true; value: AccountState }) => void = () => undefined
  const plaintext = createPlaintextStatus(() => new Promise(resolve => { resolveRead = resolve }))
  const listener = vi.fn()
  plaintext.subscribe(listener)
  const stale = plaintext.refresh()
  plaintext.publish({ plaintextServer: 'http://10.20.30.40:8000' })
  resolveRead({ ok: true, value: { activeId: null, connections: [], plaintextServer: null } })
  await stale
  expect(plaintext.getSnapshot()).toBe('http://10.20.30.40:8000')
  const fresh = plaintext.refresh()
  resolveRead({ ok: true, value: { activeId: null, connections: [], plaintextServer: null } })
  await fresh
  expect(plaintext.getSnapshot()).toBeNull()
  expect(listener).toHaveBeenCalledTimes(2)
})

it('never marks loopback HTTP connections as plaintext', async () => {
  const loopback: OAuthAccountView = { ...account, origin: 'http://127.0.0.1:8000' }
  const state: AccountState = {
    activeId: null,
    connections: [],
    oauthConnections: [loopback],
    oauth: loopback,
    plaintextServer: null,
  }
  renderLogin({ state: vi.fn(async () => ({ ok: true as const, value: state })) })
  expect(await screen.findByRole('heading', { name: en.connected })).toBeTruthy()
  expect(screen.queryByText(en.plaintextBadge)).toBeNull()
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('turns the CLI invalid_server rejection into the explicit plaintext approval flow', async () => {
  let state: AccountState = { activeId: null, connections: [] }
  const origin = 'http://10.20.30.40:8000'
  let approved = false
  const remote = {
    state: vi.fn(async () => ({ ok: true as const, value: state })),
    approvePlaintextServer: vi.fn(async (server: string) => {
      expect(server).toBe(origin)
      approved = true
      return { ok: true as const, value: undefined }
    }),
    connect: vi.fn(async () => {
      if (!approved) return {
        ok: false as const,
        error: { code: 'gateway/bad-request', message: '远程 ApeMind 服务必须使用 HTTPS。', details: { cliCode: 'invalid_server', exitCode: 2 } },
      }
      const connectedAccount = { id: 'key-a', origin, userId: 'alice', username: 'Alice', verifiedAt: account.verifiedAt }
      state = {
        activeId: connectedAccount.id,
        connections: [connectedAccount],
        plaintextServer: origin,
      }
      return { ok: true as const, value: state }
    }),
  }
  renderLogin(remote)
  fireEvent.click(await screen.findByText(en.serverAddress))
  const input = screen.getByLabelText(en.server)
  fireEvent.change(input, { target: { value: origin } })
  fireEvent.change(screen.getByPlaceholderText(en.keyPlaceholder), { target: { value: 'a-test-key' } })
  fireEvent.click(screen.getByRole('button', { name: en.verifySignIn }))
  expect(await screen.findByRole('alertdialog', { name: en.plaintextApprovalTitle })).toBeTruthy()
  expect(screen.queryByText('远程 ApeMind 服务必须使用 HTTPS。')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.plaintextApprove }))
  await waitFor(() => { expect(remote.approvePlaintextServer).toHaveBeenCalledWith(origin) })
})

const brandingServer = 'https://kb.example.com'
const logo = 'data:image/png;base64,iVBORw0KGgo='

it('shows the ApeMind mark and name until the server branding arrives, then follows it', async () => {
  let value: { server: string, title: string | null, mark: string | null } | null = null
  const store = createBrandingStore(async () => ({ ok: true as const, value }))
  const nameProps = { branding: store, t: translate } as unknown as SidebarBrandNameProps
  render(<SidebarBrandName {...nameProps} />)
  expect(screen.getByText(en.brand)).toBeTruthy()

  value = { server: brandingServer, title: 'Acme AI', mark: null }
  await act(async () => { await store.refresh() })
  expect(screen.getByText('Acme AI')).toBeTruthy()

  // A failed read keeps the last branding; signing out returns to ApeMind.
  const failing = createBrandingStore(async () => ({ ok: false as const }))
  await failing.refresh()
  expect(failing.getSnapshot()).toBeNull()
  value = null
  await act(async () => { await store.refresh() })
  expect(screen.getByText(en.brand)).toBeTruthy()
})

it('renders the server compact logo, the initials of a custom name, or the ApeMind mark', () => {
  const { container, rerender } = render(<BrandMark size={24} branding={{ server: brandingServer, title: 'Acme AI', mark: logo }} />)
  expect(container.querySelector('img')?.getAttribute('src')).toBe(logo)
  rerender(<BrandMark size={24} branding={{ server: brandingServer, title: 'Acme AI', mark: null }} />)
  expect(container.textContent).toBe('Ac')
  rerender(<BrandMark size={24} branding={null} />)
  expect(container.querySelector('svg path')).toBeTruthy()
  expect(brandInitials(' 知识引擎 ')).toBe('知识')
})

it('ignores a branding read superseded by a newer one', async () => {
  const resolvers: ((value: { ok: true, value: { server: string, title: string | null, mark: string | null } }) => void)[] = []
  const store = createBrandingStore(() => new Promise(resolve => { resolvers.push(resolve) }))
  const first = store.refresh()
  const second = store.refresh()
  resolvers[1]!({ ok: true, value: { server: brandingServer, title: 'Newer', mark: null } })
  await second
  resolvers[0]!({ ok: true, value: { server: brandingServer, title: 'Older', mark: null } })
  await first
  expect(store.getSnapshot()?.title).toBe('Newer')
})

it('titles the ApeMind settings section with the server branding', async () => {
  const state: AccountState = { activeId: null, connections: [] }
  const remote = { state: vi.fn(async () => ({ ok: true as const, value: state })) }
  const store = createBrandingStore(async () => ({ ok: true as const, value: { server: brandingServer, title: 'Acme AI', mark: logo } }))
  await store.refresh()
  const props = {
    login: { remote: { apemindAuth: remote } }, branding: store, t: translate,
  } as unknown as LoginSectionProps
  render(<LoginSection {...props} />)
  expect(await screen.findByRole('heading', { name: 'Acme AI' })).toBeTruthy()
})

// ── Sync chats to knowledge base (APEMIND-1210) ─────────────────────────

const syncOff: ChatSyncState = {
  supported: true, enabled: false, knowledgeBase: null, workspace: null, interval: '1h',
  background: false, backgroundInterval: null, running: false, lastRun: null,
  agents: [{ id: 'claude-code', name: 'Claude Code', detected: true, supported: true, enabled: false }],
}
const syncBases = [
  { id: 'kb-1', name: 'Agent logs', workspace: 'org-a', workspaceName: 'Team A' },
  { id: 'kb-2', name: 'Notes', workspace: 'org-b', workspaceName: 'Team B' },
]

function syncRemote<T extends Record<string, unknown>>(sync: ChatSyncState, extra: T = {} as T) {
  return {
    state: vi.fn(async () => ({ ok: true as const, value: connected })),
    chatSyncState: vi.fn(async () => ({ ok: true as const, value: sync })),
    chatSyncKnowledgeBases: vi.fn(async () => ({ ok: true as const, value: syncBases })),
    ...extra,
  }
}

it('hides chat sync while signed out', async () => {
  const remote = { ...syncRemote(syncOff), state: vi.fn(async () => ({ ok: true as const, value: { activeId: null, connections: [] } })) }
  renderLogin(remote)
  expect(await screen.findByRole('heading', { name: en.connectTitle })).toBeTruthy()
  expect(screen.queryByText(en.chatSyncTitle)).toBeNull()
  expect(remote.chatSyncState).not.toHaveBeenCalled()
})

it('hides chat sync when the bundled CLI does not support it', async () => {
  const remote = syncRemote({ ...syncOff, supported: false, agents: [] })
  renderLogin(remote)
  expect(await screen.findByRole('heading', { name: en.connected })).toBeTruthy()
  await waitFor(() => { expect(remote.chatSyncState).toHaveBeenCalled() })
  expect(screen.queryByText(en.chatSyncTitle)).toBeNull()
  expect(remote.chatSyncKnowledgeBases).not.toHaveBeenCalled()
})

it('turns chat sync on for the chosen knowledge base and warns about secrets', async () => {
  const enabled: ChatSyncState = { ...syncOff, enabled: true, knowledgeBase: 'kb-2', workspace: 'org-b', running: true }
  const remote = syncRemote(syncOff, {
    chatSyncEnable: vi.fn(async () => ({ ok: true as const, value: enabled })),
  })
  renderLogin(remote)
  expect(await screen.findByRole('heading', { name: en.chatSyncTitle })).toBeTruthy()
  expect(screen.getByText(en.chatSyncSecretsWarning)).toBeTruthy()
  const picker = screen.getByRole('combobox', { name: en.chatSyncKnowledgeBase })
  await waitFor(() => { expect(screen.getByRole('option', { name: 'Notes · Team B' })).toBeTruthy() })
  fireEvent.change(picker, { target: { value: JSON.stringify(['org-b', 'kb-2']) } })
  fireEvent.click(screen.getByRole('switch', { name: en.chatSyncEnable }))
  await waitFor(() => { expect(remote.chatSyncEnable).toHaveBeenCalledWith('kb-2', 'org-b') })
  expect(await screen.findByText(en.chatSyncRunning)).toBeTruthy()
  expect(screen.getByRole('checkbox', { name: en.chatSyncBackground })).toBeTruthy()
  expect(screen.getByRole('checkbox', { name: 'Claude Code' })).toBeTruthy()
})

it('asks for a knowledge base before turning on and shows setup failures', async () => {
  const remote = syncRemote(syncOff, {
    chatSyncEnable: vi.fn(async () => ({
      ok: false as const, error: { code: 'gateway/bad-request', message: 'raw', details: { cliCode: 'no_sessions' } },
    })),
  })
  renderLogin(remote)
  const toggle = await screen.findByRole('switch', { name: en.chatSyncEnable })
  fireEvent.click(toggle)
  expect((await screen.findByRole('alert')).textContent).toBe(en.chatSyncChooseKnowledgeBase)
  expect(remote.chatSyncEnable).not.toHaveBeenCalled()
  await waitFor(() => { expect(screen.getByRole('option', { name: 'Agent logs · Team A' })).toBeTruthy() })
  fireEvent.change(screen.getByRole('combobox', { name: en.chatSyncKnowledgeBase }), { target: { value: JSON.stringify(['org-a', 'kb-1']) } })
  fireEvent.click(toggle)
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en.chatSyncNoSessions) })
})

it('shows the last failed run in the status and syncs now on request', async () => {
  const failed: ChatSyncState = {
    ...syncOff, enabled: true, knowledgeBase: 'kb-1', workspace: 'org-a',
    lastRun: { at: '2026-12-17T08:00:00Z', ok: false, trigger: 'auto', error: '网络不可用', errorCode: 'network_unavailable' },
  }
  const remote = syncRemote(failed, {
    chatSyncRunNow: vi.fn(async () => ({ ok: true as const, value: { ...failed, running: true } })),
    chatSyncSetAgent: vi.fn(async () => ({ ok: true as const, value: failed })),
  })
  renderLogin(remote)
  expect(await screen.findByText(/网络不可用/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.chatSyncNow }))
  await waitFor(() => { expect(remote.chatSyncRunNow).toHaveBeenCalled() })
  expect(await screen.findByText(en.chatSyncRunning)).toBeTruthy()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Claude Code' }))
  await waitFor(() => { expect(remote.chatSyncSetAgent).toHaveBeenCalledWith('claude-code', true) })
})

it('keeps what still syncs visible after turning chat sync off, so it can be turned off too', async () => {
  const leftover: ChatSyncState = { ...syncOff, background: true, backgroundInterval: '1h' }
  const remote = syncRemote(leftover, {
    chatSyncSetBackground: vi.fn(async () => ({ ok: true as const, value: syncOff })),
  })
  renderLogin(remote)
  const background = await screen.findByRole('checkbox', { name: en.chatSyncBackground })
  expect(screen.queryByRole('button', { name: en.chatSyncNow })).toBeNull()
  // Adding another agent needs Desktop sync on first.
  expect((screen.getByRole('checkbox', { name: 'Claude Code' }) as HTMLInputElement).disabled).toBe(true)
  fireEvent.click(background)
  await waitFor(() => { expect(remote.chatSyncSetBackground).toHaveBeenCalledWith(false) })
  await waitFor(() => { expect(screen.queryByRole('checkbox', { name: en.chatSyncBackground })).toBeNull() })
})
