import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchFastPathProposal } from '../src/orchestrator/orchestrator.js';
import { createSystemControlImplementation } from '../src/tools/app-tools.js';
import {
  createClipboardReadImplementation,
  createClipboardWriteImplementation,
  createFileFindImplementation,
  createMacroRunImplementation,
  createSystemBriefingImplementation,
  createSystemDiagnosticsImplementation
} from '../src/tools/jarvis-suite.js';

describe('JARVIS Suite Tools & Multilingual Fast-Paths', () => {
  it('system.diagnostics returns valid CPU, RAM, and uptime telemetry', async () => {
    const impl = createSystemDiagnosticsImplementation();
    const res = await impl({});
    expect(res['success']).toBe(true);
    expect(typeof res['ramUsedGb']).toBe('number');
    expect(typeof res['ramTotalGb']).toBe('number');
    expect(typeof res['cpuCores']).toBe('number');
    expect((res['cpuCores'] as number) > 0).toBe(true);
    expect(String(res['message'])).toContain('System diagnostics, sir');
  });

  it('system.briefing returns time and task count summary', async () => {
    const impl = createSystemBriefingImplementation();
    const res = await impl({});
    expect(res['success']).toBe(true);
    expect(typeof res['openTaskCount']).toBe('number');
    expect(String(res['message'])).toContain('All Ultron systems are online and ready.');
  });

  it('macro.run supports coding_mode, chill_mode, focus_mode, and rejects unknown macros', async () => {
    const impl = createMacroRunImplementation();
    const coding = await impl({ macro: 'coding_mode' });
    expect(coding['success']).toBe(true);
    expect(coding['macro']).toBe('coding_mode');

    const chill = await impl({ macro: 'chill_mode' });
    expect(chill['success']).toBe(true);

    const focus = await impl({ macro: 'focus_mode' });
    expect(focus['success']).toBe(true);

    const unknown = await impl({ macro: 'invalid_mode' });
    expect(unknown['success']).toBe(false);
  });

  it('clipboard.read and clipboard.write run safely in test environment', async () => {
    const readImpl = createClipboardReadImplementation();
    const writeImpl = createClipboardWriteImplementation();

    const readRes = await readImpl({});
    expect(readRes['success']).toBe(true);

    const writeRes = await writeImpl({ text: 'hello ultron' });
    expect(writeRes['success']).toBe(true);

    const emptyWrite = await writeImpl({ text: '' });
    expect(emptyWrite['success']).toBe(false);
  });

  it('file.find searches only inside the confined workspace directory', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'ultron-find-'));
    try {
      mkdirSync(join(tempDir, 'notes'), { recursive: true });
      writeFileSync(join(tempDir, 'notes', 'meeting_plan.md'), '# Plan');
      writeFileSync(join(tempDir, 'other.txt'), 'ignore');

      const impl = createFileFindImplementation(tempDir);
      const found = await impl({ query: 'meeting' });
      expect(found['success']).toBe(true);
      expect(found['matches']).toEqual(['notes/meeting_plan.md']);

      const missing = await impl({ query: 'nonexistent_xyz' });
      expect(missing['success']).toBe(true);
      expect(missing['matches']).toEqual([]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('matchFastPathProposal routes all new English and Hindi commands cleanly', () => {
    expect(matchFastPathProposal('what is on my screen?')?.toolId).toBe('screen.inspect');
    expect(matchFastPathProposal('screen par kya hai')?.toolId).toBe('screen.inspect');
    expect(matchFastPathProposal('give me my morning briefing')?.toolId).toBe('system.briefing');
    expect(matchFastPathProposal('start coding mode')?.arguments).toEqual({ macro: 'coding_mode' });
    expect(matchFastPathProposal('read clipboard')?.toolId).toBe('clipboard.read');
    expect(matchFastPathProposal('minimize all')?.arguments).toEqual({ action: 'minimize_all' });
    expect(matchFastPathProposal('brightness 75%')?.arguments).toEqual({
      action: 'brightness_set',
      value: 75
    });
    expect(matchFastPathProposal('next song')?.arguments).toEqual({ action: 'media_next' });
    expect(matchFastPathProposal('system health')?.toolId).toBe('system.diagnostics');
    expect(matchFastPathProposal('find file budget')?.arguments).toEqual({ query: 'budget' });
    expect(matchFastPathProposal('क्रोम खोलो')?.toolId).toBe('app.open');
    expect(matchFastPathProposal('गाना चलाओ')?.toolId).toBe('app.open');
  });
});


describe('System Control Extensions & Hinglish Fast-Paths', () => {
  it('system.control supports focus_app and network safely in test mode', async () => {
    const impl = createSystemControlImplementation();
    const focusRes = await impl({ action: 'focus_app', target: 'Chrome' });
    expect(focusRes['success']).toBe(true);
    expect(focusRes['target']).toBe('Chrome');

    const emptyFocus = await impl({ action: 'focus_app', target: '' });
    expect(emptyFocus['success']).toBe(false);

    const netRes = await impl({ action: 'network' });
    expect(netRes['success']).toBe(true);
    expect(netRes['action']).toBe('network');
  });

  it('matchFastPathProposal routes focus_app, network, and Hinglish time/battery commands', () => {
    expect(matchFastPathProposal('switch to chrome')?.arguments).toEqual({
      action: 'focus_app',
      target: 'Chrome'
    });
    expect(matchFastPathProposal('chrome par jao')?.arguments).toEqual({
      action: 'focus_app',
      target: 'Chrome'
    });
    expect(matchFastPathProposal('check internet')?.arguments).toEqual({ action: 'network' });
    expect(matchFastPathProposal('net chal raha hai kya')?.arguments).toEqual({ action: 'network' });
    expect(matchFastPathProposal('kitne baje hain')?.toolId).toBe('system.dateTime');
    expect(matchFastPathProposal('battery kitni bachi hai')?.arguments).toEqual({ action: 'battery' });
  });
});
