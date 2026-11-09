import { describe, expect, it } from 'vitest';
import {
  APP_OPEN_TOOL_ID,
  APP_CLOSE_TOOL_ID,
  SYSTEM_CONTROL_TOOL_ID,
  createAppOpenToolDefinition,
  createAppCloseToolDefinition,
  createSystemControlToolDefinition,
  createAppOpenImplementation,
  createAppCloseImplementation,
  createSystemControlImplementation
} from '../src/tools/app-tools.js';
import { createToolSystem } from '../src/tools/index.js';
import { matchFastPathProposal } from '../src/orchestrator/orchestrator.js';

describe('Desktop Application & Laptop Control Tools (JARVIS Desktop Suite)', () => {
  it('exposes valid GREEN tool definitions for app.open, app.close, and system.control', () => {
    const openDef = createAppOpenToolDefinition();
    expect(openDef.id).toBe(APP_OPEN_TOOL_ID);
    expect(openDef.riskClassification).toBe('GREEN');
    expect(openDef.inputSchema.required).toContain('app');

    const closeDef = createAppCloseToolDefinition();
    expect(closeDef.id).toBe(APP_CLOSE_TOOL_ID);
    expect(closeDef.riskClassification).toBe('GREEN');
    expect(closeDef.inputSchema.required).toContain('app');

    const sysDef = createSystemControlToolDefinition();
    expect(sysDef.id).toBe(SYSTEM_CONTROL_TOOL_ID);
    expect(sysDef.riskClassification).toBe('GREEN');
    expect(sysDef.inputSchema.required).toContain('action');
  });

  it('registers app tools in createToolSystem', () => {
    const system = createToolSystem();
    const capabilities = system.capability.list();
    const ids = capabilities.map((c) => c.id);

    expect(ids).toContain(APP_OPEN_TOOL_ID);
    expect(ids).toContain(APP_CLOSE_TOOL_ID);
    expect(ids).toContain(SYSTEM_CONTROL_TOOL_ID);
  });

  it('handles app.open for known apps with safe return schema', async () => {
    const openImpl = createAppOpenImplementation();

    // Test missing app
    const resEmpty = await openImpl({ app: '' }, { signal: new AbortController().signal });
    expect(resEmpty['success']).toBe(false);

    // Test launching notepad or known application
    const resNotepad = await openImpl({ app: 'notepad' }, { signal: new AbortController().signal });
    expect(resNotepad['opened']).toBe(true);
    expect(resNotepad['app']).toBe('notepad');
  });

  it('handles app.open with special target shortcuts (youtube, search, downloads)', async () => {
    const openImpl = createAppOpenImplementation();

    const resYt = await openImpl(
      { app: 'chrome', target: 'youtube' },
      { signal: new AbortController().signal }
    );
    expect(resYt['opened']).toBe(true);
    expect(resYt['target']).toBe('https://www.youtube.com');

    const resSearch = await openImpl(
      { app: 'chrome', target: 'search artificial intelligence' },
      { signal: new AbortController().signal }
    );
    expect(resSearch['opened']).toBe(true);
    expect(String(resSearch['target'])).toContain('google.com/search?q=artificial%20intelligence');
  });

  it('handles app.close gracefully when application is not active', async () => {
    const closeImpl = createAppCloseImplementation();
    const res = await closeImpl({ app: 'nonexistent-app-xyz' }, { signal: new AbortController().signal });
    expect(res['app']).toBe('nonexistent-app-xyz');
    expect(typeof res['message']).toBe('string');
  });

  it('handles system.control actions (battery, lock, volume)', async () => {
    const sysImpl = createSystemControlImplementation();

    const resBattery = await sysImpl({ action: 'battery' }, { signal: new AbortController().signal });
    expect(resBattery['success']).toBe(true);
    expect(resBattery['action']).toBe('battery');

    const resVol = await sysImpl({ action: 'volume_up' }, { signal: new AbortController().signal });
    expect(resVol['success']).toBe(true);
    expect(resVol['action']).toBe('volume_up');
  });

  it('handles app.open for calculator with arithmetic expressions and computes sum', async () => {
    const openImpl = createAppOpenImplementation();

    const resCalc = await openImpl(
      { app: 'calculator', target: '10+2' },
      { signal: new AbortController().signal }
    );
    expect(resCalc['opened']).toBe(true);
    expect(resCalc['app']).toBe('calc');
    expect(resCalc['calculation']).toBe(12);
    expect(resCalc['expression']).toBe('10+2');
  });

  it('matches fast-path proposals for compound calculator, pure math, and memory commands', () => {
    // Compound calculator with arithmetic
    const calcProp = matchFastPathProposal('open calculator and add 10+2');
    expect(calcProp).toBeDefined();
    expect(calcProp?.toolId).toBe('app.open');
    expect(calcProp?.arguments).toEqual({ app: 'calculator', target: '10+2' });

    // Pure math expressions
    const pureMath = matchFastPathProposal('add 10+2');
    expect(pureMath).toBeDefined();
    expect(pureMath?.toolId).toBe('math.calculate');
    expect(pureMath?.arguments).toEqual({ expression: '10+2' });

    const whatIsMath = matchFastPathProposal('what is 50*4');
    expect(whatIsMath).toBeDefined();
    expect(whatIsMath?.toolId).toBe('math.calculate');
    expect(whatIsMath?.arguments).toEqual({ expression: '50*4' });

    // Remember name
    const remName = matchFastPathProposal('my name is Dhruv Sharma');
    expect(remName).toBeDefined();
    expect(remName?.toolId).toBe('memory.remember');
    expect(remName?.arguments).toEqual({ content: 'User name is Dhruv Sharma', type: 'fact' });

    // Forget name
    const forName = matchFastPathProposal('forget my name');
    expect(forName).toBeDefined();
    expect(forName?.toolId).toBe('memory.forget');
    expect(forName?.arguments).toEqual({ query: 'name' });

    // Play music on youtube / chrome
    const ytMusic = matchFastPathProposal('play music on youtube on chrome browser');
    expect(ytMusic).toBeDefined();
    expect(ytMusic?.toolId).toBe('app.open');
    expect(ytMusic?.arguments).toEqual({
      app: 'chrome',
      target: 'https://www.youtube.com/results?search_query=music'
    });

    const ytBeliever = matchFastPathProposal('play believer on youtube');
    expect(ytBeliever).toBeDefined();
    expect(ytBeliever?.toolId).toBe('app.open');
    expect(ytBeliever?.arguments).toEqual({
      app: 'chrome',
      target: 'https://www.youtube.com/results?search_query=believer'
    });

    // Play music on spotify
    const spotifyPlay = matchFastPathProposal('play lofi on spotify');
    expect(spotifyPlay).toBeDefined();
    expect(spotifyPlay?.toolId).toBe('app.open');
    expect(spotifyPlay?.arguments).toEqual({
      app: 'spotify',
      target: 'https://open.spotify.com/search/lofi'
    });
  });

  it('handles app.open for youtube queries gracefully', async () => {
    const openImpl = createAppOpenImplementation();

    const resYt = await openImpl(
      { app: 'youtube', target: 'play music' },
      { signal: new AbortController().signal }
    );
    expect(resYt['opened']).toBe(true);
    expect(resYt['target']).toBe('https://www.youtube.com/results?search_query=music');
  });
});
