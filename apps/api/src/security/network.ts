import { isIP } from 'node:net';

/**
 * Pure network-identity helpers for the local API trust boundary (ADR-017).
 *
 * Nothing here performs I/O. Every function fails closed: anything that does
 * not match an expected, strict form is treated as not allowed.
 */

/** Hostnames that always identify this machine. IPv6 is kept in bracketed form, as in a Host header. */
export const LOOPBACK_HOST_NAMES: ReadonlyArray<string> = ['localhost', '127.0.0.1', '[::1]'];

/** Default browser origins allowed to call the API: the Vite dev server on loopback. */
export const DEFAULT_ALLOWED_ORIGINS = 'http://127.0.0.1:5173,http://localhost:5173';

const HOSTNAME_PATTERN = /^(\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)$/;
const HOST_HEADER_PATTERN = /^(\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?$/;

/**
 * True only for loopback addresses: 127.0.0.0/8, ::1 (in any spelling), and
 * IPv4-mapped IPv6 loopback. Wildcard addresses (0.0.0.0, ::) are NOT
 * loopback - binding them exposes the service on every interface.
 */
export function isLoopbackAddress(address: string): boolean {
  const family = isIP(address);

  if (family === 4) {
    return address.split('.')[0] === '127';
  }

  if (family === 6) {
    let canonical: string;

    try {
      // The WHATWG URL parser normalises every IPv6 spelling to one canonical form.
      canonical = new URL(`http://[${address}]`).hostname;
    } catch {
      // Includes zone-scoped addresses (fe80::1%eth0): fail closed.
      return false;
    }

    return canonical === '[::1]' || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(canonical);
  }

  return false;
}

/**
 * Parse a Host header into a normalised hostname (lowercase, IPv6 kept in
 * brackets, port removed). Returns undefined for anything that is not a plain
 * host[:port] - userinfo, paths, whitespace, an out-of-range port, etc.
 */
export function parseHostHeader(value: string | undefined): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 255) {
    return undefined;
  }

  const match = HOST_HEADER_PATTERN.exec(value.toLowerCase());

  if (match === null) {
    return undefined;
  }

  const portText = match[2];

  if (portText !== undefined) {
    const port = Number(portText);

    if (port < 1 || port > 65535) {
      return undefined;
    }
  }

  return match[1];
}

/** Build the Host allowlist: loopback names plus explicitly configured extras. */
export function buildHostAllowlist(extraHostnames: ReadonlyArray<string>): ReadonlySet<string> {
  return new Set<string>([...LOOPBACK_HOST_NAMES, ...extraHostnames]);
}

export interface ParsedList {
  values: string[];
  invalid: string[];
}

function splitList(raw: string): string[] {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Parse ULTRON_ALLOWED_HOSTS: comma-separated bare hostnames or IP literals
 * (IPv6 in brackets), lowercase, no ports, no wildcards.
 */
export function parseHostnameList(raw: string): ParsedList {
  const values: string[] = [];
  const invalid: string[] = [];

  for (const entry of splitList(raw)) {
    if (HOSTNAME_PATTERN.test(entry)) {
      values.push(entry);
    } else {
      invalid.push(entry);
    }
  }

  return { values, invalid };
}

/**
 * Parse ULTRON_ALLOWED_ORIGINS: comma-separated http(s) origins in canonical
 * form (scheme://host[:port], no path, no credentials, no wildcard). Only the
 * exact canonical string is accepted so request matching can be a plain
 * set lookup.
 */
export function parseOriginList(raw: string): ParsedList {
  const values: string[] = [];
  const invalid: string[] = [];

  for (const entry of splitList(raw)) {
    let canonical: string | undefined;

    try {
      const url = new URL(entry);

      if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin === entry) {
        canonical = url.origin;
      }
    } catch {
      canonical = undefined;
    }

    if (canonical === undefined) {
      invalid.push(entry);
    } else {
      values.push(canonical);
    }
  }

  return { values, invalid };
}
