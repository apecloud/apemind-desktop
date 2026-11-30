import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CliError, CliProcess } from '../overlay/add-files/packages/credentials/apemind-login/src/cli-process.ts'

async function withCli(body: string, run: (cli: CliProcess) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'apemind-cli-process-'))
  const file = join(dir, 'apemind')
  await writeFile(file, `#!${process.execPath}\n${body}`, { mode: 0o700 })
  try { await run(new CliProcess(file)) } finally { await rm(dir, { recursive: true, force: true }) }
}

test('CLI arguments are literal, input stays on stdin, and events lead to one result', async () => {
  await withCli(`let input=''; process.stdin.setEncoding('utf8'); process.stdin.on('data', s => input+=s); process.stdin.on('end',()=>{
    process.stdout.write(JSON.stringify({type:'device_code',data:{user_code:'ABCD-EFGH'}})+'\\n');
    process.stdout.write(JSON.stringify({type:'result',data:{args:process.argv.slice(2),inputLength:input.length}})+'\\n');
  });`, async cli => {
    const events: string[] = []
    const result = await cli.run<{ args: string[]; inputLength: number }>(['knowledge', 'search', 'literal $(echo bad)'], {
      input: 'a-test-key', onEvent: event => events.push(event.type),
    })
    assert.deepEqual(result.args, ['knowledge', 'search', 'literal $(echo bad)', '--format', 'stream-json'])
    assert.equal(result.inputLength, 10)
    assert.deepEqual(events, ['device_code'])
  })
})

test('only structured errors are shown and raw stderr is suppressed', async () => {
  await withCli(`process.stderr.write('raw sensitive diagnostic');process.exit(1)`, async cli => {
    await assert.rejects(cli.run(['auth', 'status']), (error: unknown) => error instanceof CliError && error.code === 'cli_failure' && !error.message.includes('sensitive'))
  })
  await withCli(`process.stderr.write(JSON.stringify({type:'error',error:{code:'authentication_required',message:'请登录'},exit_code:3}));process.exit(3)`, async cli => {
    await assert.rejects(cli.run(['auth', 'status']), (error: unknown) => error instanceof CliError && error.exitCode === 3 && error.message === '请登录')
  })
})

test('cancellation terminates the CLI instead of leaving a login owner alive', async () => {
  await withCli(`process.on('SIGINT',()=>process.exit(3));setInterval(()=>{},1000);`, async cli => {
    const controller = new AbortController()
    const pending = cli.run(['auth', 'login'], { signal: controller.signal })
    setTimeout(() => controller.abort(), 100)
    await assert.rejects(pending, (error: unknown) => error instanceof CliError && error.code === 'cancelled')
  })
})

test('insecure-http stderr warnings surface on the warning channel and never become errors', async () => {
  await withCli(`process.stderr.write('warning: insecure-http 10.20.30.40:8000 — 明文传输，凭据可被同网段嗅探\\n');
    process.stdout.write(JSON.stringify({type:'result',data:{ok:true}})+'\\n');`, async cli => {
    const warnings: { code: string; server?: string }[] = []
    const result = await cli.run<{ ok: boolean }>(['auth', 'login'], { onWarning: warning => warnings.push(warning) })
    assert.equal(result.ok, true)
    assert.deepEqual(warnings, [{ code: 'insecure_http', server: '10.20.30.40:8000' }])
  })
})

test('stream-json warning events reach the warning channel once and keep the result intact', async () => {
  await withCli(`process.stdout.write(JSON.stringify({type:'warning',data:{code:'insecure_http',server:'http://10.20.30.40:8000'}})+'\\n');
    process.stdout.write(JSON.stringify({type:'result',data:{logged_in:true}})+'\\n');`, async cli => {
    const warnings: { code: string; server?: string }[] = []
    const result = await cli.run<{ logged_in: boolean }>(['auth', 'status'], { onWarning: warning => warnings.push(warning) })
    assert.equal(result.logged_in, true)
    assert.deepEqual(warnings, [{ code: 'insecure_http', server: 'http://10.20.30.40:8000' }])
  })
})

test('a warning with a trailing structured failure does not corrupt the error envelope', async () => {
  await withCli(`process.stderr.write('warning: insecure-http host — 明文传输\\n'+JSON.stringify({type:'error',error:{code:'network_unavailable',message:'网络不可用'},exit_code:8})+'\\n');process.exit(8)`, async cli => {
    const warnings: { code: string }[] = []
    await assert.rejects(cli.run(['auth', 'connect'], { onWarning: warning => warnings.push(warning) }),
      (error: unknown) => error instanceof CliError && error.code === 'network_unavailable' && error.message === '网络不可用')
    assert.equal(warnings.length, 1)
  })
})
