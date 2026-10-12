import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { isLoopbackAddress, parseHostHeader } from '../src/security/network.js';

/*
 * Regression tests for loopback-only binding, the explicit remote-bind
 * override, and the Host/Origin list parsing (ADR-017).
 */

describe('security-related configuration defaults', () => {
  it('defaults to loopback, no remote bind, and safe lists', () => {
    const config = loadConfig({});

    expect(config.host).toBe('127.0.0.1');
    expect(config.allowNonLoopbackBind).toBe(false);
    expect(config.allowedHosts).toEqual([]);
    expect(config.allowedOrigins).toEqual(['http://127.0.0.1:5173', 'http://localhost:5173']);
    expect(config.apiTokenPath).toMatch(/data[\\/]api-token$/);
    expect(config.approvalTtlMs).toBe(300_000);
  });
});

describe('loopback-only binding', () => {
  it.each(['127.0.0.1', '127.0.0.2', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1'])(
    'accepts loopback address %s',
    (host) => {
      expect(loadConfig({ ULTRON_HOST: host }).host).toBe(host);
    }
  );

  it.each(['0.0.0.0', '::', '192.168.1.5', '10.0.0.1', '8.8.8.8', '::ffff:192.168.1.1'])(
    'rejects non-loopback address %s by default',
    (host) => {
      expect(() => loadConfig({ ULTRON_HOST: host })).toThrow(/loopback/);
    }
  );

  it('rejects the override flag when it is not exactly "true" or "false"', () => {
    for (const value of ['yes', '1', 'TRUE', 'True', '']) {
      expect(() =>
        loadConfig({ ULTRON_HOST: '0.0.0.0', ULTRON_ALLOW_NON_LOOPBACK_BIND: value })
      ).toThrow('Invalid ULTRON configuration');
    }
  });

  it('still rejects a non-loopback host when the override is explicitly false', () => {
    expect(() =>
      loadConfig({ ULTRON_HOST: '0.0.0.0', ULTRON_ALLOW_NON_LOOPBACK_BIND: 'false' })
    ).toThrow(/loopback/);
  });

  it('requires an explicit Host allowlist when the override is used', () => {
    expect(() =>
      loadConfig({ ULTRON_HOST: '0.0.0.0', ULTRON_ALLOW_NON_LOOPBACK_BIND: 'true' })
    ).toThrow(/ULTRON_ALLOWED_HOSTS/);
  });

  it('accepts a non-loopback bind only with the override and an allowlist', () => {
    const config = loadConfig({
      ULTRON_HOST: '0.0.0.0',
      ULTRON_ALLOW_NON_LOOPBACK_BIND: 'true',
      ULTRON_ALLOWED_HOSTS: 'ultron.lan, 192.168.1.20'
    });

    expect(config.host).toBe('0.0.0.0');
    expect(config.allowNonLoopbackBind).toBe(true);
    expect(config.allowedHosts).toEqual(['ultron.lan', '192.168.1.20']);
  });

  it('does not let the override weaken anything for a loopback bind', () => {
    const config = loadConfig({ ULTRON_ALLOW_NON_LOOPBACK_BIND: 'true' });

    expect(config.host).toBe('127.0.0.1');
    expect(config.allowedHosts).toEqual([]);
  });
});

describe('ULTRON_ALLOWED_HOSTS validation', () => {
  it.each(['*', 'Evil.example', 'host:3000', 'a b', 'http://host', '-bad', 'bad-', '[]'])(
    'rejects %j',
    (value) => {
      expect(() => loadConfig({ ULTRON_ALLOWED_HOSTS: value })).toThrow(/ULTRON_ALLOWED_HOSTS/);
    }
  );

  it('accepts lowercase hostnames and bracketed IPv6 literals', () => {
    expect(loadConfig({ ULTRON_ALLOWED_HOSTS: 'ultron.lan,[fd00::1]' }).allowedHosts).toEqual([
      'ultron.lan',
      '[fd00::1]'
    ]);
  });
});

describe('ULTRON_ALLOWED_ORIGINS validation', () => {
  it.each([
    '*',
    'null',
    'http://localhost:5173/',
    'http://localhost:5173/path',
    'ftp://localhost',
    'http://localhost:80',
    'localhost:5173',
    'http://user:pass@localhost:5173'
  ])('rejects %j', (value) => {
    expect(() => loadConfig({ ULTRON_ALLOWED_ORIGINS: value })).toThrow(/ULTRON_ALLOWED_ORIGINS/);
  });

  it('accepts canonical origins', () => {
    const config = loadConfig({
      ULTRON_ALLOWED_ORIGINS: 'http://127.0.0.1:8080, https://dashboard.example'
    });

    expect(config.allowedOrigins).toEqual(['http://127.0.0.1:8080', 'https://dashboard.example']);
  });

  it('allows an empty list, meaning no browser origin is accepted', () => {
    expect(loadConfig({ ULTRON_ALLOWED_ORIGINS: '' }).allowedOrigins).toEqual([]);
  });
});

describe('approval TTL bounds (ADR-018)', () => {
  it.each([
    ['29', false],
    ['30', true],
    ['300', true],
    ['3600', true],
    ['3601', false],
    ['abc', false]
  ])('ULTRON_APPROVAL_TTL_SECONDS=%s accepted=%s', (value, accepted) => {
    const load = () => loadConfig({ ULTRON_APPROVAL_TTL_SECONDS: value });

    if (accepted) {
      expect(load().approvalTtlMs).toBe(Number(value) * 1000);
    } else {
      expect(load).toThrow('Invalid ULTRON configuration');
    }
  });
});

describe('isLoopbackAddress', () => {
  it('treats wildcard and unspecified addresses as non-loopback', () => {
    expect(isLoopbackAddress('0.0.0.0')).toBe(false);
    expect(isLoopbackAddress('::')).toBe(false);
  });

  it('fails closed on anything that is not an IP address', () => {
    expect(isLoopbackAddress('localhost')).toBe(false);
    expect(isLoopbackAddress('')).toBe(false);
    expect(isLoopbackAddress('127.0.0.1.evil')).toBe(false);
    expect(isLoopbackAddress('fe80::1%eth0')).toBe(false);
  });
});

describe('parseHostHeader', () => {
  it('normalises case, strips the port and keeps IPv6 brackets', () => {
    expect(parseHostHeader('LocalHost:3000')).toBe('localhost');
    expect(parseHostHeader('127.0.0.1')).toBe('127.0.0.1');
    expect(parseHostHeader('[::1]:8080')).toBe('[::1]');
  });

  it.each([
    undefined,
    '',
    ' ',
    'host with space',
    'host:',
    'host:0',
    'host:65536',
    'host:abc',
    'user@host',
    'host/path',
    'host?x=1',
    'host.',
    '.host',
    'a'.repeat(300)
  ])('returns undefined for %j', (value) => {
    expect(parseHostHeader(value)).toBeUndefined();
  });
});
