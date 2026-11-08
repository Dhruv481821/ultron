import * as http from 'node:http';
import * as https from 'node:https';
import * as dns from 'node:dns/promises';
import * as zlib from 'node:zlib';
import { isPublicIpAddress, resolveRedirectTarget } from './url-policy.js';

export const MAX_BODY_SIZE_BYTES = 2 * 1024 * 1024; // 2 MiB (D10)
export const MAX_REDIRECTS = 5; // At most 5 redirects (6 GET requests total)
export const DEFAULT_FETCH_TIMEOUT_MS = 18_000; // 18s sub-deadline (OP-2)
export const DEFAULT_IDLE_TIMEOUT_MS = 5_000; // 5s idle timeout

export const ALLOWED_CONTENT_TYPES: ReadonlyArray<string> = [
  'text/html',
  'application/xhtml+xml',
  'text/plain'
];

export interface FetchSuccess {
  ok: true;
  finalUrl: string;
  statusCode: number;
  contentType: string;
  body: string;
  redirectCount: number;
}

export interface FetchFailure {
  ok: false;
  code:
    | 'dns_failed'
    | 'private_resolved'
    | 'tls_failed'
    | 'redirect_limit'
    | 'redirect_origin_changed'
    | 'redirect_secret_bearing'
    | 'redirect_invalid_target'
    | 'too_large'
    | 'unsupported_content_type'
    | 'unsupported_encoding'
    | 'timeout'
    | 'cancelled'
    | 'fetch_failed';
  message: string;
}

export type FetchResult = FetchSuccess | FetchFailure;

export interface DnsAddress {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsAddress[]>;

export interface FetcherOptions {
  timeoutMs?: number;
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  dnsLookup?: DnsLookupFn;
  /** Injected transport for unit testing without live network connections */
  transport?: typeof http.request | typeof https.request;
}

/**
 * Default production DNS lookup: resolves all IPv4 and IPv6 addresses.
 */
export async function defaultDnsLookup(hostname: string): Promise<DnsAddress[]> {
  try {
    const results = await dns.lookup(hostname, { all: true });
    return results.map((r) => ({ address: r.address, family: r.family }));
  } catch {
    throw new Error('dns_failed');
  }
}

/**
 * Validate that all resolved IP addresses are globally routable public IPs (Stage B SSRF check).
 * If any IP is private/internal, fails closed with private_resolved (D6, OP-1).
 */
export function validateResolvedAddresses(addresses: DnsAddress[]): DnsAddress {
  if (!addresses || addresses.length === 0) {
    throw new Error('dns_failed');
  }

  for (const addr of addresses) {
    if (!isPublicIpAddress(addr.address)) {
      throw new Error('private_resolved');
    }
  }

  // Return the first validated public IP to pin the connection
  return addresses[0]!;
}

/**
 * Controlled Pinned-IP Fetcher (Phase 5a Milestone M4, ADR-029).
 *
 * Implements strict Stage B network policy:
 * - Pre-connection DNS lookup and IP validation against IANA public registries.
 * - Connection pinned to validated public IP (custom lookup).
 * - SNI and Host header preserved for strict TLS verification.
 * - Strict 2 MiB body cap (rejects upfront on Content-Length, caps streaming chunks).
 * - 18s overall deadline and 5s idle read timeout.
 * - Bounded same-origin redirects (up to 5 hops) with two-pass secret scanning.
 * - Permitted content types only (HTML, XHTML, Plain text).
 */
export async function fetchUrl(
  requestedUrl: string,
  options: FetcherOptions = {}
): Promise<FetchResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const dnsLookup = options.dnsLookup ?? defaultDnsLookup;

  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => {
    controller.abort(new Error('timeout'));
  }, timeoutMs);

  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort(new Error('cancelled'));
    } else {
      options.signal.addEventListener('abort', () => {
        controller.abort(new Error('cancelled'));
      });
    }
  }

  let currentUrl = requestedUrl;
  let redirectCount = 0;

  try {
    while (true) {
      if (controller.signal.aborted) {
        const reason = controller.signal.reason;
        if (reason instanceof Error && reason.message === 'cancelled') {
          return { ok: false, code: 'cancelled', message: 'Fetch operation was cancelled.' };
        }
        return { ok: false, code: 'timeout', message: 'Fetch exceeded total deadline.' };
      }

      const parsedUrl = new URL(currentUrl);

      // 1. Resolve and validate IP address
      let resolvedAddresses: DnsAddress[];
      try {
        resolvedAddresses = await dnsLookup(parsedUrl.hostname);
      } catch (err: any) {
        if (err.message === 'dns_failed') {
          return { ok: false, code: 'dns_failed', message: 'DNS resolution failed for host.' };
        }
        return { ok: false, code: 'dns_failed', message: 'DNS resolution error.' };
      }

      let pinnedAddress: DnsAddress;
      try {
        pinnedAddress = validateResolvedAddresses(resolvedAddresses);
      } catch (err: any) {
        if (err.message === 'private_resolved') {
          return {
            ok: false,
            code: 'private_resolved',
            message: 'Resolved IP address is private, internal, or non-public.'
          };
        }
        return { ok: false, code: 'dns_failed', message: 'Address validation failed.' };
      }

      // 2. Perform single HTTP request with pinned address
      const requestResult = await executePinnedRequest({
        url: parsedUrl,
        pinnedAddress,
        idleTimeoutMs,
        signal: controller.signal,
        customTransport: options.transport
      });

      if (!requestResult.ok) {
        return requestResult;
      }

      const { statusCode, headers, bodyStream } = requestResult;

      // 3. Handle redirects (301, 302, 303, 307, 308)
      if ([301, 302, 303, 307, 308].includes(statusCode)) {
        redirectCount++;
        if (redirectCount > MAX_REDIRECTS) {
          bodyStream.destroy();
          return {
            ok: false,
            code: 'redirect_limit',
            message: 'Exceeded maximum redirect limit (5 hops).'
          };
        }

        const rawLocation = headers['location'];
        if (!rawLocation || typeof rawLocation !== 'string') {
          bodyStream.destroy();
          return {
            ok: false,
            code: 'redirect_invalid_target',
            message: 'Redirect response missing valid Location header.'
          };
        }

        const redirectOutcome = resolveRedirectTarget(rawLocation, currentUrl);
        if (!redirectOutcome.ok) {
          bodyStream.destroy();
          return {
            ok: false,
            code: redirectOutcome.code as FetchFailure['code'],
            message: redirectOutcome.message
          };
        }

        // Drain / destroy stream before hopping
        bodyStream.destroy();
        currentUrl = redirectOutcome.canonicalUrl;
        continue;
      }

      // 4. Verify Content-Type
      const rawContentType = headers['content-type'] ?? '';
      const contentType = rawContentType.split(';')[0]?.trim().toLowerCase() ?? '';
      const contentDisposition = (headers['content-disposition'] ?? '').toLowerCase();

      if (contentDisposition.includes('attachment')) {
        bodyStream.destroy();
        return {
          ok: false,
          code: 'unsupported_content_type',
          message: 'Attachment content disposition is not supported.'
        };
      }

      if (!ALLOWED_CONTENT_TYPES.includes(contentType)) {
        bodyStream.destroy();
        return {
          ok: false,
          code: 'unsupported_content_type',
          message: `Content type "${contentType}" is not supported.`
        };
      }

      // 5. Check Content-Length header cap before reading
      const contentLengthHeader = headers['content-length'];
      if (contentLengthHeader) {
        const contentLength = Number(contentLengthHeader);
        if (Number.isSafeInteger(contentLength) && contentLength > MAX_BODY_SIZE_BYTES) {
          bodyStream.destroy();
          return {
            ok: false,
            code: 'too_large',
            message: `Content length (${contentLength} bytes) exceeds maximum body size (2 MiB).`
          };
        }
      }

      // 6. Handle Content-Encoding & Stream Body with Mid-Stream Size Cap
      const contentEncoding = (headers['content-encoding'] ?? 'identity').toLowerCase();
      let decompressedStream: NodeJS.ReadableStream = bodyStream;

      if (contentEncoding === 'gzip') {
        const gunzip = zlib.createGunzip();
        bodyStream.pipe(gunzip);
        decompressedStream = gunzip;
      } else if (contentEncoding === 'deflate') {
        const inflate = zlib.createInflate();
        bodyStream.pipe(inflate);
        decompressedStream = inflate;
      } else if (contentEncoding === 'br') {
        const brotli = zlib.createBrotliDecompress();
        bodyStream.pipe(brotli);
        decompressedStream = brotli;
      } else if (contentEncoding !== 'identity' && contentEncoding !== '') {
        bodyStream.destroy();
        return {
          ok: false,
          code: 'unsupported_encoding',
          message: `Content encoding "${contentEncoding}" is not supported.`
        };
      }

      const bodyChunks: Buffer[] = [];
      let totalBytes = 0;

      for await (const chunk of decompressedStream) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;

        if (totalBytes > MAX_BODY_SIZE_BYTES) {
          bodyStream.destroy();
          return {
            ok: false,
            code: 'too_large',
            message: 'Body stream exceeded 2 MiB limit.'
          };
        }

        bodyChunks.push(buf);
      }

      const bodyBuffer = Buffer.concat(bodyChunks);
      const body = bodyBuffer.toString('utf8');

      return {
        ok: true,
        finalUrl: currentUrl,
        statusCode,
        contentType,
        body,
        redirectCount
      };
    }
  } catch (err: any) {
    if (err.message === 'timeout') {
      return { ok: false, code: 'timeout', message: 'Fetch timed out.' };
    }
    if (err.message === 'cancelled') {
      return { ok: false, code: 'cancelled', message: 'Fetch was cancelled.' };
    }
    if (err.code === 'CERT_HAS_EXPIRED' || err.code?.includes('TLS') || err.code?.includes('SSL')) {
      return { ok: false, code: 'tls_failed', message: 'TLS connection failed.' };
    }
    return { ok: false, code: 'fetch_failed', message: err.message ?? 'Fetch failed.' };
  } finally {
    clearTimeout(timeoutTimer);
  }
}

interface PinnedRequestParams {
  url: URL;
  pinnedAddress: DnsAddress;
  idleTimeoutMs: number;
  signal: AbortSignal;
  customTransport?: typeof http.request | typeof https.request | undefined;
}

interface PinnedRequestSuccess {
  ok: true;
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  bodyStream: http.IncomingMessage;
}

type PinnedRequestOutcome = PinnedRequestSuccess | FetchFailure;

function executePinnedRequest(params: PinnedRequestParams): Promise<PinnedRequestOutcome> {
  return new Promise((resolve) => {
    const isHttps = params.url.protocol === 'https:';
    const requestFn = params.customTransport ?? (isHttps ? https.request : http.request);

    const port = params.url.port ? Number(params.url.port) : isHttps ? 443 : 80;

    const requestOptions: https.RequestOptions = {
      protocol: params.url.protocol,
      hostname: params.url.hostname,
      port,
      path: `${params.url.pathname}${params.url.search}`,
      method: 'GET',
      headers: {
        Host: params.url.hostname,
        'User-Agent': 'Ultron-Researcher/1.0',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
        'Accept-Encoding': 'gzip, deflate, br',
        Connection: 'close'
      },
      // Pin connection to the pre-validated public IP
      lookup: (_hostname, _opts, callback) => {
        callback(null, params.pinnedAddress.address, params.pinnedAddress.family);
      },
      // Strict TLS verification with SNI
      servername: params.url.hostname,
      rejectUnauthorized: true,
      signal: params.signal
    };

    let idleTimer: NodeJS.Timeout | null = null;

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        req.destroy(new Error('timeout'));
      }, params.idleTimeoutMs);
    };

    const req = requestFn(requestOptions, (res) => {
      if (idleTimer) clearTimeout(idleTimer);

      resolve({
        ok: true,
        statusCode: res.statusCode ?? 200,
        headers: res.headers,
        bodyStream: res
      });
    });

    req.on('socket', () => {
      resetIdleTimer();
    });

    req.on('error', (err: any) => {
      if (idleTimer) clearTimeout(idleTimer);
      if (params.signal.aborted) {
        const reason = params.signal.reason;
        if (reason instanceof Error && reason.message === 'cancelled') {
          resolve({ ok: false, code: 'cancelled', message: 'Fetch was cancelled.' });
          return;
        }
        resolve({ ok: false, code: 'timeout', message: 'Fetch timed out.' });
        return;
      }
      if (err.code?.includes('TLS') || err.code?.includes('SSL') || err.code?.includes('CERT')) {
        resolve({ ok: false, code: 'tls_failed', message: 'TLS verification failed.' });
        return;
      }
      resolve({ ok: false, code: 'fetch_failed', message: err.message ?? 'Request failed.' });
    });

    req.end();
  });
}
