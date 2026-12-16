import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CliProcess } from '../overlay/add-files/packages/credentials/apemind-login/src/cli-process.ts'
import { ChatSync } from '../overlay/add-files/packages/credentials/apemind-login/src/chat-sync.ts'

/**
 * A fake `apemind` with the setup / push-task / schedule contract of the CLI:
 * saved tasks and the scheduler live in state.json, every call is logged.
 */
const FAKE_CLI = (dir: string): string => `
import fs from 'node:fs';
const stateFile = ${JSON.stringify(join(dir, 'state.json'))};
const callsFile = ${JSON.stringify(join(dir, 'calls.jsonl'))};
const args = process.argv.slice(2).filter((_, i, all) => !(all[i] === '--format' || all[i - 1] === '--format'));
fs.appendFileSync(callsFile, JSON.stringify(args) + '\\n');
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
const fail = (code, message, exit) => { process.stderr.write(JSON.stringify({type:'error',error:{code,message},exit_code:exit})); process.exit(exit); };
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const harnesses = [
  {harness:'claude-code',name:'Claude Code',detected:true,sync:'supported'},
  {harness:'codex',name:'Codex',detected:false,sync:'supported'},
  {harness:'apemind-desktop',name:'ApeMind Desktop',detected:true,sync:'supported'},
  {harness:'opencode',name:'OpenCode',detected:true,sync:'unsupported',note:'SQLite'},
];
let data;
const key = args.slice(0, 2).join(' ');
if (args[0] === 'setup' && state.legacy) fail('usage', 'unknown command "setup"', 2);
if (key === 'setup list') {
  data = {harnesses: harnesses.map(h => ({...h, ...state.tasks.some(t => t.name === h.harness) ? {task: h.harness} : {}})), schedule_installed: state.schedule};
} else if (key === 'setup remove') {
  state.tasks = state.tasks.filter(t => t.name !== args[2]); save();
  data = {harnesses: [{harness: args[2], sync: {status: 'removed'}}]};
} else if (args[0] === 'setup') {
  const agent = args[1];
  if (state.setupFail === agent) fail('not_found', '知识库不存在', 6);
  let status = 'added';
  if (state.noSessions) status = 'no_sessions';
  else if (state.tasks.some(t => t.name === agent)) status = 'exists';
  else state.tasks.push({name: agent, knowledge_base: option('--kb'), ...option('--workspace') ? {workspace: option('--workspace')} : {}});
  save();
  data = {harnesses: [{harness: agent, skill: {status: args.includes('--no-skill') ? 'skipped' : 'builtin'}, sync: {status}}]};
} else if (args.slice(0, 3).join(' ') === 'kb push-task list') {
  data = {tasks: state.tasks};
} else if (args.slice(0, 3).join(' ') === 'kb push-task remove') {
  state.tasks = state.tasks.filter(t => t.name !== args[3]); save();
  data = {removed: true};
} else if (args.slice(0, 4).join(' ') === 'kb push-task schedule status') {
  data = {installed: state.schedule, interval: state.interval, log_file: '/fake/kb-push-task.log', tasks: state.tasks.map(t => t.name), ...state.lastRun ? {last_run: state.lastRun} : {}};
} else if (args.slice(0, 4).join(' ') === 'kb push-task schedule install') {
  state.schedule = true; state.interval = option('--interval'); save();
  data = {installed: true, interval: state.interval};
} else if (args.slice(0, 4).join(' ') === 'kb push-task schedule uninstall') {
  state.schedule = false; delete state.interval; save();
  data = {installed: true};
} else if (args.slice(0, 3).join(' ') === 'kb push-task run') {
  if (state.runDelayMs) await new Promise(resolve => setTimeout(resolve, state.runDelayMs));
  if (state.runConflict) fail('conflict', '另一个 kb push-task run 正在运行', 4);
  if (state.runFail) fail('network_unavailable', '网络不可用', 8);
  if (state.runNotFound) { if (state.dropTask) { state.tasks = state.tasks.filter(t => t.name !== state.dropTask); save(); } fail('not_found', '没有找到', 6); }
  data = {tasks: [{name: args[3], result: {summary: {uploaded: 2, updated: 1, failed: 0}}}]};
} else if (key === 'auth status') {
  data = {logged_in: true, account: {kind: state.kind ?? 'oauth'}};
} else if (key === 'knowledge list') {
  data = args.includes('--all-workspaces')
    ? {items: [{workspace: 'org-a', workspace_name: 'Team A', data: {items: [{id: 'kb-1', name: 'Agent logs'}]}}, {workspace: 'org-b', workspace_name: 'Team B', data: {items: [{id: 'kb-2', name: 'Notes'}, {name: 'missing id'}]}}], partial: false}
    : {items: [{id: 'kb-key', name: 'Key KB'}]};
} else process.exit(8);
process.stdout.write(JSON.stringify({type: 'result', data}) + '\\n');
`

interface Fixture {
  sync: ChatSync
  state: (patch?: Record<string, unknown>) => Promise<Record<string, unknown>>
  calls: () => Promise<string[][]>
}

async function withSync(initial: Record<string, unknown>, run: (fixture: Fixture) => Promise<void>, debounceMs = 60_000): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'apemind-chat-sync-'))
  const file = join(dir, 'apemind')
  await writeFile(join(dir, 'state.json'), JSON.stringify({ tasks: [], schedule: false, ...initial }))
  await writeFile(join(dir, 'calls.jsonl'), '')
  await writeFile(file, `#!${process.execPath}\n${FAKE_CLI(dir)}`, { mode: 0o700 })
  const sync = new ChatSync(new CliProcess(file), { preferencesFile: join(dir, 'prefs.json'), debounceMs })
  const fixture: Fixture = {
    sync,
    state: async (patch) => {
      const current = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')) as Record<string, unknown>
      if (patch) await writeFile(join(dir, 'state.json'), JSON.stringify({ ...current, ...patch }))
      return current
    },
    calls: async () => (await readFile(join(dir, 'calls.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]),
  }
  try { await run(fixture) } finally { sync.dispose(); await rm(dir, { recursive: true, force: true }) }
}

const ran = (calls: string[][], prefix: string[]): string[][] => calls.filter(call => prefix.every((part, index) => call[index] === part))

test('a CLI that could not start is asked again instead of hiding the area for good', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apemind-chat-sync-start-'))
  const file = join(dir, 'apemind')
  const sync = new ChatSync(new CliProcess(file), { preferencesFile: join(dir, 'prefs.json') })
  try {
    assert.equal(await sync.supported(), false)
    await writeFile(file, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({type:'result',data:{harnesses:[],schedule_installed:false}})+'\\n')`, { mode: 0o700 })
    assert.equal(await sync.supported(), true)
  } finally { sync.dispose(); await rm(dir, { recursive: true, force: true }) }
})

test('a CLI without setup hides the area and makes no further calls', async () => {
  await withSync({ legacy: true }, async ({ sync, calls }) => {
    const state = await sync.state()
    assert.equal(state.supported, false)
    assert.equal(await sync.supported(), false)
    assert.deepEqual(await calls(), [['setup', 'list']])
  })
})

test('turning on saves the Desktop task with setup, and changing the knowledge base removes it first', async () => {
  await withSync({}, async ({ sync, state, calls }) => {
    let view = await sync.enable('kb-1', 'org-a')
    assert.equal(view.enabled, true)
    assert.equal(view.knowledgeBase, 'kb-1')
    assert.equal(view.workspace, 'org-a')
    assert.deepEqual(ran(await calls(), ['setup', 'apemind-desktop']), [['setup', 'apemind-desktop', '--kb', 'kb-1', '--workspace', 'org-a']])

    // Another agent rides along, then the knowledge base changes: both move.
    view = await sync.setAgent('claude-code', true)
    assert.equal(view.agents.find(agent => agent.id === 'claude-code')?.enabled, true)
    assert.deepEqual(ran(await calls(), ['setup', 'claude-code']), [['setup', 'claude-code', '--kb', 'kb-1', '--workspace', 'org-a', '--no-skill']])

    view = await sync.enable('kb-2', 'org-b')
    const log = await calls()
    const removeAt = log.findIndex(call => call.join(' ') === 'setup remove apemind-desktop')
    const addAt = log.findIndex(call => call.join(' ') === 'setup apemind-desktop --kb kb-2 --workspace org-b')
    assert.ok(removeAt >= 0 && addAt > removeAt)
    assert.equal(view.knowledgeBase, 'kb-2')
    const tasks = (await state()).tasks as { name: string; knowledge_base: string }[]
    assert.deepEqual(tasks.map(task => [task.name, task.knowledge_base]).sort(), [['apemind-desktop', 'kb-2'], ['claude-code', 'kb-2']])

    // Unchecking an agent removes only its task, never its skill.
    view = await sync.setAgent('claude-code', false)
    assert.deepEqual(ran(await calls(), ['kb', 'push-task', 'remove', 'claude-code']).length, 2)
    assert.equal(ran(await calls(), ['setup', 'remove', 'claude-code']).length, 0)

    view = await sync.disable()
    assert.equal(view.enabled, false)
    assert.deepEqual(ran(await calls(), ['setup', 'remove']).at(-1), ['setup', 'remove', 'apemind-desktop'])
  })
})

test('a missing session directory is reported instead of silently saving nothing', async () => {
  await withSync({ noSessions: true }, async ({ sync }) => {
    await assert.rejects(sync.enable('kb-1', null), (error: unknown) => (error as { code?: string }).code === 'no_sessions')
  })
})

test('detected agents are listed, undetected ones are not, and unsupported ones cannot be turned on', async () => {
  await withSync({ tasks: [{ name: 'apemind-desktop', knowledge_base: 'kb-1' }] }, async ({ sync }) => {
    const view = await sync.state()
    assert.deepEqual(view.agents.map(agent => [agent.id, agent.supported]), [['claude-code', true], ['opencode', false]])
    await assert.rejects(sync.setAgent('opencode', true), (error: unknown) => (error as { code?: string }).code === 'unsupported')
  })
})

test('the knowledge base picker spans workspaces for OAuth and uses the pinned workspace for an API key', async () => {
  await withSync({}, async ({ sync, state }) => {
    assert.deepEqual(await sync.knowledgeBases(), [
      { id: 'kb-1', name: 'Agent logs', workspace: 'org-a', workspaceName: 'Team A' },
      { id: 'kb-2', name: 'Notes', workspace: 'org-b', workspaceName: 'Team B' },
    ])
    await state({ kind: 'api-key' })
    assert.deepEqual(await sync.knowledgeBases(), [{ id: 'kb-key', name: 'Key KB', workspace: null, workspaceName: null }])
  })
})

test('Sync now runs every agent chat task with the log file and records the counts', async () => {
  await withSync({ tasks: [{ name: 'apemind-desktop', knowledge_base: 'kb-1' }, { name: 'claude-code', knowledge_base: 'kb-1' }, { name: 'notes', knowledge_base: 'kb-1' }] }, async ({ sync, calls }) => {
    await sync.run('manual')
    const runs = ran(await calls(), ['kb', 'push-task', 'run'])
    assert.deepEqual(runs, [
      ['kb', 'push-task', 'run', 'claude-code', '--log-file', '/fake/kb-push-task.log'],
      ['kb', 'push-task', 'run', 'apemind-desktop', '--log-file', '/fake/kb-push-task.log'],
    ])
    const view = await sync.state()
    assert.equal(view.lastRun?.ok, true)
    assert.equal(view.lastRun?.trigger, 'manual')
    assert.equal(view.lastRun?.uploaded, 4)
    assert.equal(view.lastRun?.updated, 2)
  })
})

test('a failed run is kept for the status and never rejects; conflict means already syncing', async () => {
  await withSync({ tasks: [{ name: 'apemind-desktop', knowledge_base: 'kb-1' }], runFail: true }, async ({ sync, state }) => {
    await sync.run('auto')
    let view = await sync.state()
    assert.equal(view.lastRun?.ok, false)
    assert.equal(view.lastRun?.errorCode, 'network_unavailable')
    assert.equal(view.lastRun?.error, '网络不可用')

    await state({ runFail: false, runConflict: true })
    await sync.run('manual')
    view = await sync.state()
    // The previous outcome stays; a busy lock is not a new failure.
    assert.equal(view.busyElsewhere, true)
    assert.equal(view.lastRun?.errorCode, 'network_unavailable')
  })
})

test('at most one run is in flight; a second request joins it', async () => {
  await withSync({ tasks: [{ name: 'apemind-desktop', knowledge_base: 'kb-1' }], runDelayMs: 300 }, async ({ sync, calls }) => {
    const first = sync.run('auto')
    const second = sync.run('manual')
    assert.equal(first, second)
    assert.equal((await sync.state()).running, true)
    await first
    assert.equal(ran(await calls(), ['kb', 'push-task', 'run']).length, 1)
    assert.equal((await sync.state()).running, false)
  })
})

test('a Turn end syncs once after the debounce, and only while sync is on', async () => {
  await withSync({}, async ({ sync, calls }) => {
    await sync.start()
    sync.turnEnded()
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.equal(ran(await calls(), ['kb', 'push-task', 'run']).length, 0)

    await sync.enable('kb-1', null)
    sync.turnEnded(); sync.turnEnded(); sync.turnEnded()
    await new Promise(resolve => setTimeout(resolve, 400))
    assert.equal(ran(await calls(), ['kb', 'push-task', 'run']).length, 1)
  }, 50)
})

test('the background job follows the chosen interval', async () => {
  await withSync({ tasks: [{ name: 'apemind-desktop', knowledge_base: 'kb-1' }] }, async ({ sync, calls }) => {
    let view = await sync.setBackground(true)
    assert.equal(view.background, true)
    assert.deepEqual(ran(await calls(), ['kb', 'push-task', 'schedule', 'install']).at(-1), ['kb', 'push-task', 'schedule', 'install', '--interval', '1h'])
    view = await sync.setInterval('30m')
    assert.equal(view.interval, '30m')
    assert.equal(view.backgroundInterval, '30m')
    view = await sync.setBackground(false)
    assert.equal(view.background, false)
    assert.ok(ran(await calls(), ['kb', 'push-task', 'schedule', 'uninstall']).length === 1)
  })
})

test('turning off also stops the other agents shown under it; a failed knowledge base change moves nothing', async () => {
  await withSync({ tasks: [{ name: 'apemind-desktop', knowledge_base: 'kb-1' }, { name: 'claude-code', knowledge_base: 'kb-1' }, { name: 'notes', knowledge_base: 'kb-1' }] }, async ({ sync, state }) => {
    await state({ setupFail: 'apemind-desktop' })
    await assert.rejects(sync.enable('kb-2', null), (error: unknown) => (error as { code?: string }).code === 'not_found')
    let tasks = (await state()).tasks as { name: string; knowledge_base: string }[]
    // Desktop's old task is gone (remove comes first), but the other agent stays on its knowledge base.
    assert.deepEqual(tasks.map(task => [task.name, task.knowledge_base]), [['claude-code', 'kb-1'], ['notes', 'kb-1']])

    await state({ setupFail: undefined })
    await sync.enable('kb-1', null)
    const view = await sync.disable()
    assert.equal(view.enabled, false)
    assert.deepEqual(view.agents.filter(agent => agent.enabled), [])
    tasks = (await state()).tasks as { name: string; knowledge_base: string }[]
    // Folder tasks the user added in a terminal are not chat sync and stay.
    assert.deepEqual(tasks.map(task => task.name), ['notes'])
  })
})

test('a task removed during a run is skipped, a missing knowledge base is a failure', async () => {
  await withSync({ tasks: [{ name: 'apemind-desktop', knowledge_base: 'kb-1' }], runNotFound: true }, async ({ sync, state }) => {
    await sync.run('auto')
    assert.equal((await sync.state()).lastRun?.errorCode, 'not_found')

    await state({ tasks: [{ name: 'apemind-desktop', knowledge_base: 'kb-1' }, { name: 'claude-code', knowledge_base: 'kb-1' }], dropTask: 'claude-code' })
    await sync.run('manual')
    const run = (await sync.state()).lastRun
    assert.equal(run?.trigger, 'manual')
    assert.deepEqual(run?.failedTasks, ['apemind-desktop'])
  })
})
