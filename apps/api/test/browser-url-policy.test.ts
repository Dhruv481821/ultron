import { describe, expect, it } from 'vitest';
import {
  canonicalizeUrl,
  isHostOpaque,
  isPublicIpAddress,
  resolveRedirectTarget
} from '../src/browser/url-policy.js';

describe('Phase 5a M2: Pure URL and SSRF Security Policy', () => {
  describe('canonicalizeUrl - Scheme and Port Rules', () => {
    it('accepts canonical http on port 80', () => {
      const res = canonicalizeUrl('http://example.com');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.canonicalUrl).toBe('http://example.com/');
        expect(res.scheme).toBe('http');
        expect(res.port).toBe(80);
      }
    });

    it('accepts explicit port 80 for http and normalises it out of the canonical URL', () => {
      const res = canonicalizeUrl('http://example.com:80/path');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.canonicalUrl).toBe('http://example.com/path');
        expect(res.port).toBe(80);
      }
    });

    it('accepts canonical https on port 443', () => {
      const res = canonicalizeUrl('https://example.com/search?q=test');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.canonicalUrl).toBe('https://example.com/search?q=test');
        expect(res.scheme).toBe('https');
        expect(res.port).toBe(443);
      }
    });

    it('accepts explicit port 443 for https and normalises it out of the canonical URL', () => {
      const res = canonicalizeUrl('https://example.com:443/docs');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.canonicalUrl).toBe('https://example.com/docs');
        expect(res.port).toBe(443);
      }
    });

    it('denies http on port 443 (D6)', () => {
      const res = canonicalizeUrl('http://example.com:443');
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('invalid_port');
      }
    });

    it('denies https on port 80 (D6)', () => {
      const res = canonicalizeUrl('https://example.com:80');
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('invalid_port');
      }
    });

    it('denies non-standard ports (e.g. 8080, 8443)', () => {
      const res1 = canonicalizeUrl('http://example.com:8080');
      expect(res1.ok).toBe(false);
      if (!res1.ok) expect(res1.code).toBe('invalid_port');

      const res2 = canonicalizeUrl('https://example.com:8443');
      expect(res2.ok).toBe(false);
      if (!res2.ok) expect(res2.code).toBe('invalid_port');
    });

    it('denies non-http protocols (ftp, file, gopher, javascript)', () => {
      for (const scheme of ['ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)']) {
        const res = canonicalizeUrl(scheme);
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe('unsupported_scheme');
      }
    });
  });

  describe('canonicalizeUrl - Input Sanitisation & Syntax Rules', () => {
    it('denies URL fragments (#) outright on input URLs', () => {
      const res = canonicalizeUrl('https://example.com/page#section1');
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('fragment_disallowed');
      }
    });

    it('denies userinfo in URLs', () => {
      const res = canonicalizeUrl('https://admin:secret@example.com/api');
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('userinfo_disallowed');
      }
    });

    it('denies URLs exceeding the 2048 character limit', () => {
      const longUrl = `https://example.com/${'a'.repeat(2040)}`;
      const res = canonicalizeUrl(longUrl);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('invalid_url');
      }
    });

    it('denies URLs with whitespace, control characters, or backslashes', () => {
      expect(canonicalizeUrl('https://example.com/hello world').ok).toBe(false);
      expect(canonicalizeUrl('https://example.com/hello\nworld').ok).toBe(false);
      expect(canonicalizeUrl('https://example.com/path\\to\\file').ok).toBe(false);
    });
  });

  describe('canonicalizeUrl - Hostname & SSRF Boundary Rules', () => {
    it('denies localhost and its subdomains', () => {
      expect(canonicalizeUrl('http://localhost').ok).toBe(false);
      expect(canonicalizeUrl('http://sub.localhost').ok).toBe(false);
      expect(canonicalizeUrl('https://foo.bar.localhost').ok).toBe(false);
    });

    it('denies internal and mDNS host suffixes (.local, .internal, .lan, .home.arpa)', () => {
      expect(canonicalizeUrl('http://myserver.local').ok).toBe(false);
      expect(canonicalizeUrl('http://service.internal').ok).toBe(false);
      expect(canonicalizeUrl('http://router.lan').ok).toBe(false);
      expect(canonicalizeUrl('http://device.home.arpa').ok).toBe(false);
    });

    it('denies single-label local hostnames', () => {
      expect(canonicalizeUrl('http://router').ok).toBe(false);
      expect(canonicalizeUrl('http://nas').ok).toBe(false);
      expect(canonicalizeUrl('http://intranet').ok).toBe(false);
    });

    it('normalises hostname to lowercase and strips trailing dot', () => {
      const res = canonicalizeUrl('https://EXAMPLE.COM./docs');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.host).toBe('example.com');
        expect(res.canonicalUrl).toBe('https://example.com/docs');
      }
    });
  });

  describe('isPublicIpAddress - IANA Special-Purpose Address Registry Verification', () => {
    it('denies private IPv4 address blocks', () => {
      // 10.0.0.0/8
      expect(isPublicIpAddress('10.0.0.1')).toBe(false);
      expect(isPublicIpAddress('10.254.254.254')).toBe(false);
      // 172.16.0.0/12
      expect(isPublicIpAddress('172.16.0.1')).toBe(false);
      expect(isPublicIpAddress('172.31.255.255')).toBe(false);
      // 192.168.0.0/16
      expect(isPublicIpAddress('192.168.0.1')).toBe(false);
      expect(isPublicIpAddress('192.168.100.50')).toBe(false);
    });

    it('denies loopback IPv4 (127.0.0.0/8)', () => {
      expect(isPublicIpAddress('127.0.0.1')).toBe(false);
      expect(isPublicIpAddress('127.255.255.254')).toBe(false);
    });

    it('denies link-local / cloud metadata (169.254.0.0/16)', () => {
      expect(isPublicIpAddress('169.254.169.254')).toBe(false);
      expect(isPublicIpAddress('169.254.1.1')).toBe(false);
    });

    it('denies carrier-grade NAT (100.64.0.0/10)', () => {
      expect(isPublicIpAddress('100.64.0.1')).toBe(false);
      expect(isPublicIpAddress('100.127.255.254')).toBe(false);
    });

    it('denies broadcast, multicast, current network, and documentation IPv4', () => {
      expect(isPublicIpAddress('0.0.0.0')).toBe(false);
      expect(isPublicIpAddress('224.0.0.1')).toBe(false);
      expect(isPublicIpAddress('255.255.255.255')).toBe(false);
      expect(isPublicIpAddress('192.0.2.1')).toBe(false); // TEST-NET-1
      expect(isPublicIpAddress('198.51.100.1')).toBe(false); // TEST-NET-2
      expect(isPublicIpAddress('203.0.113.1')).toBe(false); // TEST-NET-3
    });

    it('allows globally routable public unicast IPv4', () => {
      expect(isPublicIpAddress('8.8.8.8')).toBe(true);
      expect(isPublicIpAddress('93.184.216.34')).toBe(true);
      expect(isPublicIpAddress('1.1.1.1')).toBe(true);
      expect(isPublicIpAddress('142.250.190.46')).toBe(true);
    });

    it('denies non-public IPv6 and transition forms', () => {
      expect(isPublicIpAddress('::1')).toBe(false); // loopback
      expect(isPublicIpAddress('::')).toBe(false); // unspecified
      expect(isPublicIpAddress('fc00::1')).toBe(false); // unique local
      expect(isPublicIpAddress('fd00::1')).toBe(false); // unique local
      expect(isPublicIpAddress('fe80::1')).toBe(false); // link-local
      expect(isPublicIpAddress('ff02::1')).toBe(false); // multicast
      expect(isPublicIpAddress('2001:db8::1')).toBe(false); // documentation
      // IPv4-mapped & transition forms
      expect(isPublicIpAddress('::ffff:192.0.2.1')).toBe(false);
      expect(isPublicIpAddress('::ffff:8.8.8.8')).toBe(false);
      expect(isPublicIpAddress('64:ff9b::8.8.8.8')).toBe(false); // NAT64
      expect(isPublicIpAddress('2002:c000:201::')).toBe(false); // 6to4
      expect(isPublicIpAddress('2001:0::1')).toBe(false); // Teredo
    });

    it('allows globally routable public unicast IPv6 in 2000::/3', () => {
      expect(isPublicIpAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(true);
      expect(isPublicIpAddress('2001:4860:4860::8888')).toBe(true);
    });

    it('canonicalizeUrl rejects URLs with private IP literals (D3)', () => {
      expect(canonicalizeUrl('http://127.0.0.1/status').ok).toBe(false);
      expect(canonicalizeUrl('http://10.1.2.3').ok).toBe(false);
      expect(canonicalizeUrl('http://192.168.1.1').ok).toBe(false);
      expect(canonicalizeUrl('http://169.254.169.254/latest/meta-data').ok).toBe(false);
      expect(canonicalizeUrl('http://[::1]/').ok).toBe(false);
    });

    it('canonicalizeUrl accepts URLs with public IP literals', () => {
      const res = canonicalizeUrl('http://93.184.216.34/test');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.canonicalUrl).toBe('http://93.184.216.34/test');
      }
    });
  });

  describe('canonicalizeUrl - Secret Parameter Scanning (D9)', () => {
    it('denies URLs with strongly secret-bearing parameters', () => {
      const blocked = [
        'https://example.com/api?api_key=secret123',
        'https://example.com/login?password=myPassword',
        'https://example.com/oauth?access_token=tokenABC',
        'https://example.com/refresh?refresh_token=tok123',
        'https://example.com/auth?client_secret=xyz',
        'https://example.com/session?session_token=sess_456'
      ];

      for (const url of blocked) {
        const res = canonicalizeUrl(url);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.code).toBe('secret_bearing_url');
        }
      }
    });

    it('denies URLs containing embedded JWT tokens', () => {
      const jwt =
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.doNotLeakThisSignature123';
      const res = canonicalizeUrl(`https://example.com/verify?val=${jwt}`);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('secret_bearing_url');
      }
    });

    it('produces advisory warnings for ambiguous parameters without blocking', () => {
      const res = canonicalizeUrl('https://example.com/auth?code=oauth_code_xyz&key=123');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.warnings).toContain('ambiguous_secret_param_code');
        expect(res.warnings).toContain('ambiguous_secret_param_key');
      }
    });
  });

  describe('isHostOpaque - Host-Label Opacity Check (OP-12)', () => {
    it('identifies opaque high-entropy hostnames as a warning', () => {
      // 24+ chars, 12+ distinct alphanumeric chars, has letter and digit
      const opaqueHost = 'a1b2c3d4e5f6g7h8i9j0k1l2m3.example.com';
      expect(isHostOpaque(opaqueHost)).toBe(true);

      const res = canonicalizeUrl(`https://${opaqueHost}/`);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.warnings).toContain('host_label_opaque');
      }
    });

    it('does not flag normal hostnames as opaque', () => {
      expect(isHostOpaque('example.com')).toBe(false);
      expect(isHostOpaque('api.github.com')).toBe(false);
      expect(isHostOpaque('news.ycombinator.com')).toBe(false);
    });
  });

  describe('canonicalizeUrl - Idempotence Invariant', () => {
    it('is strictly idempotent: canonical(canonical(url)) == canonical(url)', () => {
      const testUrls = [
        'https://example.com',
        'http://example.com/path/to/resource?query=1&b=2',
        'https://api.example.com:443/v1/data',
        'http://93.184.216.34:80/status'
      ];

      for (const url of testUrls) {
        const first = canonicalizeUrl(url);
        expect(first.ok).toBe(true);
        if (first.ok) {
          const second = canonicalizeUrl(first.canonicalUrl);
          expect(second.ok).toBe(true);
          if (second.ok) {
            expect(second.canonicalUrl).toBe(first.canonicalUrl);
            expect(second.port).toBe(first.port);
            expect(second.scheme).toBe(first.scheme);
            expect(second.host).toBe(first.host);
          }
        }
      }
    });
  });

  describe('resolveRedirectTarget - Redirect Location Processing (OP-1, D5)', () => {
    const currentUrl = 'https://example.com/initial';

    it('resolves valid relative same-origin redirect targets', () => {
      const res = resolveRedirectTarget('/next-step', currentUrl);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.canonicalUrl).toBe('https://example.com/next-step');
      }
    });

    it('strips fragments from redirect target headers', () => {
      const res = resolveRedirectTarget('/destination#heading2', currentUrl);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.canonicalUrl).toBe('https://example.com/destination');
      }
    });

    it('denies cross-origin redirect targets (D5)', () => {
      const res = resolveRedirectTarget('https://other.com/landing', currentUrl);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('redirect_origin_changed');
      }
    });

    it('denies protocol upgrade from http to https by default (OP-8)', () => {
      const res = resolveRedirectTarget(
        'https://example.com/secure',
        'http://example.com/unsecure'
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('redirect_origin_changed');
      }
    });

    it('denies protocol downgrade from https to http', () => {
      const res = resolveRedirectTarget(
        'http://example.com/unsecure',
        'https://example.com/secure'
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('redirect_origin_changed');
      }
    });

    it('denies secret-bearing values in redirect Location', () => {
      const res = resolveRedirectTarget('/auth?access_token=secret_val', currentUrl);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('redirect_secret_bearing');
      }
    });
  });
});
