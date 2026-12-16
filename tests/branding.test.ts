import test from 'node:test'
import assert from 'node:assert/strict'
import {
  customPlatformName, loadBranding, mergeBranding, parseDeploymentSettings, serverOrigin,
} from '../overlay/add-files/packages/credentials/apemind-login/src/branding.ts'

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

type Route = { status?: number, type?: string, body: string | Buffer, url?: string }

/** A fetch stand-in serving fixed routes and recording every requested URL. */
function fakeFetch(routes: Record<string, Route>) {
  const requested: string[] = []
  const fetcher = (async (input: URL | string, init?: RequestInit) => {
    const url = String(input)
    requested.push(url)
    assert.equal(init?.credentials, 'omit')
    const route = routes[url]
    if (!route) return new Response('not found', { status: 404 })
    const response = new Response(route.body, { status: route.status ?? 200, headers: { 'content-type': route.type ?? 'application/json' } })
    Object.defineProperty(response, 'url', { value: route.url ?? url })
    return response
  }) as typeof fetch
  return { fetcher, requested }
}

test('deployment settings are read as literals, never evaluated', () => {
  const helm = 'globalThis.APEMIND_CONFIG = {\n  title: "Customer Portal",\n  logo_short: "/brand/logo-short.svg",\n  favicon: "",\n};'
  assert.deepEqual(parseDeploymentSettings(helm), { title: 'Customer Portal', logo_short: '/brand/logo-short.svg' })
  const defaults = "globalThis.APEMIND_CONFIG = {\n  title: 'ApeMind',\n  logo_short: '',\n  subtitle: 'x',\n};"
  assert.deepEqual(parseDeploymentSettings(defaults), { title: 'ApeMind', logo_short: '' })
  assert.deepEqual(parseDeploymentSettings("title: 'It\\'s ours'"), { title: "It's ours" })
  assert.deepEqual(parseDeploymentSettings('title: computeTitle()'), {})
})

test('saved branding overrides deployment defaults; blanks inherit', () => {
  assert.deepEqual(
    mergeBranding({ title: 'OEM', logo_short: '/old.svg' }, { title: 'Saved', logo_short: '  ' }),
    { title: 'Saved', logo_short: '/old.svg' },
  )
  assert.deepEqual(mergeBranding({}, {}), { title: null, logo_short: null })
})

test('ApeMind and its editions keep the default name', () => {
  assert.equal(customPlatformName(null), null)
  assert.equal(customPlatformName('ApeMind'), null)
  assert.equal(customPlatformName('ApeMind Enterprise'), null)
  assert.equal(customPlatformName(' Acme AI '), 'Acme AI')
  assert.equal(customPlatformName('ApeMindful'), 'ApeMindful')
})

test('only http(s) server addresses without credentials have an origin', () => {
  assert.equal(serverOrigin('https://kb.example.com/console/'), 'https://kb.example.com')
  assert.equal(serverOrigin('http://10.0.0.5:8000'), 'http://10.0.0.5:8000')
  assert.equal(serverOrigin('file:///etc/passwd'), null)
  assert.equal(serverOrigin('https://user:pass@kb.example.com'), null)
  assert.equal(serverOrigin('not a url'), null)
})

test('loads the saved title and turns a same-origin compact logo into a data URI', async () => {
  const { fetcher, requested } = fakeFetch({
    'https://kb.example.com/settings.js': { type: 'application/javascript', body: 'globalThis.APEMIND_CONFIG = { title: "OEM", logo_short: "" };' },
    'https://kb.example.com/api/v2/branding': { body: JSON.stringify({ title: 'Acme AI', logo_short: '/api/v2/branding/assets/logo_short?v=3' }) },
    'https://kb.example.com/api/v2/branding/assets/logo_short?v=3': { type: 'image/png', body: PNG },
  })
  const view = await loadBranding('https://kb.example.com', fetcher)
  assert.deepEqual(view, { server: 'https://kb.example.com', title: 'Acme AI', mark: `data:image/png;base64,${PNG.toString('base64')}` })
  assert.ok(requested.every(url => url.startsWith('https://kb.example.com/')))
})

test('falls back to the deployment defaults when the server has no branding API', async () => {
  const { fetcher } = fakeFetch({
    'https://kb.example.com/settings.js': { type: 'application/javascript', body: 'globalThis.APEMIND_CONFIG = { title: "Customer Portal", logo_short: "data:image/png;base64,iVBORw0KGgo=" };' },
    'https://kb.example.com/api/v2/branding': { type: 'text/html', body: '<!doctype html>' },
  })
  assert.deepEqual(await loadBranding('https://kb.example.com', fetcher), {
    server: 'https://kb.example.com', title: 'Customer Portal', mark: 'data:image/png;base64,iVBORw0KGgo=',
  })
})

test('a default ApeMind server keeps the ApeMind name and mark', async () => {
  const { fetcher } = fakeFetch({
    'https://apemind.ai/settings.js': { type: 'application/javascript', body: "globalThis.APEMIND_CONFIG = { title: 'ApeMind', logo_short: '' };" },
    'https://apemind.ai/api/v2/branding': { body: JSON.stringify({ title: null, logo_short: null }) },
  })
  assert.deepEqual(await loadBranding('https://apemind.ai', fetcher), { server: 'https://apemind.ai', title: null, mark: null })
})

test('rejects plaintext cross-origin logos, non-image answers and oversized images', async () => {
  for (const [logo, route] of [
    ['http://cdn.example.net/logo.png', { type: 'image/png', body: PNG }],
    ['/logo.html', { type: 'text/html', body: '<svg onload=alert(1)>' }],
    ['/big.png', { type: 'image/png', body: Buffer.alloc(600 * 1024) }],
    ['javascript:alert(1)', { type: 'image/png', body: PNG }],
  ] as const) {
    const target = new URL(logo, 'http://10.0.0.5:8000/').href
    const { fetcher } = fakeFetch({
      'http://10.0.0.5:8000/api/v2/branding': { body: JSON.stringify({ title: 'Acme AI', logo_short: logo }) },
      [target]: route,
    })
    assert.deepEqual(await loadBranding('http://10.0.0.5:8000', fetcher), { server: 'http://10.0.0.5:8000', title: 'Acme AI', mark: null }, logo)
  }
})

test('an unreachable server rejects so the caller keeps its last branding; a non-http address keeps the defaults', async () => {
  const fetcher = (async () => { throw new TypeError('fetch failed') }) as typeof fetch
  await assert.rejects(loadBranding('https://down.example.com', fetcher))
  assert.deepEqual(await loadBranding('ftp://x', fetcher), { server: 'ftp://x', title: null, mark: null })
})

test('one reachable source is enough: the other layer keeps the default', async () => {
  const fetcher = (async (input: URL | string) => {
    if (String(input).endsWith('/settings.js')) throw new TypeError('fetch failed')
    return new Response(JSON.stringify({ title: 'Acme AI', logo_short: null }), { headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  assert.deepEqual(await loadBranding('https://kb.example.com', fetcher), { server: 'https://kb.example.com', title: 'Acme AI', mark: null })
})
