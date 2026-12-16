import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CliError, type CliProcess } from './cli-process.ts'
import type {
  ChatSyncAgent, ChatSyncInterval, ChatSyncKnowledgeBase, ChatSyncRun, ChatSyncState,
} from './types.ts'

/** The push task `apemind setup apemind-desktop` saves for Desktop's own chats. */
export const DESKTOP_AGENT = 'apemind-desktop'
/** Intervals offered in Settings; each is one the CLI scheduler accepts. */
export const CHAT_SYNC_INTERVALS: readonly ChatSyncInterval[] = ['15m', '30m', '1h', '2h', '6h', '12h', '24h']
const DEFAULT_INTERVAL: ChatSyncInterval = '1h'
/** Wait this long after a Turn ends, so a busy conversation syncs once, not after every reply. */
const DEBOUNCE_MS = 3 * 60_000
/** A run uploads files; give it far longer than an interactive command. */
const RUN_TIMEOUT_MS = 30 * 60_000

const INTERVAL_MS: Record<ChatSyncInterval, number> = {
  '15m': 15 * 60_000, '30m': 30 * 60_000, '1h': 3_600_000, '2h': 7_200_000,
  '6h': 21_600_000, '12h': 43_200_000, '24h': 86_400_000,
}

interface SetupListRow {
  harness: string
  name: string
  detected: boolean
  sync: 'supported' | 'unsupported'
  task?: string
  note?: string
}
interface SetupList { harnesses: SetupListRow[]; schedule_installed: boolean }
interface SetupStep { status: string; note?: string }
interface SetupResult { harnesses: { harness: string; sync?: SetupStep }[] }
interface PushTask { name: string; knowledge_base: string; workspace?: string }
interface PushTaskList { tasks: PushTask[] | null }
interface ScheduleStatus {
  installed: boolean
  interval?: string
  log_file?: string
  last_run?: { finished_at: string; ok: boolean; tasks: number; failed?: string[]; error?: string }
}
interface PushSummary { uploaded?: number; updated?: number; failed?: number }
interface PushTaskRun { tasks: { name: string; result?: { summary?: PushSummary }; error?: { code: string; message: string } }[] }
interface KnowledgeBaseItem { id?: unknown; name?: unknown; title?: unknown }
interface AuthStatus { logged_in: boolean; account: { kind: string; workspace_id?: string } | null }

export interface ChatSyncOptions {
  /** Environment for every CLI call (the Desktop-approved plaintext hosts). */
  env?: () => Record<string, string>
  /** Where Desktop keeps its own chat sync preferences (the interval). */
  preferencesFile?: string
  debounceMs?: number
  /** Report a failure that must not reach the conversation. */
  warn?: (message: string) => void
}

function defaultPreferencesFile(): string {
  const home = process.env.APEMIND_CONFIG_DIR
    ?? (process.platform === 'win32'
      ? join(process.env.APPDATA ?? join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming'), 'apemind')
      : join(process.env.HOME ?? '.', '.config', 'apemind'))
  return join(home, 'desktop-chat-sync.json')
}

function isInterval(value: unknown): value is ChatSyncInterval {
  return typeof value === 'string' && (CHAT_SYNC_INTERVALS as readonly string[]).includes(value)
}

function failure(code: string, message: string): CliError { return new CliError(code, message, 2) }

/**
 * Desktop's chat-to-knowledge-base sync, built only on the bundled CLI:
 * `apemind setup` saves the push tasks, `kb push-task run` uploads, and
 * `kb push-task schedule` installs the OS scheduler for when Desktop is closed.
 * While Desktop runs it syncs a few minutes after a Turn ends and on the
 * chosen interval, one run at a time. A failed run never throws into the
 * conversation; it is kept for the Settings status.
 */
export class ChatSync {
  private supportedCache: boolean | undefined
  /** When a run last found the scheduled job already uploading (CLI `conflict`). */
  private busyElsewhereAt = 0
  private enabled = false
  private running: Promise<void> | undefined
  private lastRun: ChatSyncRun | null = null
  private debounce: ReturnType<typeof setTimeout> | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private queue: Promise<unknown> = Promise.resolve()
  private disposed = false
  private readonly preferencesFile: string
  private readonly debounceMs: number

  constructor(private readonly cli: CliProcess, private readonly options: ChatSyncOptions = {}) {
    this.preferencesFile = options.preferencesFile ?? defaultPreferencesFile()
    this.debounceMs = options.debounceMs ?? DEBOUNCE_MS
  }

  private call<T>(args: string[], timeoutMs?: number): Promise<T> {
    return this.cli.run<T>(args, { env: this.options.env?.() ?? {}, ...timeoutMs ? { timeoutMs } : {} })
  }

  /** Serialize changes to the saved tasks, so two clicks cannot interleave remove and add. */
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation, operation)
    this.queue = next.catch(() => undefined)
    return next
  }

  /** The interval Desktop syncs on while it runs (and installs the background job with). */
  interval(): ChatSyncInterval {
    try {
      const value = (JSON.parse(readFileSync(this.preferencesFile, 'utf8')) as { interval?: unknown }).interval
      if (isInterval(value)) return value
    } catch { /* No preference yet. */ }
    return DEFAULT_INTERVAL
  }

  private saveInterval(interval: ChatSyncInterval): void {
    mkdirSync(dirname(this.preferencesFile), { recursive: true })
    writeFileSync(this.preferencesFile, JSON.stringify({ interval }, null, 2) + '\n', { mode: 0o600 })
  }

  /**
   * Whether the bundled CLI has `apemind setup` and `kb push-task schedule`.
   * Older CLIs (v0.7.62 and earlier) reject `setup list`; Settings then hides
   * the whole area. A CLI answer (supported or a structured rejection) is
   * remembered for the Host's lifetime; a timeout or a process that could not
   * start (e.g. blocked once by antivirus) is asked again next time.
   */
  async supported(): Promise<boolean> {
    if (this.supportedCache !== undefined) return this.supportedCache
    try {
      const list = await this.call<SetupList>(['setup', 'list'])
      this.supportedCache = Array.isArray(list?.harnesses)
    } catch (error) {
      const code = error instanceof CliError ? error.code : 'local_failure'
      if (code === 'timeout' || code === 'cli_unavailable' || code === 'cancelled') return false
      this.supportedCache = false
    }
    return this.supportedCache
  }

  /** Start the in-app timer from the saved state; call once when the Host starts. */
  async start(): Promise<void> {
    try {
      if (await this.supported()) await this.state()
    } catch (error) {
      this.options.warn?.(`chat sync: startup read failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async state(): Promise<ChatSyncState> {
    const interval = this.interval()
    if (!await this.supported()) {
      return {
        supported: false, enabled: false, knowledgeBase: null, workspace: null, interval,
        background: false, backgroundInterval: null, running: false, lastRun: null, agents: [],
      }
    }
    const [list, tasks, schedule] = await Promise.all([
      this.call<SetupList>(['setup', 'list']),
      this.call<PushTaskList>(['kb', 'push-task', 'list']),
      this.call<ScheduleStatus>(['kb', 'push-task', 'schedule', 'status']),
    ])
    const desktop = (tasks.tasks ?? []).find(task => task.name === DESKTOP_AGENT)
    this.setEnabled(Boolean(desktop))
    const agents: ChatSyncAgent[] = list.harnesses
      .filter(row => row.harness !== DESKTOP_AGENT && (row.detected || row.task))
      .map(row => ({
        id: row.harness,
        name: row.name,
        detected: row.detected,
        supported: row.sync === 'supported',
        enabled: Boolean(row.task),
        ...row.note ? { note: row.note } : {},
      }))
    return {
      supported: true,
      enabled: Boolean(desktop),
      knowledgeBase: desktop?.knowledge_base ?? null,
      workspace: desktop?.workspace || null,
      interval,
      background: schedule.installed,
      backgroundInterval: schedule.interval || null,
      running: Boolean(this.running),
      // The scheduled run holds the CLI lock for at most a few minutes; say so briefly.
      busyElsewhere: !this.running && Date.now() - this.busyElsewhereAt < 60_000,
      lastRun: this.latestRun(schedule),
      agents,
    }
  }

  /** The newer of Desktop's own last run and the last run the CLI recorded (scheduled ones included). */
  private latestRun(schedule: ScheduleStatus): ChatSyncRun | null {
    const recorded = schedule.last_run
    const fromFile: ChatSyncRun | null = recorded?.finished_at ? {
      at: recorded.finished_at,
      ok: recorded.ok,
      trigger: 'scheduled',
      tasks: recorded.tasks,
      failedTasks: recorded.failed ?? [],
      error: recorded.ok ? null : recorded.error ?? null,
      errorCode: null,
    } : null
    const own = this.lastRun
    if (!own) return fromFile
    if (!fromFile) return own
    // A Desktop run also writes the CLI record; prefer Desktop's richer counts when both describe it.
    return Date.parse(fromFile.at) > Date.parse(own.at) + 5_000 ? fromFile : own
  }

  /** Knowledge bases the current account can choose, across its workspaces when it has several. */
  async knowledgeBases(): Promise<ChatSyncKnowledgeBase[]> {
    const status = await this.call<AuthStatus>(['auth', 'status'])
    if (!status.logged_in || !status.account) throw failure('authentication_required', '请先登录 ApeMind。')
    const items = (value: unknown, workspace: string | null, workspaceName: string | null): ChatSyncKnowledgeBase[] => {
      const list = (value as { items?: unknown } | null)?.items
      if (!Array.isArray(list)) return []
      return list.flatMap((item: KnowledgeBaseItem) => {
        if (typeof item?.id !== 'string' || !item.id) return []
        const name = typeof item.name === 'string' && item.name ? item.name : typeof item.title === 'string' && item.title ? item.title : item.id
        return [{ id: item.id, name, workspace, workspaceName }]
      })
    }
    if (status.account.kind === 'oauth') {
      // An OAuth account may belong to several organizations without a selected workspace.
      const result = await this.call<{ items?: { workspace?: string; workspace_name?: string; data?: unknown }[] }>(
        ['knowledge', 'list', '--all-workspaces', '--paginate'],
      )
      return (result.items ?? []).flatMap(group => items(group.data, group.workspace ?? null, group.workspace_name ?? null))
    }
    // An API key is pinned to one workspace.
    return items(await this.call(['knowledge', 'list', '--paginate']), null, null)
  }

  private async setup(agent: string, knowledgeBase: string, workspace: string | null, skill: boolean): Promise<void> {
    const args = ['setup', agent, '--kb', knowledgeBase]
    if (workspace) args.push('--workspace', workspace)
    if (!skill) args.push('--no-skill')
    const result = await this.call<SetupResult>(args)
    const status = result.harnesses?.find(item => item.harness === agent)?.sync?.status
    if (status === 'added' || status === 'unchanged') return
    if (status === 'no_sessions') throw failure('no_sessions', '本机还没有这个 Agent 的会话记录，开始使用后再开启同步。')
    throw failure('setup_failed', '没有保存同步任务，请重试。')
  }

  /**
   * Turn on Desktop chat sync to one knowledge base. Changing the knowledge
   * base removes the saved task first, then saves the new one; agents already
   * syncing alongside Desktop move with it only after Desktop's own task is
   * saved, so a failed change leaves them where they were.
   */
  enable(knowledgeBase: string, workspace: string | null): Promise<ChatSyncState> {
    return this.serial(async () => {
      if (!knowledgeBase.trim()) throw failure('usage', '请选择知识库。')
      if (!await this.supported()) throw failure('unsupported', '当前内置 CLI 不支持同步聊天记录。')
      const current = await this.state()
      if (current.enabled && current.knowledgeBase === knowledgeBase && current.workspace === (workspace || null)) return current
      if (current.enabled) await this.call(['setup', 'remove', DESKTOP_AGENT])
      // Desktop has a built-in apemind skill; the CLI reports it as builtin and writes nothing.
      await this.setup(DESKTOP_AGENT, knowledgeBase, workspace, true)
      this.setEnabled(true)
      this.schedule()
      if (current.enabled) {
        for (const agent of current.agents.filter(item => item.enabled && item.supported)) {
          await this.call(['kb', 'push-task', 'remove', agent.id])
          // Desktop writes no skills for other agents unless the user asks.
          await this.setup(agent.id, knowledgeBase, workspace, false).catch((error: unknown) => {
            this.options.warn?.(`chat sync: could not move ${agent.id}: ${error instanceof Error ? error.message : String(error)}`)
          })
        }
      }
      return this.state()
    })
  }

  /**
   * Stop syncing chats: Desktop's task and the other agents' chat tasks shown
   * under it (otherwise the background job would keep uploading them with the
   * switch off). Skills and documents already in the knowledge base stay.
   */
  disable(): Promise<ChatSyncState> {
    return this.serial(async () => {
      clearTimeout(this.debounce)
      this.debounce = undefined
      const current = await this.state()
      await this.call(['setup', 'remove', DESKTOP_AGENT])
      this.setEnabled(false)
      for (const agent of current.agents.filter(item => item.enabled)) {
        await this.call(['kb', 'push-task', 'remove', agent.id])
      }
      return this.state()
    })
  }

  /** Sync (or stop syncing) another agent on this computer into Desktop's knowledge base. */
  setAgent(agent: string, enabled: boolean): Promise<ChatSyncState> {
    return this.serial(async () => {
      const current = await this.state()
      const row = current.agents.find(item => item.id === agent)
      if (!row) throw failure('usage', '没有检测到这个 Agent。')
      if (enabled) {
        if (!current.enabled || !current.knowledgeBase) throw failure('usage', '请先开启 Desktop 聊天记录同步。')
        if (!row.supported) throw failure('unsupported', '暂不支持同步这个 Agent 的聊天记录。')
        if (!row.enabled) await this.setup(agent, current.knowledgeBase, current.workspace, false)
      } else if (row.enabled) {
        // Only the sync task: a skill the user installed for that agent stays.
        await this.call(['kb', 'push-task', 'remove', agent])
      }
      return this.state()
    })
  }

  /** Install or remove the OS scheduled job that syncs while Desktop is closed. */
  setBackground(enabled: boolean): Promise<ChatSyncState> {
    return this.serial(async () => {
      if (enabled) await this.call(['kb', 'push-task', 'schedule', 'install', '--interval', this.interval()])
      else await this.call(['kb', 'push-task', 'schedule', 'uninstall'])
      return this.state()
    })
  }

  /** Change the interval for the in-app timer and, when installed, the background job. */
  setInterval(interval: ChatSyncInterval): Promise<ChatSyncState> {
    return this.serial(async () => {
      if (!isInterval(interval)) throw failure('usage', '不支持的同步间隔。')
      this.saveInterval(interval)
      this.schedule()
      const current = await this.state()
      if (current.background && current.backgroundInterval !== interval) {
        await this.call(['kb', 'push-task', 'schedule', 'install', '--interval', interval])
        return this.state()
      }
      return current
    })
  }

  /** A Session's Turn ended: sync once the conversation has been quiet for a while. */
  turnEnded(): void {
    if (this.disposed || !this.enabled) return
    clearTimeout(this.debounce)
    this.debounce = setTimeout(() => {
      this.debounce = undefined
      void this.run('auto')
    }, this.debounceMs)
    this.debounce.unref?.()
  }

  /**
   * Run the chat sync tasks now. At most one run is in flight: a second call
   * joins the running one. The CLI's own run lock reports `conflict` when a
   * scheduled run is already uploading; that is "already syncing", not a failure.
   * Never rejects.
   */
  run(trigger: ChatSyncRun['trigger'] = 'manual'): Promise<void> {
    if (this.running) return this.running
    const running = this.runOnce(trigger).finally(() => { if (this.running === running) this.running = undefined })
    this.running = running
    return running
  }

  /** Start a run without waiting for it; Settings polls state while it is running. */
  startRun(): void { void this.run('manual') }

  private async runOnce(trigger: ChatSyncRun['trigger']): Promise<void> {
    const outcome: ChatSyncRun = { at: '', ok: true, trigger, tasks: 0, uploaded: 0, updated: 0, failed: 0, failedTasks: [], error: null, errorCode: null }
    try {
      const [list, schedule] = await Promise.all([
        this.call<SetupList>(['setup', 'list']),
        this.call<ScheduleStatus>(['kb', 'push-task', 'schedule', 'status']),
      ])
      // Every agent chat task (Desktop's included), not unrelated folder tasks the user added in a terminal.
      const names = list.harnesses.flatMap(row => row.task ? [row.task] : [])
      if (!names.includes(DESKTOP_AGENT)) { this.setEnabled(false); return }
      for (const name of names) {
        if (this.disposed) return
        const args = ['kb', 'push-task', 'run', name]
        // The log file records the run for `schedule status`, like a scheduled run.
        if (schedule.log_file) args.push('--log-file', schedule.log_file)
        try {
          const result = await this.call<PushTaskRun>(args, RUN_TIMEOUT_MS)
          this.count(outcome, result)
        } catch (error) {
          const code = error instanceof CliError ? error.code : 'local_failure'
          if (code === 'conflict') {
            // Another run (usually the scheduled one) is uploading; keep the previous outcome.
            this.busyElsewhereAt = Date.now()
            return
          }
          // The task was removed (agent unchecked, knowledge base changed) after the list was read;
          // a missing knowledge base is also not_found, so check the task is really gone.
          if (code === 'not_found' && !await this.taskSaved(name)) continue
          outcome.ok = false
          outcome.failedTasks = [...outcome.failedTasks ?? [], name]
          outcome.errorCode ??= code
          outcome.error ??= error instanceof Error ? error.message : String(error)
          if (code === 'authentication_required' || code === 'cancelled') break
        }
      }
    } catch (error) {
      outcome.ok = false
      outcome.errorCode = error instanceof CliError ? error.code : 'local_failure'
      outcome.error = error instanceof Error ? error.message : String(error)
    }
    outcome.at = new Date().toISOString()
    this.lastRun = outcome
    if (!outcome.ok) this.options.warn?.(`chat sync: run failed (${outcome.errorCode ?? 'unknown'})`)
  }

  private async taskSaved(name: string): Promise<boolean> {
    try {
      return ((await this.call<PushTaskList>(['kb', 'push-task', 'list'])).tasks ?? []).some(task => task.name === name)
    } catch { return true }
  }

  private count(outcome: ChatSyncRun, result: PushTaskRun): void {
    for (const task of result.tasks ?? []) {
      outcome.tasks = (outcome.tasks ?? 0) + 1
      const summary = task.result?.summary ?? {}
      outcome.uploaded = (outcome.uploaded ?? 0) + (summary.uploaded ?? 0)
      outcome.updated = (outcome.updated ?? 0) + (summary.updated ?? 0)
      outcome.failed = (outcome.failed ?? 0) + (summary.failed ?? 0)
      if (task.error) {
        outcome.ok = false
        outcome.failedTasks = [...outcome.failedTasks ?? [], task.name]
        outcome.errorCode ??= task.error.code
        outcome.error ??= task.error.message
      }
    }
  }

  private setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return
    this.enabled = enabled
    this.schedule()
  }

  /** (Re)start the in-app timer on the chosen interval; stopped while sync is off. */
  private schedule(): void {
    clearInterval(this.timer)
    this.timer = undefined
    if (this.disposed || !this.enabled) {
      clearTimeout(this.debounce)
      this.debounce = undefined
      return
    }
    this.timer = setInterval(() => { void this.run('auto') }, INTERVAL_MS[this.interval()])
    this.timer.unref?.()
  }

  dispose(): void {
    this.disposed = true
    clearTimeout(this.debounce)
    clearInterval(this.timer)
  }
}
