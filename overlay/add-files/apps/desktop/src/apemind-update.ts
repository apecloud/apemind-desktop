/**
 * ApeMind Desktop updates from the ApeMind server's published download addresses (APEMIND-1195).
 *
 * The upstream updater reads an electron-updater feed on the DeepSeek download origin. ApeMind
 * publishes Desktop installers through the server instead: `GET /api/v2/public/desktop-release`
 * returns the current release tag and one installer URL per platform, configured by the platform
 * administrator. A check reads that endpoint on the signed-in server first and on the default
 * ApeMind origin second; an available update opens the installer URL for this platform in the
 * system browser, and the user runs the downloaded installer.
 *
 * `ApeMindReleaseUpdater` takes the place of electron-updater inside the upstream update
 * coordinator, so the upstream menu, settings indicator, schedule and dialogs stay unchanged.
 * This module imports neither Electron nor upstream runtime code so the overlay tests can load it.
 */
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'

/** Public release endpoint served by every ApeMind server. */
export const APEMIND_DESKTOP_RELEASE_PATH = '/api/v2/public/desktop-release'
/** Origin checked when no account is signed in or the signed-in server publishes no release. */
export const APEMIND_DEFAULT_UPDATE_ORIGIN = 'https://apemind.ai'
const REQUEST_TIMEOUT_MS = 15_000
const AUTH_STATUS_TIMEOUT_MS = 10_000
const MAX_RESPONSE_BYTES = 256 * 1024

/** Installer keys in the server's `desktop.assets` map. */
export type ApeMindDesktopAssetKey = 'mac-arm' | 'mac-intel' | 'windows'

/** The Desktop part of the server response that an update needs. */
export interface ApeMindDesktopRelease {
  /** Release tag, for example `v0.3.0-rc.1+apemind.169`. */
  readonly version: string
  readonly releaseUrl: string | null
  readonly assets: Readonly<Partial<Record<ApeMindDesktopAssetKey, string>>>
}

interface ParsedRelease {
  readonly core: readonly [number, number, number]
  readonly prerelease: readonly (string | number)[]
  readonly build: number
}

const IDENTIFIERS = String.raw`[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*`
const RELEASE_TAG = new RegExp(String.raw`^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(${IDENTIFIERS}))?(?:\+(${IDENTIFIERS}))?$`)

/**
 * Parse an ApeMind Desktop release tag or application version.
 * @param value - `v0.3.0-rc.1+apemind.169`, `0.3.0-rc.1+apemind.169` or `0.3.0-rc.1`.
 * @returns Semantic version fields with the `apemind.N` build number (0 when absent), or null.
 */
export function parseApeMindRelease(value: string): ParsedRelease | null {
  const match = RELEASE_TAG.exec(value.trim())
  if (match === null) return null
  const prerelease = match[4] === undefined ? [] : match[4].split('.').map(part => /^\d+$/.test(part) ? Number(part) : part)
  const build = /^apemind\.(\d+)$/.exec(match[5] ?? '')
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease,
    build: build === null ? 0 : Number(build[1]),
  }
}

function comparePrerelease(left: readonly (string | number)[], right: readonly (string | number)[]): number {
  if (left.length === 0 || right.length === 0) return right.length - left.length
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const a = left[index]
    const b = right[index]
    if (a === undefined) return -1
    if (b === undefined) return 1
    if (a === b) continue
    if (typeof a === 'number' && typeof b === 'number') return a - b
    if (typeof a === 'number') return -1
    if (typeof b === 'number') return 1
    return a < b ? -1 : 1
  }
  return 0
}

/**
 * Order two release tags: semantic version precedence first, then the ApeMind build number,
 * because every ApeMind release of one upstream version shares that version.
 * @param left - Release tag or version.
 * @param right - Release tag or version.
 * @returns Negative, zero or positive like `Array.prototype.sort`; null when either value is invalid.
 */
export function compareApeMindReleases(left: string, right: string): number | null {
  const a = parseApeMindRelease(left)
  const b = parseApeMindRelease(right)
  if (a === null || b === null) return null
  const core = [a.core[0] - b.core[0], a.core[1] - b.core[1], a.core[2] - b.core[2]].find(difference => difference !== 0)
  if (core !== undefined) return core
  return comparePrerelease(a.prerelease, b.prerelease) || a.build - b.build
}

/**
 * Release tag without the leading `v`, as shown in update dialogs.
 * @param tag - Server or embedded release tag.
 * @returns Display version.
 */
export function displayApeMindRelease(tag: string): string {
  return tag.trim().replace(/^v/, '')
}

function httpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  try {
    const url = new URL(value.trim())
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.username === '' && url.password === '' ? url.href : null
  } catch { return null }
}

/**
 * Origin of an ApeMind server address.
 * @param server - Server address saved by the CLI or configured for the build.
 * @returns The http(s) origin, or null for anything else.
 */
export function apemindServerOrigin(server: string): string | null {
  const url = httpUrl(server)
  return url === null ? null : new URL(url).origin
}

/**
 * Validate the Desktop part of `GET /api/v2/public/desktop-release`.
 * @param value - Parsed JSON body.
 * @returns The published release, or null when the server publishes none (disabled or no version).
 */
export function parseApeMindDesktopRelease(value: unknown): ApeMindDesktopRelease | null {
  if (typeof value !== 'object' || value === null) return null
  const desktop = (value as { desktop?: unknown }).desktop
  if (typeof desktop !== 'object' || desktop === null) return null
  const { enabled, version, release_url: releaseUrl, assets } = desktop as Record<string, unknown>
  if (enabled !== true || typeof version !== 'string' || parseApeMindRelease(version) === null) return null
  const installers: Partial<Record<ApeMindDesktopAssetKey, string>> = {}
  if (typeof assets === 'object' && assets !== null) {
    for (const key of ['mac-arm', 'mac-intel', 'windows'] as const) {
      const url = httpUrl((assets as Record<string, unknown>)[key])
      if (url !== null) installers[key] = url
    }
  }
  const release = httpUrl(releaseUrl)
  if (release === null && Object.keys(installers).length === 0) return null
  return { version: version.trim(), releaseUrl: release, assets: installers }
}

/**
 * Installer key for one platform and architecture.
 * @param platform - Node platform.
 * @param arch - Node architecture.
 * @returns The `desktop.assets` key, or null when ApeMind publishes no installer for the target.
 */
export function apemindDesktopAssetKey(platform: NodeJS.Platform, arch: string): ApeMindDesktopAssetKey | null {
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-arm' : arch === 'x64' ? 'mac-intel' : null
  if (platform === 'win32' && arch === 'x64') return 'windows'
  return null
}

/**
 * Download address for this machine: its installer, else the release page.
 * @param release - Published release.
 * @param platform - Node platform.
 * @param arch - Node architecture.
 * @returns The URL to open, or null when the release offers nothing for this machine.
 */
export function apemindDownloadUrl(release: ApeMindDesktopRelease, platform: NodeJS.Platform, arch: string): string | null {
  const key = apemindDesktopAssetKey(platform, arch)
  return (key === null ? undefined : release.assets[key]) ?? release.releaseUrl
}

/**
 * Read the signed-in server from `apemind auth status --format stream-json` output.
 * @param stdout - CLI standard output.
 * @returns The account's server origin, or null when signed out or unreadable.
 */
export function parseAuthStatusServer(stdout: string): string | null {
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue
    let event: unknown
    try { event = JSON.parse(line) } catch { continue /* Non-JSON lines are not the result event. */ }
    if (typeof event !== 'object' || event === null || (event as { type?: unknown }).type !== 'result') continue
    const data = (event as { data?: unknown }).data
    const account = typeof data === 'object' && data !== null ? (data as { account?: unknown }).account : undefined
    const server = typeof account === 'object' && account !== null ? (account as { server?: unknown }).server : undefined
    return typeof server === 'string' ? apemindServerOrigin(server) : null
  }
  return null
}

/**
 * Ask the bundled CLI, the owner of the Desktop account, which server is signed in.
 * @param cli - Absolute path of the bundled `apemind` binary.
 * @param env - Environment the Host passes to the CLI.
 * @returns The server origin, or null when signed out or when the CLI cannot answer.
 */
export function signedInApeMindServer(cli: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cli, ['auth', 'status', '--format', 'stream-json'],
      { env, timeout: AUTH_STATUS_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => { resolve(error === null ? parseAuthStatusServer(stdout) : null) })
  })
}

/**
 * Servers to check, in order: the signed-in server, then the default ApeMind origin, which is
 * consulted only when the signed-in server publishes no release.
 * @param signedIn - Signed-in server origin, or null.
 * @param configured - `APEMIND_DESKTOP_UPDATE_ORIGIN`, overriding the default origin.
 * @returns Distinct origins.
 */
export function apemindUpdateOrigins(signedIn: string | null, configured?: string): readonly string[] {
  const fallback = (configured === undefined ? null : apemindServerOrigin(configured)) ?? APEMIND_DEFAULT_UPDATE_ORIGIN
  return [...new Set([signedIn, fallback].filter((origin): origin is string => origin !== null))]
}

/**
 * Read the published release from one server.
 * @param fetcher - HTTP client; Desktop passes Electron's `net.fetch` so system proxies apply.
 * @param origin - Server origin.
 * @returns The published release, or null when the server publishes none.
 */
export async function fetchApeMindDesktopRelease(fetcher: typeof fetch, origin: string): Promise<ApeMindDesktopRelease | null> {
  const response = await fetcher(new URL(APEMIND_DESKTOP_RELEASE_PATH, origin).href, {
    headers: { accept: 'application/json' }, credentials: 'omit', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  // Servers older than the release endpoint answer 404: they publish nothing.
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`desktop update: ${origin} answered HTTP ${response.status}`)
  const body = await response.text()
  if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) throw new Error(`desktop update: ${origin} release response is too large`)
  return parseApeMindDesktopRelease(JSON.parse(body) as unknown)
}

/** Facts and effects the updater needs from the Desktop main process. */
export interface ApeMindUpdaterEnvironment {
  /** Release tag of the running build, or `app.getVersion()` for builds without one. */
  readonly currentRelease: string
  /** Servers to check, in order. */
  readonly origins: () => Promise<readonly string[]>
  /** HTTP client; Desktop passes Electron's `net.fetch` so system proxies apply. */
  readonly fetch: typeof fetch
  readonly platform: NodeJS.Platform
  readonly arch: string
}

/** The electron-updater check result fields the upstream coordinator reads. */
export interface ApeMindUpdateCheckResult {
  readonly isUpdateAvailable: boolean
  readonly updateInfo: {
    readonly version: string
    readonly files: readonly []
    readonly path: string
    readonly sha512: string
    readonly releaseDate: string
  }
  readonly versionInfo: ApeMindUpdateCheckResult['updateInfo']
}

/**
 * Release source with the electron-updater members the upstream update coordinator uses.
 * `checkForUpdates` reads the server release; the installer address of the last available release
 * is kept for the browser handoff. Downloads and in-place installation are not offered: the
 * coordinator never reaches them because Desktop opens the installer address instead.
 */
export class ApeMindReleaseUpdater extends EventEmitter {
  /** Written by the coordinator; downloads only start through the browser handoff. */
  autoDownload = false
  /** Written by the coordinator; nothing is installed on quit. */
  autoInstallOnAppQuit = false
  /** Written by the coordinator's channel selection; ApeMind servers publish one release for every channel. */
  channel: string | null = null
  allowDowngrade = false
  allowPrerelease = true
  private installer: { readonly version: string; readonly url: string } | undefined

  /** @param environment - Release identity, server list, HTTP client and platform. */
  constructor(private readonly environment: ApeMindUpdaterEnvironment) {
    super()
  }

  /**
   * Read the release published by the first server that publishes one. Only a server that answers
   * that it publishes nothing (404, disabled or empty) hands over to the next: a failing signed-in
   * server fails the check, so a private deployment that is briefly unreachable is never offered
   * the default origin's release.
   * @returns `isUpdateAvailable` by release-tag order and this machine's installer; the current
   *   release when no server publishes one. Rejects on the first server that fails to answer.
   */
  async checkForUpdates(): Promise<ApeMindUpdateCheckResult> {
    const { currentRelease, fetch: fetcher, platform, arch } = this.environment
    let release: ApeMindDesktopRelease | null = null
    for (const origin of await this.environment.origins()) {
      try {
        release = await fetchApeMindDesktopRelease(fetcher, origin)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(reason.includes(origin) ? reason : `desktop update: ${origin}: ${reason}`, { cause: error })
      }
      if (release !== null) break
    }
    const order = release === null ? 0 : compareApeMindReleases(release.version, currentRelease)
    if (order === null) throw new Error('desktop update: release version is invalid')
    const url = release === null ? null : apemindDownloadUrl(release, platform, arch)
    if (order > 0 && url === null) throw new Error(`desktop update: the server publishes no installer for ${platform}-${arch}`)
    const version = displayApeMindRelease(release === null || order <= 0 ? currentRelease : release.version)
    this.installer = order > 0 && url !== null ? { version, url } : undefined
    const updateInfo = { version, files: [] as const, path: '', sha512: '', releaseDate: '' }
    return { isUpdateAvailable: this.installer !== undefined, updateInfo, versionInfo: updateInfo }
  }

  /**
   * Installer address of the last available release.
   * @param version - Version the user confirmed.
   * @returns The URL, or undefined when that version is no longer the available release.
   */
  downloadUrl(version: string): string | undefined {
    return this.installer?.version === version ? this.installer.url : undefined
  }

  /**
   * Not offered: Desktop opens the installer address instead.
   * @returns Always rejects.
   */
  downloadUpdate(): Promise<string[]> {
    return Promise.reject(new Error('desktop update: ApeMind updates download through the browser'))
  }

  /** Not offered: the downloaded installer performs the update. */
  quitAndInstall(): void {
    throw new Error('desktop update: run the downloaded ApeMind Desktop installer to update')
  }
}

/**
 * Whether a checked release is newer than the running build, by release-tag order.
 * @param version - Checked release.
 * @param current - Running release.
 * @returns True only for a valid, strictly newer release.
 */
export function isNewerApeMindRelease(version: string, current: string): boolean {
  return (compareApeMindReleases(version, current) ?? 0) > 0
}
