/**
 * URL and SSRF Security Policy for Phase 5 (ADR-029).
 *
 * This module is pure, deterministic, and synchronous with zero I/O and zero
 * network calls. It implements Stage A static URL validation, canonicalisation,
 * public/private IP classification against IANA special-purpose address registries,
 * secret-bearing parameter scanning, and redirect target resolution.
 */

export interface CanonicalUrlResult {
  ok: true;
  canonicalUrl: string;
  scheme: 'http' | 'https';
  host: string;
  port: number;
  warnings: string[];
}

export interface UrlDenialResult {
  ok: false;
  code:
    | 'invalid_url'
    | 'unsupported_scheme'
    | 'invalid_port'
    | 'userinfo_disallowed'
    | 'fragment_disallowed'
    | 'host_denied'
    | 'private_literal'
    | 'secret_bearing_url';
  message: string;
}

export type UrlValidationResult = CanonicalUrlResult | UrlDenialResult;

export interface RedirectSuccessResult {
  ok: true;
  canonicalUrl: string;
  warnings: string[];
}

export interface RedirectDenialResult {
  ok: false;
  code: 'redirect_invalid_target' | 'redirect_origin_changed' | 'redirect_secret_bearing';
  message: string;
}

export type RedirectResolutionResult = RedirectSuccessResult | RedirectDenialResult;

/** Maximum length for input URLs and Location headers. */
export const MAX_URL_LENGTH = 2048;

/**
 * Denied host suffixes and special names (case-insensitive).
 */
const DENIED_HOST_NAMES = new Set(['localhost', 'local', 'internal', 'lan', 'home.arpa']);

const DENIED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa'];

/** Strongly secret-bearing parameter names that trigger outright rejection. */
const DENIED_SECRET_PARAM_NAMES = new Set([
  'password',
  'access_token',
  'refresh_token',
  'api_key',
  'client_secret',
  'session_token',
  'passwd',
  'secret',
  'auth_token'
]);

/** Ambiguous parameter names that produce an informational warning but stay RED. */
const AMBIGUOUS_PARAM_NAMES = new Set(['code', 'key', 'token']);

/** Well-known secret value patterns (JWTs, API keys). */
const SECRET_VALUE_PATTERNS = [
  // JWT pattern: eyJ... . eyJ... . ...
  /\beyJ[a-zA-Z0-9_-]{10,}\.eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/,
  // GitHub tokens
  /\b(?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{36,}\b/,
  // AWS Access Key ID
  /\bAKIA[0-9A-Z]{16}\b/,
  // Generic API key prefixes (sk-, sec-, etc.)
  /\b(?:sk|sec|priv)_[a-zA-Z0-9]{20,}\b/i
];

/**
 * Host-label opacity heuristic check (approved OP-12; warning only).
 * A label is opaque if length >= 24 ASCII chars, >= 12 distinct alphanumerics,
 * at least 1 ASCII letter and at least 1 ASCII digit.
 */
export function isHostOpaque(host: string): boolean {
  const labels = host.split('.');
  for (const label of labels) {
    if (label.length >= 24 && /^[a-zA-Z0-9-]+$/.test(label)) {
      const distinctChars = new Set(label.toLowerCase().replace(/[^a-z0-9]/g, ''));
      const hasLetter = /[a-zA-Z]/.test(label);
      const hasDigit = /[0-9]/.test(label);

      if (distinctChars.size >= 12 && hasLetter && hasDigit) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Validates whether an IPv4 address is globally routable public unicast.
 * Blocks RFC-1918 private, loopback, link-local (cloud metadata), carrier-grade NAT,
 * multicast, broadcast, and documentation ranges.
 */
function isPublicIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;

  const octets = parts.map((p) => {
    if (!/^\d+$/.test(p)) return -1;
    const n = Number.parseInt(p, 10);
    return n >= 0 && n <= 255 ? n : -1;
  });

  if (octets.some((o) => o === -1)) return false;
  const [a, b, c] = octets as [number, number, number, number];

  // 0.0.0.0/8 (Current network)
  if (a === 0) return false;
  // 10.0.0.0/8 (Private)
  if (a === 10) return false;
  // 100.64.0.0/10 (Carrier-Grade NAT)
  if (a === 100 && b >= 64 && b <= 127) return false;
  // 127.0.0.0/8 (Loopback)
  if (a === 127) return false;
  // 169.254.0.0/16 (Link-Local / Cloud Metadata e.g. 169.254.169.254)
  if (a === 169 && b === 254) return false;
  // 172.16.0.0/12 (Private)
  if (a === 172 && b >= 16 && b <= 31) return false;
  // 192.0.0.0/24 (IETF Protocol Assignments)
  if (a === 192 && b === 0 && c === 0) return false;
  // 192.0.2.0/24 (Documentation TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) return false;
  // 192.168.0.0/16 (Private)
  if (a === 192 && b === 168) return false;
  // 198.18.0.0/15 (Benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return false;
  // 198.51.100.0/24 (Documentation TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return false;
  // 203.0.113.0/24 (Documentation TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return false;
  // 224.0.0.0/4 (Multicast 224-239)
  if (a >= 224 && a <= 239) return false;
  // 240.0.0.0/4 (Reserved / Broadcast 240-255)
  if (a >= 240) return false;

  return true;
}

/**
 * Validates whether an IPv6 address string is a globally routable public unicast address.
 * Denies loopback (::1), unspecified (::), unique local (fc00::/7), link-local (fe80::/10),
 * multicast (ff00::/8), and transition forms (IPv4-mapped, NAT64, 6to4, Teredo).
 */
function isPublicIpv6(ip: string): boolean {
  // Strip enclosing brackets if present (e.g. [2001:db8::1])
  const clean = ip.replace(/^\[|\]$/g, '').toLowerCase();

  // Deny IPv4-mapped (::ffff:0:0/96 or ::ffff:192.0.2.1)
  if (clean.startsWith('::ffff:') || clean.includes('::ffff:')) return false;
  // Deny IPv4-compatible (::192.0.2.1)
  if (clean.includes('.')) return false;
  // Deny Unspecified (::)
  if (clean === '::') return false;
  // Deny Loopback (::1)
  if (clean === '::1') return false;
  // Deny Unique Local (fc00::/7 -> fc.. or fd..)
  if (clean.startsWith('fc') || clean.startsWith('fd')) return false;
  // Deny Link-Local (fe80::/10 -> fe8, fe9, fea, feb)
  if (/^fe[89ab]/.test(clean)) return false;
  // Deny Site-Local deprecated (fec0::/10)
  if (/^fec[0-9a-f]/.test(clean)) return false;
  // Deny Multicast (ff00::/8)
  if (clean.startsWith('ff')) return false;
  // Deny NAT64 (64:ff9b::/96 and 64:ff9b:1::/48)
  if (clean.startsWith('64:ff9b:')) return false;
  // Deny Teredo (2001::/32)
  if (clean.startsWith('2001:0:') || clean.startsWith('2001::')) return false;
  // Deny 6to4 (2002::/16)
  if (clean.startsWith('2002:')) return false;
  // Deny Documentation (2001:db8::/32)
  if (clean.startsWith('2001:db8:')) return false;
  // Deny Discard (100::/64)
  if (clean.startsWith('100::') || clean.startsWith('100:0:')) return false;

  // Must be in Global Unicast: 2000::/3 (first hex digit 2 or 3)
  const firstChar = clean[0];
  if (firstChar !== '2' && firstChar !== '3') {
    return false;
  }

  return true;
}

/**
 * Authoritative IP address classification against IANA special-purpose registries.
 * Returns true if and only if the IP is a globally routable public unicast address.
 */
export function isPublicIpAddress(ip: string): boolean {
  if (ip.includes(':')) {
    return isPublicIpv6(ip);
  }
  return isPublicIpv4(ip);
}

/**
 * Checks if a hostname is an IP literal (IPv4 or IPv6).
 */
export function isIpLiteral(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '');
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)) {
    return true;
  }
  if (clean.includes(':')) {
    return true;
  }
  return false;
}

/**
 * Scans a string or URL query parameters for secret-bearing patterns.
 */
function scanForSecrets(
  searchParams: URLSearchParams,
  fullUrlText: string
): { hasDeniedSecret: boolean; warnings: string[] } {
  const warnings: string[] = [];

  // 1. Check query parameter names
  for (const [key, value] of searchParams.entries()) {
    const lowerKey = key.toLowerCase();
    if (DENIED_SECRET_PARAM_NAMES.has(lowerKey)) {
      return { hasDeniedSecret: true, warnings: [] };
    }
    if (AMBIGUOUS_PARAM_NAMES.has(lowerKey)) {
      warnings.push(`ambiguous_secret_param_${lowerKey}`);
    }
    // Check if parameter value matches a secret pattern
    for (const pattern of SECRET_VALUE_PATTERNS) {
      if (pattern.test(value)) {
        return { hasDeniedSecret: true, warnings: [] };
      }
    }
  }

  // 2. Check full text against secret value patterns
  for (const pattern of SECRET_VALUE_PATTERNS) {
    if (pattern.test(fullUrlText)) {
      return { hasDeniedSecret: true, warnings: [] };
    }
  }

  return { hasDeniedSecret: false, warnings };
}

/**
 * Validates and canonicalises a URL according to Stage A static policy (pure, no I/O).
 *
 * Enforces:
 * - Length <= 2048 characters
 * - No whitespace, control characters, or backslashes
 * - Scheme must be http or https
 * - Default port rules (http:80 only, https:443 only; mismatch denied)
 * - No userinfo
 * - No fragment (fragments in input URLs are rejected, not stripped)
 * - Host denials (localhost, local, internal, single-label)
 * - Public IP literal check if host is an IP
 * - Secret-bearing URL scanning
 */
export function canonicalizeUrl(rawUrl: string): UrlValidationResult {
  // 1. Basic length and string checks
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > MAX_URL_LENGTH) {
    return {
      ok: false,
      code: 'invalid_url',
      message: 'The URL must be a non-empty string of at most 2,048 characters.'
    };
  }

  // Reject whitespace, control characters, backslashes
  if (/[\s\r\n\t\0\x01-\x1f\x7f-\x9f\\]/.test(rawUrl)) {
    return {
      ok: false,
      code: 'invalid_url',
      message: 'The URL contains invalid whitespace, control characters, or backslashes.'
    };
  }

  // 2. Reject fragments outright for input URLs (D3, OP-1)
  if (rawUrl.includes('#')) {
    return {
      ok: false,
      code: 'fragment_disallowed',
      message: 'URL fragments (#) are disallowed.'
    };
  }

  // 3. Parse with WHATWG URL
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      code: 'invalid_url',
      message: 'The URL could not be parsed.'
    };
  }

  // 4. Reject userinfo
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: 'userinfo_disallowed',
      message: 'Userinfo credentials in URLs are disallowed.'
    };
  }

  // 5. Scheme checks: strictly http or https
  const scheme = parsed.protocol.replace(':', '').toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    return {
      ok: false,
      code: 'unsupported_scheme',
      message: 'Only http and https protocols are supported.'
    };
  }

  // 6. Port checks (D6: http on 80 only, https on 443 only; mismatches denied)
  const portStr = parsed.port;
  let port: number;

  if (scheme === 'http') {
    if (portStr && portStr !== '80') {
      return {
        ok: false,
        code: 'invalid_port',
        message: 'HTTP is only permitted on port 80.'
      };
    }
    port = 80;
  } else {
    // https
    if (portStr && portStr !== '443') {
      return {
        ok: false,
        code: 'invalid_port',
        message: 'HTTPS is only permitted on port 443.'
      };
    }
    port = 443;
  }

  // 7. Hostname rules
  const host = parsed.hostname.toLowerCase().replace(/\.$/, ''); // strip trailing dot
  if (!host) {
    return {
      ok: false,
      code: 'host_denied',
      message: 'The URL host is empty or invalid.'
    };
  }

  // Deny special hostnames
  if (DENIED_HOST_NAMES.has(host)) {
    return {
      ok: false,
      code: 'host_denied',
      message: `Access to '${host}' is denied.`
    };
  }

  for (const suffix of DENIED_HOST_SUFFIXES) {
    if (host.endsWith(suffix)) {
      return {
        ok: false,
        code: 'host_denied',
        message: `Access to hosts ending in '${suffix}' is denied.`
      };
    }
  }

  // Deny single-label hosts (no dot in hostname, e.g. 'router', 'nas')
  // Note: IPv6 literals contain colons, not dots, handled below
  if (!host.includes('.') && !host.includes(':')) {
    return {
      ok: false,
      code: 'host_denied',
      message: 'Single-label local hostnames are denied.'
    };
  }

  // RFC 1035 / RFC 1123: labels max 63 chars, total hostname max 253 chars
  if (!host.includes(':')) {
    if (host.length > 253) {
      return {
        ok: false,
        code: 'host_denied',
        message: 'Hostname exceeds maximum RFC 1035 length (253 characters).'
      };
    }
    const labels = host.split('.');
    for (const label of labels) {
      if (label.length > 63) {
        return {
          ok: false,
          code: 'host_denied',
          message: 'Hostname label exceeds maximum RFC 1035 length (63 characters).'
        };
      }
    }
  }

  // 8. IP literal classification
  if (isIpLiteral(host)) {
    if (!isPublicIpAddress(host)) {
      return {
        ok: false,
        code: 'private_literal',
        message: 'Private, loopback, link-local, or transition IP literals are denied.'
      };
    }
  }

  // 9. Secret-bearing scan
  const { hasDeniedSecret, warnings } = scanForSecrets(parsed.searchParams, rawUrl);
  if (hasDeniedSecret) {
    return {
      ok: false,
      code: 'secret_bearing_url',
      message: 'The URL contains prohibited credential or secret-bearing parameters.'
    };
  }

  // 10. Host opacity heuristic check (advisory warning)
  if (isHostOpaque(host)) {
    warnings.push('host_label_opaque');
  }

  // Construct canonical URL string (omits default port)
  const canonicalUrl = `${scheme}://${host}${parsed.pathname}${parsed.search}`;

  return {
    ok: true,
    canonicalUrl,
    scheme: scheme as 'http' | 'https',
    host,
    port,
    warnings
  };
}

/**
 * Resolves a redirect Location header against the current request URL (OP-1).
 *
 * Sequence:
 * 1. Bounded checks on raw Location, scan raw Location for secrets first.
 * 2. Strip fragment at first '#'.
 * 3. Resolve and canonicalise against currentUrl.
 * 4. Scan canonical target for secrets again.
 * 5. Verify origin is identical to currentUrl origin (D5: no cross-origin, no upgrade/downgrade).
 */
export function resolveRedirectTarget(
  rawLocation: string,
  currentUrl: string
): RedirectResolutionResult {
  // 1. Raw header checks
  if (
    typeof rawLocation !== 'string' ||
    rawLocation.length === 0 ||
    rawLocation.length > MAX_URL_LENGTH
  ) {
    return {
      ok: false,
      code: 'redirect_invalid_target',
      message: 'The redirect Location header is empty, invalid, or exceeds the length limit.'
    };
  }

  // Reject whitespace, control characters, backslashes
  if (/[\s\r\n\t\0\x01-\x1f\x7f-\x9f\\]/.test(rawLocation)) {
    return {
      ok: false,
      code: 'redirect_invalid_target',
      message: 'The redirect Location header contains whitespace or control characters.'
    };
  }

  // Deny secrets in raw Location (including in fragment)
  for (const pattern of SECRET_VALUE_PATTERNS) {
    if (pattern.test(rawLocation)) {
      return {
        ok: false,
        code: 'redirect_secret_bearing',
        message: 'The redirect target contains prohibited secret-bearing values.'
      };
    }
  }

  // 2. Strip fragment
  const fragmentIdx = rawLocation.indexOf('#');
  const locationNoFragment = fragmentIdx === -1 ? rawLocation : rawLocation.slice(0, fragmentIdx);

  if (locationNoFragment.length === 0) {
    // Fragment only redirect -> resolves to currentUrl
    return {
      ok: true,
      canonicalUrl: currentUrl,
      warnings: []
    };
  }

  // 3. Resolve against current URL
  let resolvedUrl: string;
  try {
    const resolved = new URL(locationNoFragment, currentUrl);
    resolvedUrl = resolved.toString();
  } catch {
    return {
      ok: false,
      code: 'redirect_invalid_target',
      message: 'The redirect Location could not be resolved against current URL.'
    };
  }

  // 4. Canonicalise resolved URL
  const canonicalOutcome = canonicalizeUrl(resolvedUrl);
  if (!canonicalOutcome.ok) {
    if (canonicalOutcome.code === 'secret_bearing_url') {
      return {
        ok: false,
        code: 'redirect_secret_bearing',
        message: 'The resolved redirect target contains secret parameters.'
      };
    }
    return {
      ok: false,
      code: 'redirect_invalid_target',
      message: canonicalOutcome.message
    };
  }

  // 5. Origin check: Origin must be strictly equal to currentUrl origin (D5)
  let currentParsed: URL;
  try {
    currentParsed = new URL(currentUrl);
  } catch {
    return {
      ok: false,
      code: 'redirect_invalid_target',
      message: 'Current URL is malformed.'
    };
  }

  const currentOrigin =
    `${currentParsed.protocol}//${currentParsed.hostname}:${currentParsed.port || (currentParsed.protocol === 'https:' ? '443' : '80')}`.toLowerCase();
  const targetOrigin =
    `${canonicalOutcome.scheme}://${canonicalOutcome.host}:${canonicalOutcome.port}`.toLowerCase();

  if (currentOrigin !== targetOrigin) {
    return {
      ok: false,
      code: 'redirect_origin_changed',
      message: 'Cross-origin redirects and protocol upgrades/downgrades are denied.'
    };
  }

  return {
    ok: true,
    canonicalUrl: canonicalOutcome.canonicalUrl,
    warnings: canonicalOutcome.warnings
  };
}
