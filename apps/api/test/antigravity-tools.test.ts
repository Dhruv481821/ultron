import { describe, expect, it } from 'vitest';
import {
  ANTIGRAVITY_COMMAND_TOOL_ID,
  ANTIGRAVITY_OPEN_TOOL_ID,
  createAntigravityCommandImplementation,
  createAntigravityCommandToolDefinition,
  createAntigravityOpenImplementation,
  createAntigravityOpenToolDefinition,
  getAntigravityAgentApiPath,
  getAntigravityExecutablePath
} from '../src/tools/antigravity.js';

describe('Antigravity Tools Suite', () => {
  it('creates valid tool definitions with correct risk classifications', () => {
    const openDef = createAntigravityOpenToolDefinition();
    expect(openDef.id).toBe(ANTIGRAVITY_OPEN_TOOL_ID);
    expect(openDef.riskClassification).toBe('GREEN');
    expect(openDef.inputSchema.type).toBe('object');

    const cmdDef = createAntigravityCommandToolDefinition();
    expect(cmdDef.id).toBe(ANTIGRAVITY_COMMAND_TOOL_ID);
    expect(cmdDef.riskClassification).toBe('GREEN');
    expect(cmdDef.inputSchema.required).toContain('command');
  });

  it('locates executable paths on the host system', () => {
    const exe = getAntigravityExecutablePath();
    expect(exe).toBeTruthy();
    expect(typeof exe).toBe('string');

    const agentApi = getAntigravityAgentApiPath();
    expect(agentApi).toBeTruthy();
    expect(typeof agentApi).toBe('string');
  });

  it('validates arguments in antigravity.command implementation', async () => {
    const impl = createAntigravityCommandImplementation();
    await expect(impl({} as any, {} as any)).rejects.toThrow(
      "antigravity.command requires a non-empty 'command' string argument."
    );
    await expect(impl({ command: '' }, {} as any)).rejects.toThrow(
      "antigravity.command requires a non-empty 'command' string argument."
    );
  });

  it('launches or mocks antigravity.open safely', async () => {
    const impl = createAntigravityOpenImplementation('D:\\VS_code\\Projects\\Ultron');
    const result = await impl({ targetPath: 'D:\\VS_code\\Projects\\Ultron' }, {} as any);
    expect(result).toHaveProperty('success');
    expect(result).toHaveProperty('opened');
  });
});
