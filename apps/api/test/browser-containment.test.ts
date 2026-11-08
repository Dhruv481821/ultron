import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDockerRunArgs } from '../src/browser/executor.js';
import {
  canonicalizeUrl,
  MAX_URL_LENGTH,
  isPublicIpAddress,
  isIpLiteral
} from '../src/browser/url-policy.js';
import { createBrowserUrlValidator } from '../src/tools/browser-tool.js';

const apiSrcDir = existsSync(join(process.cwd(), 'src'))
  ? join(process.cwd(), 'src')
  : join(process.cwd(), 'apps', 'api', 'src');

describe('Phase 5b/5c Milestone M9: Containment Review & Security Bounds (ADR-029 Section 15)', () => {
  describe('Static Architecture & Boundary Tests', () => {
    it('proves the orchestrator and prompt builder never import browser modules or UntrustedWebContentV1', () => {
      const orchestratorDir = join(apiSrcDir, 'orchestrator');
      const files = readdirSync(orchestratorDir).filter((f) => f.endsWith('.ts'));

      for (const file of files) {
        const content = readFileSync(join(orchestratorDir, file), 'utf8');

        // Orchestrator must never import browser internals or the untrusted web content envelope
        expect(content).not.toContain('../browser');
        expect(content).not.toContain('UntrustedWebContentV1');
        expect(content).not.toContain('browser.open');
      }
    });

    it('proves the LLM provider adapter never imports browser modules or web envelopes', () => {
      const llmDir = join(apiSrcDir, 'llm');
      const files = readdirSync(llmDir).filter((f) => f.endsWith('.ts'));

      for (const file of files) {
        const content = readFileSync(join(llmDir, file), 'utf8');

        expect(content).not.toContain('../browser');
        expect(content).not.toContain('UntrustedWebContentV1');
      }
    });

    it('proves no module in apps/api/src exposes click, type, evaluate, or upload primitives', () => {
      function scanDir(dir: string): void {
        const entries = readdirSync(dir);
        for (const entry of entries) {
          const fullPath = join(dir, entry);
          if (statSync(fullPath).isDirectory()) {
            scanDir(fullPath);
          } else if (entry.endsWith('.ts')) {
            const content = readFileSync(fullPath, 'utf8');
            // Prohibit exposing interactive browser primitives
            expect(content).not.toMatch(
              /\b(toolId|name):\s*['"]browser\.(click|type|evaluate|upload)['"]/
            );
            expect(content).not.toMatch(
              /\bfunction\s+(browserClick|browserType|browserEvaluate|browserUpload)\b/
            );
          }
        }
      }

      scanDir(apiSrcDir);
    });

    it('proves the fetcher only emits GET requests and rejects dangerous protocols', () => {
      const fetcherFile = readFileSync(join(apiSrcDir, 'browser', 'fetcher.ts'), 'utf8');

      // The fetcher must only use GET
      expect(fetcherFile).toContain("method: 'GET'");
      expect(fetcherFile).not.toContain("method: 'POST'");
      expect(fetcherFile).not.toContain("method: 'PUT'");
      expect(fetcherFile).not.toContain("method: 'DELETE'");

      // Dangerous schemes are disallowed
      const forbiddenSchemes = ['javascript:', 'data:', 'blob:', 'file:', 'ftp:'];
      for (const scheme of forbiddenSchemes) {
        const result = canonicalizeUrl(`${scheme}//example.com`);
        expect(result.ok).toBe(false);
      }
    });
  });

  describe('Docker Container Hardening & Flag Invariants (Section 9.1 & 15)', () => {
    const sessionId = 'test-session-containment-123';
    const imageTag = 'ultron-browser-renderer:pinned-tag';
    const args = buildDockerRunArgs(sessionId, imageTag);

    it('enforces complete network isolation (--network none)', () => {
      const netIdx = args.indexOf('--network');
      expect(netIdx).toBeGreaterThan(-1);
      expect(args[netIdx + 1]).toBe('none');
    });

    it('drops all kernel capabilities (--cap-drop ALL)', () => {
      const capIdx = args.indexOf('--cap-drop');
      expect(capIdx).toBeGreaterThan(-1);
      expect(args[capIdx + 1]).toBe('ALL');
    });

    it('enforces no-new-privileges and read-only rootfs', () => {
      const secIdx = args.indexOf('--security-opt');
      expect(secIdx).toBeGreaterThan(-1);
      expect(args[secIdx + 1]).toBe('no-new-privileges');

      expect(args).toContain('--read-only');
    });

    it('runs as unprivileged user 10001:10001', () => {
      const userIdx = args.indexOf('--user');
      expect(userIdx).toBeGreaterThan(-1);
      expect(args[userIdx + 1]).toBe('10001:10001');
    });

    it('enforces bounded noexec/nosuid/nodev tmpfs and resource caps', () => {
      const tmpfsIdx = args.indexOf('--tmpfs');
      expect(tmpfsIdx).toBeGreaterThan(-1);
      expect(args[tmpfsIdx + 1]).toBe('/tmp:noexec,nosuid,nodev,size=64m');

      expect(args).toContain('--memory');
      expect(args[args.indexOf('--memory') + 1]).toBe('512m');

      expect(args).toContain('--cpus');
      expect(args[args.indexOf('--cpus') + 1]).toBe('1');

      expect(args).toContain('--pids-limit');
      expect(args[args.indexOf('--pids-limit') + 1]).toBe('128');
    });

    it('proves zero mounts, zero devices, zero environment variables, and zero port exposures', () => {
      // Must NOT contain host mount flags
      expect(args).not.toContain('-v');
      expect(args).not.toContain('--volume');
      expect(args).not.toContain('--mount');

      // Must NOT mount docker socket
      expect(args.join(' ')).not.toContain('docker.sock');

      // Must NOT expose or publish ports
      expect(args).not.toContain('-p');
      expect(args).not.toContain('-P');
      expect(args).not.toContain('--publish');
      expect(args).not.toContain('--publish-all');

      // Must NOT pass environment variables or files
      expect(args).not.toContain('-e');
      expect(args).not.toContain('--env');
      expect(args).not.toContain('--env-file');

      // Must NOT attach devices
      expect(args).not.toContain('--device');
    });

    it('pins the container name and labels', () => {
      expect(args).toContain(`ultron-browser-${sessionId}`);
      expect(args).toContain('ultron.browser=1');
      expect(args).toContain(`ultron.session=${sessionId}`);
      expect(args[args.length - 1]).toBe(imageTag);
    });
  });

  describe('Adversarial Maximum-Input & Validator Bounds Tests', () => {
    const validator = createBrowserUrlValidator();

    it('handles exact 2,048 character URL and rejects 2,049 character URL', () => {
      // Valid base: https://example.com/a?p=
      const base = 'https://example.com/a?p=';
      const exact2048 = base + 'x'.repeat(MAX_URL_LENGTH - base.length);
      expect(exact2048.length).toBe(2048);

      const validOutcome = validator({ url: exact2048 });
      expect(validOutcome.ok).toBe(true);

      const oversized2049 = exact2048 + 'y';
      expect(oversized2049.length).toBe(2049);

      const invalidOutcome = validator({ url: oversized2049 });
      expect(invalidOutcome.ok).toBe(false);
      if (!invalidOutcome.ok) {
        expect(invalidOutcome.reasonCode).toBe('invalid_url');
      }
    });

    it('handles maximum-length host labels (63 chars per label)', () => {
      const label63 = 'a'.repeat(63);
      const url = `https://${label63}.example.com/path`;
      const outcome = validator({ url });
      expect(outcome.ok).toBe(true);
    });

    it('rejects host labels exceeding 63 characters', () => {
      const label64 = 'a'.repeat(64);
      const url = `https://${label64}.example.com/path`;
      const outcome = validator({ url });
      expect(outcome.ok).toBe(false);
    });

    it('handles dense and repeated percent-encoding safely', () => {
      const dense = 'https://example.com/' + '%20%21%22%23%24'.repeat(30);
      const outcome = validator({ url: dense });
      // Either validly decoded or rejected, never throws or hangs
      expect(typeof outcome.ok).toBe('boolean');
    });

    it('handles long runs of slashes, dots, and colons deterministically', () => {
      const dotsAndSlashes = 'https://example.com/..../..../foo//bar///baz';
      const outcome = validator({ url: dotsAndSlashes });
      expect(outcome.ok).toBe(true);
      if (outcome.ok) {
        // Canonicalizes / resolves dot segments safely
        expect(typeof outcome.canonicalArguments['url']).toBe('string');
      }
    });

    it('rejects control characters, backslashes, and whitespace instantly', () => {
      const inputs = [
        'https://example.com/foo\r\nbar',
        'https://example.com/foo\tbar',
        'https://example.com/foo\\bar',
        'https://example.com/foo\0bar',
        'https://example.com/foo\x1bbar',
        ' https://example.com/foo '
      ];

      for (const input of inputs) {
        const outcome = validator({ url: input });
        expect(outcome.ok).toBe(false);
        if (!outcome.ok) {
          expect(outcome.reasonCode).toBe('invalid_url');
        }
      }
    });

    it('rejects all private, transition, and loopback IP literals deterministically', () => {
      const forbiddenIps = [
        '127.0.0.1',
        '10.0.0.1',
        '192.168.1.1',
        '172.16.0.1',
        '169.254.169.254',
        '0.0.0.0',
        '::1',
        '::ffff:127.0.0.1',
        '::ffff:10.0.0.1',
        '::ffff:192.168.0.1',
        'fc00::1',
        'fe80::1'
      ];

      for (const ip of forbiddenIps) {
        const formatted = ip.includes(':') ? `[${ip}]` : ip;
        const outcome = validator({ url: `http://${formatted}/test` });
        expect(outcome.ok).toBe(false);
      }
    });

    it('correctly accepts public IP literals', () => {
      expect(isPublicIpAddress('93.184.216.34')).toBe(true);
      expect(isIpLiteral('93.184.216.34')).toBe(true);

      const outcome = validator({ url: 'http://93.184.216.34/test' });
      expect(outcome.ok).toBe(true);
    });
  });
});
