import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  ChatSyncInterval, ChatSyncKnowledgeBase, ChatSyncRun, ChatSyncState,
} from '@deepseek-ai/dsh-apemind-login/types'
import type { LoginLocaleKey } from './locales.ts'

type Translate = (key: LoginLocaleKey, vars?: Record<string, string | number>) => string
type RemoteResult<T> = { ok: true; value: T } | { ok: false; error: { code?: string; message: string; details?: unknown } }

/** The chat sync slice of `remote.apemindAuth`. */
export interface ChatSyncRemote {
  chatSyncState(): Promise<RemoteResult<ChatSyncState>>
  chatSyncKnowledgeBases(): Promise<RemoteResult<ChatSyncKnowledgeBase[]>>
  chatSyncEnable(knowledgeBase: string, workspace: string | null): Promise<RemoteResult<ChatSyncState>>
  chatSyncDisable(): Promise<RemoteResult<ChatSyncState>>
  chatSyncSetAgent(agent: string, enabled: boolean): Promise<RemoteResult<ChatSyncState>>
  chatSyncSetBackground(enabled: boolean): Promise<RemoteResult<ChatSyncState>>
  chatSyncSetInterval(interval: ChatSyncInterval): Promise<RemoteResult<ChatSyncState>>
  chatSyncRunNow(): Promise<RemoteResult<ChatSyncState>>
}

const INTERVALS: readonly ChatSyncInterval[] = ['15m', '30m', '1h', '2h', '6h', '12h', '24h']
const RUNNING_POLL_MS = 2_000

/** A knowledge base is identified by its workspace and id together. */
function optionValue(kb: { id: string; workspace: string | null }): string { return JSON.stringify([kb.workspace, kb.id]) }

function cliCode(error: unknown): string | undefined {
  const details = (error as { details?: unknown } | null)?.details
  const code = (details as { cliCode?: unknown } | null)?.cliCode
  return typeof code === 'string' ? code : undefined
}

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function RunStatus({ t, run, running, busyElsewhere }: { t: Translate; run: ChatSyncRun | null; running: boolean; busyElsewhere?: boolean }): ReactNode {
  if (running) return <p className="apemind-chat-sync-status" role="status">{t('chatSyncRunning')}</p>
  if (busyElsewhere) return <p className="apemind-chat-sync-status" role="status">{t('chatSyncBusyElsewhere')}</p>
  if (!run) return <p className="apemind-chat-sync-status apemind-muted" role="status">{t('chatSyncNever')}</p>
  const time = formatTime(run.at)
  if (!run.ok) {
    return <p className="apemind-chat-sync-status apemind-chat-sync-failed" role="status">
      {t('chatSyncLastFailed', { time, error: run.error ?? t('chatSyncUnknownError') })}
    </p>
  }
  const counts = run.uploaded !== undefined || run.updated !== undefined
    ? t('chatSyncCounts', { uploaded: run.uploaded ?? 0, updated: run.updated ?? 0 })
    : t('chatSyncTasks', { tasks: run.tasks ?? 0 })
  return <p className="apemind-chat-sync-status" role="status">{t('chatSyncLastOk', { time, counts })}</p>
}

/**
 * Settings › ApeMind: "Sync chats to knowledge base". Shown only signed in and
 * only when the bundled CLI supports `apemind setup`; every action goes to the
 * Host, which runs the CLI.
 */
export function ChatSyncPanel({ t, remote }: { t: Translate; remote: ChatSyncRemote }): ReactNode {
  const [state, setState] = useState<ChatSyncState | null>(null)
  const [bases, setBases] = useState<ChatSyncKnowledgeBase[] | null>(null)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    let cancelled = false
    Promise.resolve().then(() => remote.chatSyncState()).then(result => {
      if (!cancelled && result.ok) setState(result.value)
    }).catch(() => undefined)
    return () => { cancelled = true; alive.current = false }
  }, [remote])

  const supported = state?.supported === true
  useEffect(() => {
    if (!supported || bases) return
    let cancelled = false
    void remote.chatSyncKnowledgeBases().then(result => {
      if (cancelled) return
      if (result.ok) setBases(result.value)
      else { setBases([]); setError(t('chatSyncKnowledgeBasesError')) }
    }).catch(() => { if (!cancelled) setBases([]) })
    return () => { cancelled = true }
  }, [remote, supported, bases])

  useEffect(() => {
    if (state?.enabled && state.knowledgeBase) setSelected(optionValue({ id: state.knowledgeBase, workspace: state.workspace }))
  }, [state?.enabled, state?.knowledgeBase, state?.workspace])

  useEffect(() => {
    if (!state?.running) return
    const timer = window.setInterval(() => {
      void remote.chatSyncState().then(result => { if (alive.current && result.ok) setState(result.value) }).catch(() => undefined)
    }, RUNNING_POLL_MS)
    return () => window.clearInterval(timer)
  }, [remote, state?.running])

  if (!state?.supported) return null

  async function apply(operation: () => Promise<RemoteResult<ChatSyncState>>): Promise<void> {
    if (busy) return
    setBusy(true); setError('')
    try {
      const result = await operation()
      if (!alive.current) return
      if (result.ok) setState(result.value)
      else setError(cliCode(result.error) === 'no_sessions' ? t('chatSyncNoSessions') : result.error.message)
    } catch { if (alive.current) setError(t('chatSyncOperationError')) }
    finally { if (alive.current) setBusy(false) }
  }

  const choice = bases?.find(kb => optionValue(kb) === selected)
  const known = state.enabled && state.knowledgeBase && !bases?.some(kb => kb.id === state.knowledgeBase && kb.workspace === state.workspace)
  const multiWorkspace = new Set(bases?.map(kb => kb.workspace)).size > 1

  function enable(target: { id: string; workspace: string | null } | undefined): void {
    if (!target) { setError(t('chatSyncChooseKnowledgeBase')); return }
    void apply(() => remote.chatSyncEnable(target.id, target.workspace))
  }

  return <section className="apemind-method-panel apemind-chat-sync" aria-label={t('chatSyncTitle')}>
    <div className="apemind-method-heading">
      <span className="apemind-method-badge" aria-hidden="true">KB</span>
      <div><h3>{t('chatSyncTitle')}</h3><p className="apemind-muted">{t('chatSyncDescription')}</p></div>
    </div>
    <p className="apemind-chat-sync-warning" role="note"><span aria-hidden="true">⚠</span> {t('chatSyncSecretsWarning')}</p>
    <label>{t('chatSyncKnowledgeBase')}
      <select value={selected} disabled={busy || !bases} onChange={(event) => {
        setSelected(event.target.value)
        if (state.enabled) enable(bases?.find(kb => optionValue(kb) === event.target.value))
      }}>
        <option value="" disabled>{bases ? t('chatSyncChooseKnowledgeBase') : t('chatSyncLoadingKnowledgeBases')}</option>
        {known && <option value={optionValue({ id: state.knowledgeBase!, workspace: state.workspace })}>{state.knowledgeBase}</option>}
        {bases?.map(kb => <option key={optionValue(kb)} value={optionValue(kb)}>
          {multiWorkspace && kb.workspaceName ? `${kb.name} · ${kb.workspaceName}` : kb.name}
        </option>)}
      </select>
    </label>
    <label className="apemind-checkbox"><input type="checkbox" role="switch" checked={state.enabled} disabled={busy}
      onChange={(event) => {
        if (event.target.checked) enable(choice)
        else void apply(() => remote.chatSyncDisable())
      }} />{t('chatSyncEnable')}</label>
    {error && <div className="apemind-error" role="alert">{error}</div>}
    {/* With the switch off, still show whatever keeps syncing (a background job, another agent's task) so it can be turned off. */}
    {(state.enabled || state.background || state.agents.some(agent => agent.enabled)) && <>
      {state.enabled && <>
        <label>{t('chatSyncInterval')}
          <select value={state.interval} disabled={busy} onChange={(event) => {
            void apply(() => remote.chatSyncSetInterval(event.target.value as ChatSyncInterval))
          }}>
            {INTERVALS.map(value => <option key={value} value={value}>{t(`chatSyncEvery_${value}` as LoginLocaleKey)}</option>)}
          </select>
        </label>
        <div className="apemind-chat-sync-run">
          <RunStatus t={t} run={state.lastRun} running={state.running} busyElsewhere={state.busyElsewhere === true} />
          <button type="button" className="apemind-secondary" disabled={busy || state.running}
            onClick={() => { void apply(() => remote.chatSyncRunNow()) }}>{t('chatSyncNow')}</button>
        </div>
      </>}
      <label className="apemind-checkbox"><input type="checkbox" checked={state.background} disabled={busy}
        onChange={(event) => { void apply(() => remote.chatSyncSetBackground(event.target.checked)) }} />{t('chatSyncBackground')}</label>
      <p className="apemind-muted">{t('chatSyncBackgroundHint')}</p>
      {state.agents.length > 0 && <fieldset className="apemind-chat-sync-agents">
        <legend>{t('chatSyncOtherAgents')}</legend>
        <p className="apemind-muted">{t('chatSyncOtherAgentsHint')}</p>
        {state.agents.map(agent => <label key={agent.id} className="apemind-checkbox">
          <input type="checkbox" checked={agent.enabled} disabled={busy || (!agent.enabled && (!agent.supported || !state.enabled))}
            onChange={(event) => { void apply(() => remote.chatSyncSetAgent(agent.id, event.target.checked)) }} />
          {agent.name}{!agent.supported && <span className="apemind-muted"> · {t('chatSyncAgentUnsupported')}</span>}
        </label>)}
      </fieldset>}
    </>}
  </section>
}
