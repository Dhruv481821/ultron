import { describe, expect, it } from 'vitest';
import {
  SHELL_EXECUTE_TOOL_ID,
  createShellExecuteImplementation,
  createShellExecuteToolDefinition,
  isProhibitedCommand
} from '../src/tools/shell.js';
import { createPolicyGateway } from '../src/tools/policy.js';

describe('Phase 8: Controlled Computer & Shell Execution (ADR-033)', () => {
  const policy = createPolicyGateway();
  const workspaceDir = process.cwd();

  describe('Policy Gateway Invariants', () => {
    it('evaluates shell.execute as RED (requires exact JIT approval)', () => {
      const def = createShellExecuteToolDefinition();
      expect(def.id).toBe(SHELL_EXECUTE_TOOL_ID);
      expect(def.riskClassification).toBe('RED');
      const outcome = policy.evaluate(def);
      expect(outcome.decision).toBe('REQUIRE_APPROVAL');
      expect(outcome.approvalRequired).toBe(true);
    });

    it('identifies and prohibits destructive command patterns', () => {
      expect(isProhibitedCommand('rm', ['-rf', '/'])).toBe(true);
      expect(isProhibitedCommand('rm', ['-rf', 'C:\\'])).toBe(true);
      expect(isProhibitedCommand('mkfs', ['/dev/sda1'])).toBe(true);
      expect(isProhibitedCommand('format', ['C:'])).toBe(true);
      expect(isProhibitedCommand('sudo', ['apt', 'install'])).toBe(true);
      expect(isProhibitedCommand('shutdown', ['-h', 'now'])).toBe(true);
      expect(isProhibitedCommand('dd', ['if=/dev/zero', 'of=/dev/sda'])).toBe(true);

      // Safe commands must not be prohibited
      expect(isProhibitedCommand('git', ['status'])).toBe(false);
      expect(isProhibitedCommand('npm', ['test'])).toBe(false);
      expect(isProhibitedCommand('node', ['--version'])).toBe(false);
    });
  });

  describe('shell.execute execution', () => {
    const shellImpl = createShellExecuteImplementation(workspaceDir);

    it('executes a safe benign command and captures stdout', async () => {
      const res = (await shellImpl(
        {
          command: process.execPath, // Path to node binary
          args: ['-e', 'console.log("ULTRON_SAFE_SHELL_TEST")']
        },
        { timeoutMs: 5000 }
      )) as { exitCode: number; stdout: string; stderr: string };

      expect(res.exitCode).toBe(0);
      expect(res.stdout).toContain('ULTRON_SAFE_SHELL_TEST');
    });

    it('rejects prohibited command patterns before spawning', async () => {
      await expect(
        shellImpl(
          {
            command: 'rm',
            args: ['-rf', '/']
          },
          { timeoutMs: 5000 }
        )
      ).rejects.toThrow(/strictly BLOCKED by security policy/i);
    });

    it('rejects path traversal outside workspace directory', async () => {
      await expect(
        shellImpl(
          {
            command: process.execPath,
            args: ['-v'],
            cwd: '../../../../windows'
          },
          { timeoutMs: 5000 }
        )
      ).rejects.toThrow(/escapes the configured workspace directory/i);
    });

    it('aborts execution when signal is cancelled', async () => {
      const controller = new AbortController();
      controller.abort();

      const res = (await shellImpl(
        {
          command: process.execPath,
          args: ['-e', 'console.log("should not run")']
        },
        { timeoutMs: 5000, signal: controller.signal }
      )) as { exitCode: number | null; stderr: string };

      expect(res.exitCode).toBeNull();
      expect(res.stderr).toContain('aborted before completion');
    });
  });
});
