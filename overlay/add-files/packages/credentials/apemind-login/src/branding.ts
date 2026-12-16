/**
 * Public branding of the connected ApeMind server (APEMIND-1187).
 *
 * ApeMind Web resolves its brand in two layers: the deployment defaults in
 * `/settings.js` (Helm `frontend.*`), overridden by the administrator's saved
 * values from `GET /api/v2/branding`. Desktop reads the same two public
 * sources so the sidebar, home and settings show the platform name and compact
 * logo the server is configured with. Nothing here is a secret and no
 * credential is sent; images become data URIs so the renderer never loads a
 * remote origin.
 */
import type { BrandingView } from './types.ts'

const REQUEST_TIMEOUT_MS = 8_000
const MAX_TEXT_BYTES = 128 * 1024
const MAX_IMAGE_BYTES = 512 * 1024
const MAX_TITLE_LENGTH = 80
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'])
const DATA_IMAGE = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml));base64,([A-Za-z0-9+/]+={0,2})$/

/** The branding fields Desktop presents. */
export interface BrandingFields {
  title?: string | null
  logo_short?: string | null
}

type Fetch = typeof fetch

/** Origin of an ApeMind server address, or null when it is not an http(s) URL. */
export function serverOrigin(server: string): string | null {
  try {
    const url = new URL(server)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null
    return url.origin
  } catch { return null }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/**
 * Read `title` and `logo_short` from the deployment `settings.js` without
 * evaluating it: only plain quoted string literals are accepted.
 * @param source - body of `/settings.js`.
 * @returns the string values found; missing or non-literal values are omitted.
 */
export function parseDeploymentSettings(source: string): BrandingFields {
  const fields: BrandingFields = {}
  for (const key of ['title', 'logo_short'] as const) {
    const match = new RegExp(`(?:^|[\\s,{])${key}\\s*:\\s*(['"])((?:\\\\.|(?!\\1)[^\\\\\\r\\n])*)\\1`, 'm').exec(source)
    if (match) fields[key] = match[2]!.replace(/\\(.)/g, '$1')
  }
  return fields
}

/**
 * Saved non-blank values override the deployment defaults, as in ApeMind Web.
 * @param deployment - values from `/settings.js`.
 * @param saved - values from `/api/v2/branding`.
 * @returns the effective fields.
 */
export function mergeBranding(deployment: BrandingFields, saved: BrandingFields): BrandingFields {
  return {
    title: text(saved.title) ?? text(deployment.title),
    logo_short: text(saved.logo_short) ?? text(deployment.logo_short),
  }
}

/**
 * The platform name to display, or null when the server keeps the ApeMind
 * default ("ApeMind" or an ApeMind edition name), matching ApeMind Web.
 * @param title - effective title.
 * @returns the custom name or null.
 */
export function customPlatformName(title: string | null | undefined): string | null {
  const value = text(title)
  if (!value || /^ApeMind(\s|$)/.test(value)) return null
  return value.slice(0, MAX_TITLE_LENGTH)
}

async function readLimited(response: Response, limit: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (declared > limit) throw new Error('response too large')
  if (!response.body) return Buffer.alloc(0)
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength
    if (total > limit) throw new Error('response too large')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

async function get(fetcher: Fetch, url: URL, accept: string, limit: number, signal: AbortSignal): Promise<{ body: Buffer, type: string } | null> {
  const response = await fetcher(url, { headers: { accept }, credentials: 'omit', redirect: 'follow', signal })
  if (!response.ok) return null
  // A redirect may not leave for a plaintext origin other than the server's.
  if (response.url) {
    const final = new URL(response.url)
    if (final.origin !== url.origin && final.protocol !== 'https:') return null
  }
  const type = (response.headers.get('content-type') ?? '').split(';', 1)[0]!.trim().toLowerCase()
  return { body: await readLimited(response, limit), type }
}

/**
 * Turn a branding image reference into a data URI the renderer can show.
 * Accepts inline data images, same-origin paths and HTTPS URLs.
 */
async function imageData(fetcher: Fetch, origin: string, value: string, signal: AbortSignal): Promise<string | null> {
  const inline = DATA_IMAGE.exec(value)
  if (inline) return Buffer.from(inline[2]!, 'base64').byteLength <= MAX_IMAGE_BYTES ? value : null
  let url: URL
  try { url = new URL(value, `${origin}/`) } catch { return null }
  if (url.username || url.password) return null
  if (url.origin !== origin && url.protocol !== 'https:') return null
  const image = await get(fetcher, url, 'image/*', MAX_IMAGE_BYTES, signal)
  if (!image || !IMAGE_TYPES.has(image.type) || image.body.byteLength === 0) return null
  return `data:${image.type};base64,${image.body.toString('base64')}`
}

/**
 * Load the effective public branding of an ApeMind server.
 * Each source fails independently: an unreachable `settings.js` or a server
 * without the branding API simply keeps the ApeMind default for that layer.
 * When neither source can be reached at all (offline, timeout), the read
 * rejects instead, so the caller keeps the last known branding rather than
 * caching the ApeMind defaults as if the server had no customization.
 * @param server - the connected server address.
 * @param fetcher - fetch implementation (tests inject one).
 * @returns the branding view; null fields keep the ApeMind default.
 * @throws when the server could not be reached for either source.
 */
export async function loadBranding(server: string, fetcher: Fetch = fetch): Promise<BrandingView> {
  const origin = serverOrigin(server)
  if (!origin) return { server, title: null, mark: null }
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  let unreachable = 0
  const read = async (path: string, accept: string): Promise<string | null> => {
    try {
      const result = await get(fetcher, new URL(path, `${origin}/`), accept, MAX_TEXT_BYTES, signal)
      return result ? result.body.toString('utf8') : null
    } catch { unreachable += 1; return null }
  }
  const [settings, saved] = await Promise.all([
    read('/settings.js', 'application/javascript, text/javascript, */*;q=0.1'),
    read('/api/v2/branding', 'application/json'),
  ])
  if (unreachable === 2) throw new Error('ApeMind server branding unreachable')
  let savedFields: BrandingFields = {}
  if (saved) {
    try {
      const value = JSON.parse(saved) as unknown
      if (value && typeof value === 'object' && !Array.isArray(value)) savedFields = value as BrandingFields
    } catch { /* A non-JSON answer (an older server's SPA fallback) keeps the defaults. */ }
  }
  const fields = mergeBranding(settings ? parseDeploymentSettings(settings) : {}, savedFields)
  let mark: string | null = null
  if (fields.logo_short) {
    try { mark = await imageData(fetcher, origin, fields.logo_short, signal) } catch { mark = null }
  }
  return { server, title: customPlatformName(fields.title), mark }
}
