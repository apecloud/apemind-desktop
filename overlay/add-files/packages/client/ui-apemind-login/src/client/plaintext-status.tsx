/**
 * Plaintext HTTP connection status outside Settings (APEMIND-570/638).
 *
 * While the live ApeMind connection is plaintext HTTP, the sidebar foot shows
 * a small persistent "Plaintext connection" badge above Settings; clicking it
 * opens Settings › ApeMind for the details. The badge is deliberately low-key:
 * one sidebar row, never a banner over the content.
 */
import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { AccountState } from '@deepseek-ai/dsh-apemind-login/types'

type StateResult = { readonly ok: true; readonly value: AccountState } | { readonly ok: false }

/** Shared plaintext state for the sidebar badge, fed by Host reads and the settings page. */
export interface PlaintextStatus {
  /** Plaintext server of the live connection, or null for HTTPS, loopback, or signed out. */
  getSnapshot(): string | null
  subscribe(listener: () => void): () => void
  /** Publish a state the settings page already read, without another CLI call. */
  publish(state: Pick<AccountState, 'plaintextServer'>): void
  /** Re-read the Host state; a failed read keeps the last known value. */
  refresh(): Promise<void>
}

export function createPlaintextStatus(read: () => Promise<StateResult>): PlaintextStatus {
  let server: string | null = null
  // A newer publish or read supersedes a read still in flight.
  let generation = 0
  const listeners = new Set<() => void>()
  const set = (next: string | null): void => {
    if (next === server) return
    server = next
    for (const listener of [...listeners]) listener()
  }
  return {
    getSnapshot: () => server,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    publish: (state) => { generation++; set(state.plaintextServer ?? null) },
    refresh: async () => {
      const mine = ++generation
      try {
        const result = await read()
        if (mine === generation && result.ok) set(result.value.plaintextServer ?? null)
      } catch { /* keep the last known state */ }
    },
  }
}

function hostOf(server: string): string {
  try { return new URL(server).host } catch { return server }
}

export interface PlaintextBadgeInjected {
  readonly plaintext: PlaintextStatus
  /** Open Settings on the ApeMind section. */
  readonly openSettings: () => void
}

export type PlaintextBadgeProps = PropsRuntime<'sidebar.footer.action'>
  & PropsLocale<'settings.apemind'> & InjectFace<PlaintextBadgeInjected>

export function PlaintextBadge({ wide, t, plaintext, openSettings }: PlaintextBadgeProps): ReactNode {
  const server = useSyncExternalStore(plaintext.subscribe, plaintext.getSnapshot)
  if (!server) return null
  const detail = `${t('plaintextIndicator')} · ${server}`
  return <button
    type="button"
    className={wide ? 'apemind-plaintext-footer' : 'apemind-plaintext-footer apemind-plaintext-footer-rail'}
    title={`${detail}\n${t('plaintextOpenDetails')}`}
    aria-label={`${t('plaintextBadge')} · ${server}. ${t('plaintextOpenDetails')}`}
    data-apemind-plaintext=""
    onClick={openSettings}
  >
    <span aria-hidden="true">⚠</span>
    {wide && <span className="apemind-plaintext-footer-label">{t('plaintextBadge')}</span>}
    {wide && <span className="apemind-plaintext-footer-host">{hostOf(server)}</span>}
  </button>
}
