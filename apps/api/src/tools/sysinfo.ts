import { arch, cpus, freemem, platform, totalmem } from 'node:os';
import type { ToolDefinition } from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

/**
 * system.info (ADR-016).
 *
 * SECURITY: deliberately excludes hostname, username, home directory,
 * network interfaces, MAC addresses, and environment variables. None of
 * that is needed by anything this tool exists for, and all of it is
 * either personally identifying or secret-adjacent. Only coarse,
 * non-identifying machine characteristics are returned.
 */

export const SYSTEM_INFO_TOOL_ID = 'system.info';

export function createSystemInfoToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: SYSTEM_INFO_TOOL_ID,
    name: 'System Information',
    description:
      'Returns non-identifying local system metadata: platform, architecture, CPU count, and memory. Never returns hostname, username, file paths, network info, or environment variables.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {},
      required: []
    },
    outputDescription:
      'An object: { platform: string, arch: string, cpuCount: number, totalMemoryBytes: number, freeMemoryBytes: number, nodeVersion: string }',
    timeoutMs: 2_000
  });
}

export const systemInfoToolImplementation: ToolImplementation = async () => {
  return {
    platform: platform(),
    arch: arch(),
    cpuCount: cpus().length,
    totalMemoryBytes: totalmem(),
    freeMemoryBytes: freemem(),
    nodeVersion: process.version
  };
};
