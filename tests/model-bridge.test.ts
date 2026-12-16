import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CliProcess } from '../overlay/add-files/packages/credentials/apemind-login/src/cli-process.ts'
import { startModelBridge } from '../overlay/add-files/packages/credentials/apemind-login/src/model-bridge.ts'

const READY = (accountId: string, url: string): string => `
  process.stdout.write(JSON.stringify({type:'model_ready',data:{
    account_id:${JSON.stringify(accountId)},base_url:${JSON.stringify(url)},
    api_key:'a'.repeat(64),protocol:'openai-completions'
  }})+'\\n');`

async function withCli(body: string, run: (cli: CliProcess) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'apemind-model-bridge-'))
  const file = join(dir, 'apemind')
  await writeFile(file, `#!${process.execPath}\n${body}`, { mode: 0o700 })
  try { await run(new CliProcess(file)) } finally { await rm(dir, { recursive: true, force: true }) }
}

test('bridge keeps parent stdin open and pins literal account and workspace arguments', async () => {
  await withCli(`
    const expected = ['model','serve','--account','account-a','--workspace','team-a','--format','stream-json'];
    if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(expected)) process.exit(2);
    if (process.env.APEMIND_INSECURE_HTTP_HOSTS !== 'example.test') process.exit(2);
    process.stdin.resume();
    process.stdin.on('end',()=>process.exit(0));
    ${READY('account-a', 'http://127.0.0.1:23456/v1')}
  `, async cli => {
    let exited = false
    const bridge = await startModelBridge(cli, 'account-a', 'team-a', { APEMIND_INSECURE_HTTP_HOSTS: 'example.test' }, () => { exited = true })
    assert.equal(bridge.baseURL, 'http://127.0.0.1:23456/v1')
    assert.equal(bridge.apiKey, 'a'.repeat(64))
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(exited, false)
    bridge.stop()
  })
})

test('bridge reports an unexpected exit after ready', async () => {
  await withCli(`${READY('account-a', 'http://127.0.0.1:23456/v1')} setTimeout(()=>process.exit(0), 30);`, async cli => {
    await new Promise<void>((resolve, reject) => {
      startModelBridge(cli, 'account-a', 'team-a', {}, resolve).catch(reject)
    })
  })
})

test('bridge rejects remote endpoints and mismatched account identifiers', async () => {
  for (const [id, url] of [['account-b', 'http://127.0.0.1:23456/v1'], ['account-a', 'https://other.test/v1'], ['account-a', 'http://127.0.0.1:23456/v2']]) {
    await withCli(`
      process.stdin.resume(); process.stdin.on('end',()=>process.exit(0));
      ${READY(id!, url!)}
    `, async cli => { await assert.rejects(startModelBridge(cli, 'account-a', 'team-a', {}, () => {}), /无效信息/) })
  }
})

test('bridge converts a missing model grant into an actionable error without exposing stderr', async () => {
  await withCli(`
    process.stderr.write(JSON.stringify({type:'error',error:{code:'scope_required',message:'SECRET'},exit_code:3}));
    process.exit(3);
  `, async cli => {
    await assert.rejects(startModelBridge(cli, 'account-a', 'team-a', {}, () => {}), error =>
      error instanceof Error && (error as { code?: string }).code === 'scope_required'
      && error.message.includes('重新登录') && !error.message.includes('SECRET'))
  })
})
