/**
 * ApeMind brand occupants that follow the connected server's branding (APEMIND-1187).
 *
 * The sidebar mark and name and the blank-home mark show the platform name and
 * compact logo the ApeMind server is configured with (`/admin/branding`, over
 * the deployment defaults). Signed out, or on a server that keeps the defaults,
 * they show the ApeMind mark and name. The rules mirror ApeMind Web: a custom
 * name without a compact logo shows its first two characters in place of the mark.
 */
import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { BrandingView } from '@deepseek-ai/dsh-apemind-login/types'
import { APEMIND_MARK_PATH, APEMIND_MARK_VIEWBOX } from './brand-mark.ts'

type BrandingResult = { readonly ok: true; readonly value: BrandingView | null } | { readonly ok: false }

/** Shared branding of the connected server, fed by Host reads. */
export interface BrandingStore {
  /** Branding of the connected server, or null for the ApeMind defaults. */
  getSnapshot(): BrandingView | null
  subscribe(listener: () => void): () => void
  /** Re-read the Host branding; a failed read keeps the last known value. */
  refresh(): Promise<void>
}

function sameBranding(a: BrandingView | null, b: BrandingView | null): boolean {
  return a === b || (a !== null && b !== null && a.server === b.server && a.title === b.title && a.mark === b.mark)
}

export function createBrandingStore(read: () => Promise<BrandingResult>): BrandingStore {
  let branding: BrandingView | null = null
  // A newer read supersedes one still in flight.
  let generation = 0
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => branding,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    refresh: async () => {
      const mine = ++generation
      try {
        const result = await read()
        if (mine !== generation || !result.ok || sameBranding(branding, result.value)) return
        branding = result.value
        for (const listener of [...listeners]) listener()
      } catch { /* keep the last known branding */ }
    },
  }
}

/** The first two characters of a custom platform name, as ApeMind Web shows them. */
export function brandInitials(title: string): string {
  return Array.from(title.trim()).slice(0, 2).join('')
}

export interface BrandingInjected {
  readonly branding: BrandingStore
}

function useBranding(store: BrandingStore): BrandingView | null {
  return useSyncExternalStore(store.subscribe, store.getSnapshot)
}

/**
 * The brand mark at a square edge: the server's compact logo, the initials of a
 * custom name, or the ApeMind mark in the surrounding text color.
 */
export function BrandMark({ size, branding }: { size: number, branding: BrandingView | null }): ReactNode {
  if (branding?.mark) {
    return <img className="apemind-brand-logo" src={branding.mark} alt="" aria-hidden="true" width={size} height={size} />
  }
  if (branding?.title) {
    return <span className="apemind-brand-initials" aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.42)) }}
    >{brandInitials(branding.title)}</span>
  }
  return <svg className="apemind-brand-mark" width={size} height={size} viewBox={APEMIND_MARK_VIEWBOX} aria-hidden="true">
    <path fill="currentColor" d={APEMIND_MARK_PATH} />
  </svg>
}

export type SidebarBrandMarkProps = PropsRuntime<'sidebar.brand.mark'> & InjectFace<BrandingInjected>
export type SidebarBrandNameProps = PropsRuntime<'sidebar.brand.name'> & PropsLocale<'settings.apemind'> & InjectFace<BrandingInjected>
export type HeroBrandMarkProps = PropsRuntime<'conversation.hero.brand.mark'> & InjectFace<BrandingInjected>

export function SidebarBrandMark({ size, branding }: SidebarBrandMarkProps): ReactNode {
  return <BrandMark size={size} branding={useBranding(branding)} />
}

export function HeroBrandMark({ size, branding }: HeroBrandMarkProps): ReactNode {
  return <BrandMark size={size} branding={useBranding(branding)} />
}

export function SidebarBrandName({ t, branding }: SidebarBrandNameProps): ReactNode {
  const name = useBranding(branding)?.title ?? t('brand')
  return <span className="apemind-brand-name" title={name}>{name}</span>
}
