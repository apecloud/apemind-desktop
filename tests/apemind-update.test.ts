import test from 'node:test'
import assert from 'node:assert/strict'
import {
  APEMIND_DEFAULT_UPDATE_ORIGIN, ApeMindReleaseUpdater, apemindDownloadUrl, apemindUpdateOrigins, compareApeMindReleases,
  isNewerApeMindRelease, parseApeMindDesktopRelease, parseAuthStatusServer,
} from '../overlay/add-files/apps/desktop/src/apemind-update.ts'

const ASSETS = {
  'mac-arm': 'https://github.com/apecloud/apemind-desktop/releases/download/v0.3.0-rc.1%2Bapemind.170/apemind-desktop-0.3.0-rc.1-mac-arm64.dmg',
  'mac-intel': 'https://github.com/apecloud/apemind-desktop/releases/download/v0.3.0-rc.1%2Bapemind.170/apemind-desktop-0.3.0-rc.1-mac-x64.dmg',
  windows: 'https://github.com/apecloud/apemind-desktop/releases/download/v0.3.0-rc.1%2Bapemind.170/apemind-desktop-0.3.0-rc.1%2Bapemind.170-win-x64-unsigned.exe',
}

function releaseBody(version = 'v0.3.0-rc.1+apemind.170', enabled = true) {
  return JSON.stringify({
    desktop: { enabled, version, release_url: 'https://github.com/apecloud/apemind-desktop/releases/tag/v0.3.0-rc.1%2Bapemind.170', published_at: '2026-12-16', assets: ASSETS },
    cli: { enabled: true, version: 'v0.7.62', release_url: null, assets: {} },
  })
}

/** A fetch stand-in serving one response per URL and recording requests. */
function fakeFetch(routes: Record<string, Response | Error>) {
  const requested: string[] = []
  const fetcher = (async (input: URL | string, init?: RequestInit) => {
    const url = String(input)
    requested.push(url)
    assert.equal(init?.credentials, 'omit')
    const route = routes[url]
    if (route instanceof Error) throw route
    return route ?? new Response('not found', { status: 404 })
  }) as typeof fetch
  return { fetcher, requested }
}

const endpoint = (origin: string) => `${origin}/api/v2/public/desktop-release`

test('release tags order by version first, then by the ApeMind build number', () => {
  assert.ok(isNewerApeMindRelease('v0.3.0-rc.1+apemind.170', 'v0.3.0-rc.1+apemind.169'))
  assert.ok(!isNewerApeMindRelease('v0.3.0-rc.1+apemind.169', 'v0.3.0-rc.1+apemind.169'))
  assert.ok(!isNewerApeMindRelease('v0.3.0-rc.1+apemind.168', 'v0.3.0-rc.1+apemind.169'))
  // A build without an embedded tag knows only the upstream version.
  assert.ok(isNewerApeMindRelease('v0.3.0-rc.1+apemind.1', '0.3.0-rc.1'))
  assert.ok(isNewerApeMindRelease('v0.3.0+apemind.1', 'v0.3.0-rc.1+apemind.900'))
  assert.ok(isNewerApeMindRelease('v0.3.0-rc.10+apemind.1', 'v0.3.0-rc.9+apemind.5'))
  assert.ok(isNewerApeMindRelease('v0.3.0-rc.1+apemind.1', 'v0.3.0-alpha.4+apemind.9'))
  assert.ok(isNewerApeMindRelease('v0.10.0+apemind.1', 'v0.9.9+apemind.9'))
  assert.equal(compareApeMindReleases('latest', 'v0.3.0'), null)
  assert.ok(!isNewerApeMindRelease('latest', 'v0.3.0'))
})

test('only an enabled release with an http(s) download address is published', () => {
  const release = parseApeMindDesktopRelease(JSON.parse(releaseBody()))
  assert.equal(release?.version, 'v0.3.0-rc.1+apemind.170')
  assert.equal(release?.assets.windows, ASSETS.windows)
  assert.equal(parseApeMindDesktopRelease(JSON.parse(releaseBody('v0.3.0', false))), null)
  assert.equal(parseApeMindDesktopRelease({ desktop: { enabled: true, version: '', assets: ASSETS } }), null)
  assert.equal(parseApeMindDesktopRelease({ desktop: { enabled: true, version: 'v1.0.0', release_url: 'javascript:alert(1)', assets: { windows: 'file:///etc/passwd' } } }), null)
  assert.equal(parseApeMindDesktopRelease({ desktop: {} }), null)
})

test('the installer follows platform and architecture, falling back to the release page', () => {
  const release = parseApeMindDesktopRelease(JSON.parse(releaseBody()))!
  assert.equal(apemindDownloadUrl(release, 'darwin', 'arm64'), ASSETS['mac-arm'])
  assert.equal(apemindDownloadUrl(release, 'darwin', 'x64'), ASSETS['mac-intel'])
  assert.equal(apemindDownloadUrl(release, 'win32', 'x64'), ASSETS.windows)
  assert.equal(apemindDownloadUrl(release, 'linux', 'x64'), release.releaseUrl)
  assert.equal(apemindDownloadUrl({ ...release, releaseUrl: null }, 'linux', 'x64'), null)
})

test('the signed-in server comes from the CLI result event', () => {
  const stdout = [
    JSON.stringify({ type: 'progress', data: {} }),
    JSON.stringify({ type: 'result', data: { logged_in: true, account: { id: 'a', server: 'https://customer.example.com/app', user_id: 'u' } } }),
  ].join('\n')
  assert.equal(parseAuthStatusServer(stdout), 'https://customer.example.com')
  assert.equal(parseAuthStatusServer(JSON.stringify({ type: 'result', data: { logged_in: false, account: null } })), null)
  assert.equal(parseAuthStatusServer('not json'), null)
})

test('servers are checked signed-in first, then the configured or default origin', () => {
  assert.deepEqual(apemindUpdateOrigins('https://customer.example.com'), ['https://customer.example.com', APEMIND_DEFAULT_UPDATE_ORIGIN])
  assert.deepEqual(apemindUpdateOrigins(null), [APEMIND_DEFAULT_UPDATE_ORIGIN])
  assert.deepEqual(apemindUpdateOrigins('https://apemind.ai'), ['https://apemind.ai'])
  assert.deepEqual(apemindUpdateOrigins(null, 'http://staging.apemind.ai/'), ['http://staging.apemind.ai'])
  assert.deepEqual(apemindUpdateOrigins(null, 'not a url'), [APEMIND_DEFAULT_UPDATE_ORIGIN])
})

function updater(fetcher: typeof fetch, currentRelease: string, origins = ['https://customer.example.com', APEMIND_DEFAULT_UPDATE_ORIGIN]) {
  return new ApeMindReleaseUpdater({ currentRelease, origins: async () => origins, fetch: fetcher, platform: 'darwin', arch: 'arm64' })
}

test('a newer release on the signed-in server offers this platform installer', async () => {
  const { fetcher, requested } = fakeFetch({ [endpoint('https://customer.example.com')]: new Response(releaseBody()) })
  const source = updater(fetcher, 'v0.3.0-rc.1+apemind.169')
  const result = await source.checkForUpdates()
  assert.equal(result.isUpdateAvailable, true)
  assert.equal(result.updateInfo.version, '0.3.0-rc.1+apemind.170')
  assert.equal(source.downloadUrl('0.3.0-rc.1+apemind.170'), ASSETS['mac-arm'])
  assert.equal(source.downloadUrl('0.3.0-rc.1+apemind.171'), undefined)
  assert.deepEqual(requested, [endpoint('https://customer.example.com')])
})

test('a server that publishes nothing falls back to the default origin', async () => {
  const { fetcher, requested } = fakeFetch({
    [endpoint('https://customer.example.com')]: new Response(releaseBody('v0.3.0', false)),
    [endpoint(APEMIND_DEFAULT_UPDATE_ORIGIN)]: new Response(releaseBody()),
  })
  const result = await updater(fetcher, '0.3.0-rc.1').checkForUpdates()
  assert.equal(result.isUpdateAvailable, true)
  assert.equal(requested.length, 2)
})

test('the current release is reported when nothing newer is published', async () => {
  const { fetcher } = fakeFetch({ [endpoint('https://customer.example.com')]: new Response(releaseBody()) })
  const source = updater(fetcher, 'v0.3.0-rc.1+apemind.170')
  const result = await source.checkForUpdates()
  assert.equal(result.isUpdateAvailable, false)
  assert.equal(result.updateInfo.version, '0.3.0-rc.1+apemind.170')
  assert.equal(source.downloadUrl('0.3.0-rc.1+apemind.170'), undefined)
  // Servers older than the release endpoint answer 404 and publish nothing.
  const none = await updater(fakeFetch({}).fetcher, '0.3.0-rc.1').checkForUpdates()
  assert.equal(none.isUpdateAvailable, false)
})

test('a failing signed-in server fails the check instead of falling back', async () => {
  const unreachable = fakeFetch({
    [endpoint('https://customer.example.com')]: new Error('connect ECONNREFUSED'),
    [endpoint(APEMIND_DEFAULT_UPDATE_ORIGIN)]: new Response(releaseBody()),
  })
  await assert.rejects(updater(unreachable.fetcher, '0.3.0-rc.1').checkForUpdates(), /customer\.example\.com: connect ECONNREFUSED/)
  assert.deepEqual(unreachable.requested, [endpoint('https://customer.example.com')])
  const failing = fakeFetch({
    [endpoint('https://customer.example.com')]: new Response('bad gateway', { status: 502 }),
    [endpoint(APEMIND_DEFAULT_UPDATE_ORIGIN)]: new Response(releaseBody()),
  })
  await assert.rejects(updater(failing.fetcher, '0.3.0-rc.1').checkForUpdates(), /customer\.example\.com answered HTTP 502/)
  assert.equal(failing.requested.length, 1)
  const signedOut = fakeFetch({ [endpoint(APEMIND_DEFAULT_UPDATE_ORIGIN)]: new Error('getaddrinfo ENOTFOUND') })
  await assert.rejects(updater(signedOut.fetcher, '0.3.0-rc.1', [APEMIND_DEFAULT_UPDATE_ORIGIN]).checkForUpdates(), /ENOTFOUND/)
})

test('a newer release without an installer for this machine is a check failure', async () => {
  const body = JSON.stringify({ desktop: { enabled: true, version: 'v0.3.0-rc.1+apemind.170', release_url: null, assets: { windows: ASSETS.windows } } })
  const { fetcher } = fakeFetch({ [endpoint(APEMIND_DEFAULT_UPDATE_ORIGIN)]: new Response(body) })
  await assert.rejects(updater(fetcher, '0.3.0-rc.1', [APEMIND_DEFAULT_UPDATE_ORIGIN]).checkForUpdates(), /no installer for darwin-arm64/)
})

test('in-place download and installation are refused', async () => {
  const source = updater(fakeFetch({}).fetcher, '0.3.0-rc.1')
  await assert.rejects(source.downloadUpdate(), /browser/)
  assert.throws(() => { source.quitAndInstall() }, /installer/)
})
