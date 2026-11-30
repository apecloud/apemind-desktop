/** Exercise the compiled Host controller against a CLI with deterministic accounts. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(process.argv[2] ?? 'work/dsh-desktop')
const temp = await mkdtemp(join(tmpdir(), 'apemind-controller-'))
const binary = join(temp, 'apemind')
const callsFile = join(temp, 'calls.jsonl')
const statusFile = join(temp, 'status.json')
const previousBinary = process.env.APEMIND_CLI_BIN
const previousPath = process.env.PATH
const openedFile = join(temp, 'opened.jsonl')

try {
  await writeFile(statusFile, '{}')
  await writeFile(binary, `#!${process.execPath}
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args)+'\\n');
const status=JSON.parse(fs.readFileSync(${JSON.stringify(statusFile)},'utf8'));
if (args[0]==='--version') { console.log(status.version??'v0.3.7'); process.exit(status.versionExit??0); }
if (args.includes('--connection')) { console.error(JSON.stringify({type:'error',error:{code:'usage',message:'unknown flag: --connection',exit_code:2}})); process.exit(2); }
const option = name => args[args.indexOf(name)+1];
const a = {id:'account-a',kind:'oauth',server:'https://example.invalid',user_id:'a',username:'A',verified_at:'2026-09-15T00:00:00Z',credential_storage:status.storage??'system'};
const b = {...a,id:'account-b',user_id:'b',username:'B'};
const key = {...a,id:'key-a',kind:'api-key'};
const plain = {...a,id:'plain-a',server:'http://10.20.30.40:8000'};
const loopback = {...a,id:'loopback-a',server:'http://127.0.0.1:8080'};
const all = [a,b,key,plain,loopback];
let data;
if (args[0]==='auth' && args[1]==='status') {
  // One call reports the current account together with every account, so
  // there is no window in which the list and the status disagree.
  const current=status.current??a.id;
  const selected=args.includes('--account')?option('--account'):current;
  const account=all.find(item=>item.id===selected);
  data={logged_in:Boolean(account)&&!status.error,account:account??null,credential_available:Boolean(account)&&!status.error,credential_error:status.error,current,accounts:all};
} else if (args[0]==='auth' && args[1]==='switch') data={...all.find(item=>item.id===args[2])};
else if (args[0]==='auth' && args[1]==='logout') data={logged_in:false};
else if (args[0]==='auth' && args[1]==='login') {
  console.log(JSON.stringify({type:'device_code',data:{user_code:'TEST-CODE',verification_uri_complete:status.deviceUri??'https://example.invalid/api/v2/oauth/device/verify?user_code=TEST-CODE'}}));
  setInterval(()=>{},1000);
  await new Promise(()=>{});
}
else process.exit(8);
console.log(JSON.stringify({type:'result',data}));
`, { mode: 0o700 })
  process.env.APEMIND_CLI_BIN = binary
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open'
  await writeFile(join(temp, opener), `#!${process.execPath}
import fs from 'node:fs';
const status=JSON.parse(fs.readFileSync(${JSON.stringify(statusFile)},'utf8'));
if(status.openFail) { console.error('private-opener-diagnostic'); process.exit(1); }
fs.appendFileSync(${JSON.stringify(openedFile)},JSON.stringify(process.argv.slice(2))+'\\n');
`, { mode: 0o700 })
  process.env.PATH = `${temp}:${previousPath ?? ''}`
  const { Context } = await import(pathToFileURL(join(root, 'vendor/cordis/lib/index.js')).href)
  const { AuthorizationController } = await import(pathToFileURL(join(root, 'packages/credentials/apemind-login/lib/index.js')).href)
  const controller = new AuthorizationController(new Context())
  assert.equal(controller.typertRemote.namespace, 'apemindAuth')
  const state = await controller.state()
  assert.equal(state.cliVersion, 'v0.3.7')
  assert.deepEqual(state.credentialStatus, { connectionId: 'account-a', available: true, error: null, storage: 'system' })
  assert.equal(state.oauth.id, 'account-a')
  assert.deepEqual(state.oauthConnections.map(item => item.id), ['account-a'])
  assert.equal(typeof controller.select, 'undefined')
  await controller.oauthLogout('account-a')
  await assert.rejects(controller.oauthLogout('key-a'))
  await writeFile(statusFile, JSON.stringify({ error: 'credential_unavailable' }))
  const unavailable = await controller.state()
  assert.equal(unavailable.oauth, null)
  assert.deepEqual(unavailable.credentialStatus, { connectionId: 'account-a', available: false, error: 'credential_unavailable', storage: 'system' })
  assert.equal(unavailable.oauthConnections[0].id, 'account-a')
  await controller.oauthLogout('account-a')
  await writeFile(statusFile, JSON.stringify({ error: 'reauthentication_required' }))
  assert.equal((await controller.state()).credentialStatus.error, 'reauthentication_required')
  await writeFile(statusFile, JSON.stringify({ current: 'key-a', error: 'credential_unavailable', storage: 'encrypted-file' }))
  const keyUnavailable = await controller.state()
  assert.equal(keyUnavailable.activeId, null)
  assert.deepEqual(keyUnavailable.credentialStatus, { connectionId: 'key-a', available: false, error: 'credential_unavailable', storage: 'encrypted-file' })
  await writeFile(statusFile, JSON.stringify({ error: 'private-internal-diagnostic', storage: 'private-storage-path' }))
  const unknown = await controller.state()
  assert.equal(unknown.credentialStatus.error, 'credential_unavailable')
  assert.equal(unknown.credentialStatus.storage, null)
  assert.ok(!JSON.stringify(unknown).includes('private-'))
  // Plaintext HTTP: the live connection's server is reported, and the one-time
  // warning stays acknowledged for this Host session only.
  await writeFile(statusFile, JSON.stringify({ current: 'plain-a' }))
  const plaintext = await controller.state()
  assert.equal(plaintext.plaintextServer, 'http://10.20.30.40:8000')
  assert.equal(plaintext.plaintextWarningPending, true)
  await controller.acknowledgePlaintextWarning('https://example.invalid')
  await controller.acknowledgePlaintextWarning('http://10.20.30.40:8000')
  assert.equal((await controller.state()).plaintextWarningPending, false)
  await writeFile(statusFile, JSON.stringify({ current: 'plain-a', error: 'credential_unavailable' }))
  assert.equal((await controller.state()).plaintextServer, null, 'an unavailable saved account is not a live plaintext connection')
  await writeFile(statusFile, JSON.stringify({ current: 'loopback-a' }))
  const loopback = await controller.state()
  assert.equal(loopback.plaintextServer, null)
  assert.equal(loopback.plaintextWarningPending, false)
  await writeFile(statusFile, '{}')
  const https = await controller.state()
  assert.equal(https.oauth.id, 'account-a')
  assert.equal(https.plaintextServer, null)
  assert.equal(https.plaintextWarningPending, false)
  const calls = (await readFile(callsFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.ok(!calls.some(args => args[0] === 'connection'), 'the removed connection commands must not be called')
  assert.ok(!calls.some(args => args[0] === 'auth' && args[1] === 'switch'), 'Desktop must not expose account switching')
  assert.ok(!calls.some(args => args.includes('--connection')), 'the retired --connection flag must not be sent')
  const logout = calls.find(args => args[0] === 'auth' && args[1] === 'logout')
  assert.equal(logout[logout.indexOf('--account') + 1], 'account-a')
  assert.equal(calls.filter(args => args[0] === '--version').length, 1)
  // A new Host (the next app session) warns once again for the same server.
  await writeFile(statusFile, JSON.stringify({ current: 'plain-a' }))
  assert.equal((await new AuthorizationController(new Context()).state()).plaintextWarningPending, true)
  await writeFile(statusFile, JSON.stringify({ version: 'private-version-diagnostic' }))
  const invalidVersion = await new AuthorizationController(new Context()).state()
  assert.equal(invalidVersion.cliVersion, null)
  assert.equal(invalidVersion.oauth.id, 'account-a')
  assert.ok(!JSON.stringify(invalidVersion).includes('private-version'))
  await writeFile(statusFile, JSON.stringify({ versionExit: 1 }))
  const failedVersion = await new AuthorizationController(new Context()).state()
  assert.equal(failedVersion.cliVersion, null)
  assert.equal(failedVersion.oauth.id, 'account-a')
  await writeFile(statusFile, '{}')
  await assert.rejects(controller.openDevicePage())
  const login = controller.startDeviceLogin('https://example.invalid').catch(error => error)
  for (let attempt = 0; attempt < 20; attempt++) {
    if ((await controller.state()).loginProgress?.type === 'device_code') break
  }
  assert.equal((await controller.state()).loginProgress.userCode, 'TEST-CODE')
  await controller.openDevicePage()
  assert.deepEqual(JSON.parse((await readFile(openedFile, 'utf8')).trim()), ['https://example.invalid/api/v2/oauth/device/verify?user_code=TEST-CODE'])
  await writeFile(statusFile, JSON.stringify({ openFail: true }))
  await assert.rejects(controller.openDevicePage(), error => !String(error).includes('private-opener-diagnostic'))
  assert.equal((await controller.state()).browserLoginPending, true)
  await writeFile(statusFile, '{}')
  await controller.openDevicePage()
  await controller.cancelBrowserLogin()
  await login
  await assert.rejects(controller.openDevicePage())
  assert.equal((await controller.state()).loginProgress, null)
  await writeFile(statusFile, JSON.stringify({ deviceUri: 'file:///tmp/rejected' }))
  const unsafeLogin = controller.startDeviceLogin('https://example.invalid').catch(error => error)
  for (let attempt = 0; attempt < 20; attempt++) {
    if ((await controller.state()).loginProgress?.type === 'device_code') break
  }
  await assert.rejects(controller.openDevicePage())
  await controller.cancelBrowserLogin()
  await unsafeLogin
  assert.equal((await readFile(openedFile, 'utf8')).trim().split('\n').length, 2)
  console.log('PASS: compiled Host preserves account authentication, logout, CLI version, and credential recovery status without exposing diagnostics.')
  console.log('PASS: plaintext HTTP connections are reported only while connected, and the risk warning is acknowledged once per Host session.')
  console.log('PASS: device-page reopening uses the current CLI login, reports opener failure, permits retry, and rejects finished logins and unsafe URLs.')
} finally {
  if (previousBinary === undefined) delete process.env.APEMIND_CLI_BIN
  else process.env.APEMIND_CLI_BIN = previousBinary
  if (previousPath === undefined) delete process.env.PATH
  else process.env.PATH = previousPath
  await rm(temp, { recursive: true, force: true })
}
