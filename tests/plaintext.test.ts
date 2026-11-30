import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  approvePlaintextHost, approvedPlaintextHosts, plaintextCliEnv, plaintextHostApproved,
  plaintextRemoteHost, validPlaintextHost,
} from '../overlay/add-files/packages/credentials/apemind-login/src/plaintext.ts'

test('plaintext detection mirrors the CLI contract: remote http only, loopback exempt', () => {
  assert.equal(plaintextRemoteHost('http://10.20.30.40:8000'), '10.20.30.40')
  assert.equal(plaintextRemoteHost('http://nas.local:8000'), 'nas.local')
  assert.equal(plaintextRemoteHost('https://apemind.ai'), null)
  assert.equal(plaintextRemoteHost('http://127.0.0.1:8000'), null)
  assert.equal(plaintextRemoteHost('http://localhost:8000'), null)
  assert.equal(plaintextRemoteHost('http://[::1]:8000'), null)
  assert.equal(plaintextRemoteHost(undefined), null)
  assert.equal(plaintextRemoteHost('not a url'), null)
})

test('approval persists per host and drives the CLI whitelist environment', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apemind-plaintext-'))
  const previous = process.env.APEMIND_CONFIG_DIR
  process.env.APEMIND_CONFIG_DIR = dir
  try {
    assert.deepEqual(approvedPlaintextHosts(), [])
    assert.equal(plaintextHostApproved('10.20.30.40'), false)
    assert.deepEqual(plaintextCliEnv(), {})
    approvePlaintextHost('10.20.30.40')
    approvePlaintextHost('NAS.LOCAL.')
    assert.equal(plaintextHostApproved('10.20.30.40'), true)
    assert.equal(plaintextHostApproved('nas.local'), true)
    assert.deepEqual(plaintextCliEnv(), { APEMIND_INSECURE_HTTP_HOSTS: '10.20.30.40,nas.local' })
    // A second read from disk confirms persistence, not just in-memory state.
    assert.deepEqual(approvedPlaintextHosts(), ['10.20.30.40', 'nas.local'])
  } finally {
    if (previous === undefined) delete process.env.APEMIND_CONFIG_DIR
    else process.env.APEMIND_CONFIG_DIR = previous
    await rm(dir, { recursive: true, force: true })
  }
})

test('host validation rejects wildcards, paths, and malformed names', () => {
  assert.equal(validPlaintextHost('10.20.30.40'), true)
  assert.equal(validPlaintextHost('nas.local'), true)
  assert.equal(validPlaintextHost('*.local'), false)
  assert.equal(validPlaintextHost('10.0.0.0/8'), false)
  assert.equal(validPlaintextHost(''), false)
  assert.equal(validPlaintextHost('-bad'), false)
})
