import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('uses safe local defaults', () => {
    const config = loadConfig({});

    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(3000);
    expect(config.databasePath).toMatch(/data[\\/]ultron\.sqlite$/);
    expect(config.workspaceDir).toMatch(/workspace$/);
  });

  it('rejects an invalid port', () => {
    expect(() => loadConfig({ ULTRON_API_PORT: '70000' })).toThrow('Invalid ULTRON configuration');
  });
});
