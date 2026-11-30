import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isIP } from 'node:net'

/**
 * Plaintext HTTP support for private deployments, mirroring the bundled CLI
 * contract: a remote http:// server is only reachable when the user explicitly
 * opts in. Loopback (127.0.0.1/localhost) stays exempt exactly like the CLI.
 */
export function plaintextRemoteHost(server: string | undefined | null): string | null {
  if (!server) return null
  let url: URL
  try { url = new URL(server) } catch { return null }
  if (url.protocol !== 'http:') return null
  const host = url.hostname.replace(/\.$/, '').toLowerCase()
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return null
  return host
}

function storePath(): string {
  const home = process.env.APEMIND_CONFIG_DIR
    ?? (process.platform === 'win32'
      ? join(process.env.APPDATA ?? join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming'), 'apemind')
      : join(process.env.HOME ?? '.', '.config', 'apemind'))
  return join(home, 'plaintext-http.json')
}

/** Persisted per-user opt-in list, one entry per host. Content is non-sensitive. */
export function approvedPlaintextHosts(): string[] {
  try {
    const parsed = JSON.parse(readFileSync(storePath(), 'utf8')) as { hosts?: unknown }
    if (!Array.isArray(parsed.hosts)) return []
    return parsed.hosts.filter((host): host is string => typeof host === 'string')
  } catch {
    return []
  }
}

export function approvePlaintextHost(host: string): void {
  const normalized = host.replace(/\.$/, '').toLowerCase()
  if (!normalized || normalized.includes('/') || normalized.includes('*')) {
    throw new Error('invalid plaintext host')
  }
  const hosts = new Set(approvedPlaintextHosts())
  hosts.add(normalized)
  const path = storePath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ hosts: [...hosts].sort() }, null, 2) + '\n', { mode: 0o600 })
}

export function plaintextHostApproved(host: string): boolean {
  return approvedPlaintextHosts().includes(host.replace(/\.$/, '').toLowerCase())
}

/**
 * CLI whitelist environment: the CLI matches exact hosts, IPs and CIDRs.
 * Desktop approves exact hostnames/IPs only; forwarding the approved list is
 * enough for the CLI to accept the connection.
 */
export function plaintextCliEnv(): Record<string, string> {
  const hosts = approvedPlaintextHosts()
  return hosts.length ? { APEMIND_INSECURE_HTTP_HOSTS: hosts.join(',') } : {}
}

export function validPlaintextHost(host: string): boolean {
  const normalized = host.replace(/\.$/, '').toLowerCase()
  if (!normalized || normalized.length > 253 || normalized.includes('/') || normalized.includes('*')) return false
  if (isIP(normalized)) return true
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(normalized)
}
