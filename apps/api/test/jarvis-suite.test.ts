import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detectImplicitMemoryFact,
  matchChainedFastPathProposals,
  matchFastPathProposal
} from '../src/orchestrator/orchestrator.js';
import { createSystemControlImplementation } from '../src/tools/app-tools.js';
import {
  createBrowserActImplementation,
  createClipboardReadImplementation,
  createClipboardWriteImplementation,
  createDesktopActImplementation,
  createFileFindImplementation,
  createFileSearchContentImplementation,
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


describe('Chained Commands, Auto-Memory & Workspace RAG', () => {
  it('matchChainedFastPathProposals splits multi-step commands safely', () => {
    const chain = matchChainedFastPathProposals('check my battery and then open chrome');
    expect(chain).toBeDefined();
    expect(chain?.length).toBe(2);
    expect(chain?.[0]?.toolId).toBe('system.control');
    expect(chain?.[1]?.toolId).toBe('app.open');

    // Compound single-app open should NOT be split
    expect(matchChainedFastPathProposals('open chrome and antigravity')).toBeUndefined();
  });

  it('detectImplicitMemoryFact extracts persistent personal facts safely', () => {
    expect(detectImplicitMemoryFact('I live in Mumbai')).toBe('I live in Mumbai');
    expect(detectImplicitMemoryFact('I work as a software engineer')).toBe('I work as a software engineer');
    expect(detectImplicitMemoryFact('my favorite language is TypeScript')).toBe(
      'my favorite language is TypeScript'
    );
    expect(detectImplicitMemoryFact('what is my name?')).toBeUndefined();
  });

  it('file.search_content searches inside workspace files and returns snippets', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'ultron-rag-'));
    try {
      mkdirSync(join(tempDir, 'docs'), { recursive: true });
      writeFileSync(
        join(tempDir, 'docs', 'deploy.md'),
        '# Vercel Deployment\nRun vercel --prod inside apps/web to deploy cleanly.'
      );

      const impl = createFileSearchContentImplementation(tempDir);
      const res = await impl({ query: 'vercel' });
      expect(res['success']).toBe(true);
      expect(Array.isArray(res['hits'])).toBe(true);
      expect((res['hits'] as Array<{ file: string }>)[0]?.file).toBe('docs/deploy.md');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});


describe('Autonomous AI Cursor (desktop.act)', () => {
  it('supports simulated desktop cursor/keyboard actions safely in test mode', async () => {
    const impl = createDesktopActImplementation();
    const res = await impl({ action: 'click', x: 200, y: 300 });
    expect(res['success']).toBe(true);
    expect(res['simulated']).toBe(true);

    const scrollFast = matchFastPathProposal('scroll down');
    expect(scrollFast?.toolId).toBe('desktop.act');
    expect(scrollFast?.arguments).toEqual({ action: 'scroll', amount: -400 });

    const clickFast = matchFastPathProposal('click on the Approvals button');
    expect(clickFast?.toolId).toBe('desktop.act');
    expect(clickFast?.arguments).toEqual({ action: 'visual_click', target: 'approvals' });
  });
});


describe('Interactive Playwright Browser Agent (browser.act)', () => {
  it('validates URLs and simulates Playwright execution safely in test mode', async () => {
    const impl = createBrowserActImplementation();
    const bad = await impl({ url: 'ftp://invalid.local' });
    expect(bad['success']).toBe(false);

    const ok = await impl({ url: 'https://example.com', steps: [{ action: 'extract' }] });
    expect(ok['success']).toBe(true);
    expect(ok['simulated']).toBe(true);

    const fast = matchFastPathProposal('inspect webpage https://example.com');
    expect(fast?.toolId).toBe('browser.act');
    expect(fast?.arguments['url']).toBe('https://example.com');
  });
});
