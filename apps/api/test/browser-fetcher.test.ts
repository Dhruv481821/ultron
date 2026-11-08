import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { fetchUrl, validateResolvedAddresses, type DnsAddress } from '../src/browser/fetcher.js';

describe('Phase 5a M4: Controlled Pinned-IP Fetcher (ADR-029 OP-1, OP-2, D6, D10)', () => {
  describe('DNS Resolution & Address Validation', () => {
    it('accepts globally routable public IPs', () => {
      const addresses: DnsAddress[] = [
        { address: '93.184.216.34', family: 4 },
        { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }
      ];
      const pinned = validateResolvedAddresses(addresses);
      expect(pinned.address).toBe('93.184.216.34');
    });

    it('denies resolution if any address is private (D6, OP-1 fail-closed)', () => {
      const privateAddresses: DnsAddress[] = [
        { address: '127.0.0.1', family: 4 },
        { address: '10.0.0.1', family: 4 },
        { address: '192.168.1.1', family: 4 },
        { address: '169.254.169.254', family: 4 },
        { address: '::1', family: 6 },
        { address: 'fe80::1', family: 6 }
      ];

      for (const addr of privateAddresses) {
        expect(() => validateResolvedAddresses([addr])).toThrow('private_resolved');
      }
    });

    it('denies resolution if public and private IPs are mixed', () => {
      const mixed: DnsAddress[] = [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.1', family: 4 }
      ];
      expect(() => validateResolvedAddresses(mixed)).toThrow('private_resolved');
    });

    it('denies on empty resolution', () => {
      expect(() => validateResolvedAddresses([])).toThrow('dns_failed');
    });
  });

  describe('Mock Transport & Fetch Execution', () => {
    function createMockTransport(options: {
      statusCode?: number;
      headers?: Record<string, string>;
      bodyChunks?: Buffer[];
      networkError?: Error;
    }) {
      return ((_opts: any, callback?: (res: any) => void) => {
        const req = new EventEmitter() as any;
        req.end = () => {
          process.nextTick(() => {
            if (options.networkError) {
              req.emit('error', options.networkError);
              return;
            }

            const res = new Readable({
              read() {
                if (options.bodyChunks) {
                  for (const chunk of options.bodyChunks) {
                    this.push(chunk);
                  }
                }
                this.push(null);
              }
            }) as any;

            res.statusCode = options.statusCode ?? 200;
            res.headers = options.headers ?? {
              'content-type': 'text/html; charset=utf-8'
            };

            callback?.(res);
          });
        };
        req.destroy = () => {
          req.emit('error', new Error('Request destroyed.'));
        };
        return req;
      }) as any;
    }

    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

    it('successfully fetches HTML content with pinned public IP', async () => {
      const mockTransport = createMockTransport({
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        bodyChunks: [Buffer.from('<html><body>Hello Ultron</body></html>')]
      });

      const result = await fetchUrl('https://example.com:443/page', {
        dnsLookup: publicDns,
        transport: mockTransport
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.statusCode).toBe(200);
        expect(result.body).toContain('Hello Ultron');
        expect(result.redirectCount).toBe(0);
      }
    });

    it('rejects unsupported content types (e.g. application/pdf, json)', async () => {
      const mockTransport = createMockTransport({
        statusCode: 200,
        headers: { 'content-type': 'application/pdf' },
        bodyChunks: [Buffer.from('%PDF-1.4')]
      });

      const result = await fetchUrl('https://example.com:443/doc.pdf', {
        dnsLookup: publicDns,
        transport: mockTransport
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('unsupported_content_type');
      }
    });

    it('rejects Content-Disposition: attachment', async () => {
      const mockTransport = createMockTransport({
        statusCode: 200,
        headers: {
          'content-type': 'text/html',
          'content-disposition': 'attachment; filename="file.html"'
        },
        bodyChunks: [Buffer.from('<html></html>')]
      });

      const result = await fetchUrl('https://example.com:443/download', {
        dnsLookup: publicDns,
        transport: mockTransport
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('unsupported_content_type');
      }
    });

    it('fails closed when Content-Length exceeds 2 MiB cap', async () => {
      const mockTransport = createMockTransport({
        statusCode: 200,
        headers: {
          'content-type': 'text/html',
          'content-length': String(3 * 1024 * 1024)
        },
        bodyChunks: [Buffer.from('big content...')]
      });

      const result = await fetchUrl('https://example.com:443/big', {
        dnsLookup: publicDns,
        transport: mockTransport
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('too_large');
      }
    });

    it('fails closed when streaming chunks exceed 2 MiB mid-stream', async () => {
      // 3 chunks of 1 MiB each
      const chunk1MiB = Buffer.alloc(1024 * 1024, 'a');
      const mockTransport = createMockTransport({
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        bodyChunks: [chunk1MiB, chunk1MiB, chunk1MiB]
      });

      const result = await fetchUrl('https://example.com:443/stream-oversize', {
        dnsLookup: publicDns,
        transport: mockTransport
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('too_large');
      }
    });

    it('rejects cross-origin redirects (OP-1, D5)', async () => {
      const mockTransport = createMockTransport({
        statusCode: 302,
        headers: {
          location: 'https://different-host.com:443/landing'
        }
      });

      const result = await fetchUrl('https://example.com:443/old-page', {
        dnsLookup: publicDns,
        transport: mockTransport
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('redirect_origin_changed');
      }
    });

    it('rejects redirect target containing deny-level secrets (D9)', async () => {
      const mockTransport = createMockTransport({
        statusCode: 302,
        headers: {
          location: '/dest?api_key=sk-proj-supersecret'
        }
      });

      const result = await fetchUrl('https://example.com:443/start', {
        dnsLookup: publicDns,
        transport: mockTransport
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('redirect_secret_bearing');
      }
    });

    it('enforces maximum redirect limit (5 hops)', async () => {
      let hops = 0;
      const redirectLoopTransport = ((_opts: any, callback?: (res: any) => void) => {
        const req = new EventEmitter() as any;
        req.end = () => {
          process.nextTick(() => {
            hops++;
            const res = new Readable({
              read() {
                this.push(null);
              }
            }) as any;
            res.statusCode = 302;
            res.headers = {
              location: `/hop-${hops}`
            };
            callback?.(res);
          });
        };
        req.destroy = () => {};
        return req;
      }) as any;

      const result = await fetchUrl('https://example.com:443/hop-0', {
        dnsLookup: publicDns,
        transport: redirectLoopTransport
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('redirect_limit');
      }
    });

    it('respects caller cancellation through AbortSignal', async () => {
      const controller = new AbortController();
      controller.abort();

      const result = await fetchUrl('https://example.com:443/cancelled', {
        dnsLookup: publicDns,
        signal: controller.signal
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('cancelled');
      }
    });
  });
});
