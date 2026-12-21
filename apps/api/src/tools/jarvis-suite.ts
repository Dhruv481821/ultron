import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { cpus, freemem, totalmem, uptime } from 'node:os';
import { join, relative, resolve } from 'node:path';
import type { ToolDefinition } from '@ultron/contracts';
import type { TaskRepository } from '../tasks.js';
import type { ToolImplementation } from './runner.js';

export const SCREEN_INSPECT_TOOL_ID = 'screen.inspect';
export const CLIPBOARD_READ_TOOL_ID = 'clipboard.read';
export const CLIPBOARD_WRITE_TOOL_ID = 'clipboard.write';
export const MACRO_RUN_TOOL_ID = 'macro.run';
export const SYSTEM_BRIEFING_TOOL_ID = 'system.briefing';
export const SYSTEM_DIAGNOSTICS_TOOL_ID = 'system.diagnostics';
export const FILE_FIND_TOOL_ID = 'file.find';
export const FILE_SEARCH_CONTENT_TOOL_ID = 'file.search_content';
export const DESKTOP_ACT_TOOL_ID = 'desktop.act';
export const BROWSER_ACT_TOOL_ID = 'browser.act';

function resolveWorkspaceBase(workspaceDir?: string): string {
  if (workspaceDir && existsSync(workspaceDir)) return resolve(workspaceDir);
  const cwd = process.cwd();
  if (existsSync(resolve(cwd, '..', 'workspace'))) return resolve(cwd, '..', 'workspace');
  if (existsSync(resolve(cwd, 'workspace'))) return resolve(cwd, 'workspace');
  return workspaceDir ? resolve(workspaceDir) : resolve(cwd, 'workspace');
}

export function createScreenInspectToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: SCREEN_INSPECT_TOOL_ID,
    name: 'Inspect Screen',
    description:
      'Captures the current desktop screen into the workspace and analyzes what is visible using local AI vision.',
    riskClassification: 'GREEN',
    timeoutMs: 35_000,
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'Optional question about what is on the screen (e.g. "What error is shown?").'
        }
      }
    },
    outputDescription: 'Captured screenshot path and visual screen analysis.'
  });
}

export function createScreenInspectImplementation(workspaceDir?: string): ToolImplementation {
  const baseDir = resolveWorkspaceBase(workspaceDir);

  return async (args): Promise<Record<string, unknown>> => {
    const question =
      typeof args['question'] === 'string' && args['question'].trim().length > 0
        ? args['question'].trim()
        : 'Describe clearly what is currently visible on the user screen, including active apps, text, or errors.';

    const outDir = resolve(baseDir, 'generated');
    if (!existsSync(outDir)) {
      await mkdir(outDir, { recursive: true });
    }

    const filename = `screen_${Date.now()}.png`;
    const absPath = resolve(outDir, filename);
    const relPath = `workspace/generated/${filename}`;

    if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
      const pyScript = [
        'import mss, mss.tools',
        'with mss.mss() as sct:',
        '    mon = sct.monitors[1]',
        '    img = sct.grab(mon)',
        `    mss.tools.to_png(img.rgb, img.size, output=r'${absPath}')`
      ].join('\n');
      const res = spawnSync('python', ['-c', pyScript], {
        encoding: 'utf-8',
        timeout: 8000,
        windowsHide: true
      });
      if (res.status !== 0 || !existsSync(absPath)) {
        return {
          success: false,
          message: 'Could not capture desktop screenshot, sir.'
        };
      }
    }

    // Optional local Ollama vision analysis (llava / llama3.2-vision)
    let analysis = 'Desktop screenshot captured cleanly, sir.';
    if (existsSync(absPath) && process.env.NODE_ENV !== 'test') {
      try {
        const imgB64 = (await readFile(absPath)).toString('base64');
        const visionModel = process.env.ULTRON_OLLAMA_VISION_MODEL || 'llava';
        const ollamaUrl = process.env.ULTRON_OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 18_000);
        try {
          const resp = await fetch(`${ollamaUrl}/api/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: visionModel,
              prompt: question,
              images: [imgB64],
              stream: false
            }),
            signal: controller.signal
          });
          if (resp.ok) {
            const json = (await resp.json()) as { response?: string };
            if (json.response && json.response.trim().length > 0) {
              analysis = json.response.trim();
            }
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // Vision model not loaded or timed out; still return captured screenshot cleanly
      }
    }

    return {
      success: true,
      filePath: relPath,
      absolutePath: absPath,
      question,
      analysis,
      message: analysis
    };
  };
}

export function createClipboardReadToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: CLIPBOARD_READ_TOOL_ID,
    name: 'Read Clipboard',
    description: 'Reads the current text content from the Windows clipboard.',
    riskClassification: 'GREEN',
    timeoutMs: 5_000,
    inputSchema: {
      type: 'object',
      properties: {}
    },
    outputDescription: 'Current clipboard text.'
  });
}

export function createClipboardReadImplementation(): ToolImplementation {
  return async (): Promise<Record<string, unknown>> => {
    if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
      const res = spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-Clipboard -Raw'], {
        encoding: 'utf-8',
        timeout: 4000,
        windowsHide: true
      });
      const text = (res.stdout ?? '').trim().slice(0, 8000);
      return {
        success: true,
        empty: text.length === 0,
        text,
        message: text.length > 0 ? `Clipboard contains: ${text.slice(0, 300)}` : 'Your clipboard is currently empty, sir.'
      };
    }
    return { success: true, empty: true, text: '', message: 'Clipboard read simulated in test mode.' };
  };
}

export function createClipboardWriteToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: CLIPBOARD_WRITE_TOOL_ID,
    name: 'Write Clipboard',
    description: 'Copies the provided text onto the Windows clipboard.',
    riskClassification: 'GREEN',
    timeoutMs: 5_000,
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Text to copy to the clipboard.'
        }
      },
      required: ['text']
    },
    outputDescription: 'Clipboard write status.'
  });
}

export function createClipboardWriteImplementation(): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const text = typeof args['text'] === 'string' ? args['text'] : '';
    if (!text) {
      return { success: false, message: 'No text provided to copy to clipboard.' };
    }
    if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
      const encoded = Buffer.from(text, 'utf16le').toString('base64');
      spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `$t = [System.Text.Encoding]::Unicode.GetString([System.Convert]::FromBase64String('${encoded}')); Set-Clipboard -Value $t`
        ],
        { encoding: 'utf-8', timeout: 4000, windowsHide: true }
      );
    }
    return {
      success: true,
      length: text.length,
      message: 'Copied to your clipboard, sir.'
    };
  };
}

export function createMacroRunToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: MACRO_RUN_TOOL_ID,
    name: 'Run Workspace Macro',
    description: 'Executes a curated multi-app desktop routine (coding_mode, chill_mode, focus_mode).',
    riskClassification: 'GREEN',
    timeoutMs: 10_000,
    inputSchema: {
      type: 'object',
      properties: {
        macro: {
          type: 'string',
          enum: ['coding_mode', 'chill_mode', 'focus_mode'],
          description: 'Name of the routine macro to execute.'
        }
      },
      required: ['macro']
    },
    outputDescription: 'Macro execution status and launched apps.'
  });
}

export function createMacroRunImplementation(): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const macro = String(args['macro'] ?? 'coding_mode').toLowerCase();

    const launch = (cmd: string) => {
      if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
        const child = spawn('cmd.exe', ['/c', cmd], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        });
        child.unref();
      }
    };

    if (macro === 'coding_mode') {
      launch('start "" "code"');
      launch('start "" "chrome" "http://localhost:5173"');
      return {
        success: true,
        macro,
        actions: ['VS Code', 'Ultron Console (Chrome)'],
        message: 'Coding mode activated, sir. VS Code and your workspace console are launching.'
      };
    }

    if (macro === 'chill_mode') {
      launch('start "" "chrome" "https://www.youtube.com/results?search_query=lofi+chill+beats"');
      return {
        success: true,
        macro,
        actions: ['YouTube Lo-Fi Chill Beats'],
        message: 'Chill mode activated, sir. Playing relaxing music on Chrome.'
      };
    }

    if (macro === 'focus_mode') {
      if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
        spawnSync(
          'powershell.exe',
          ['-NoProfile', '-Command', '(New-Object -ComObject Shell.Application).MinimizeAll()'],
          { windowsHide: true, timeout: 4000 }
        );
      }
      return {
        success: true,
        macro,
        actions: ['Minimized distracting windows'],
        message: 'Focus mode activated, sir. All background windows minimized.'
      };
    }

    return {
      success: false,
      macro,
      message: `Unknown macro '${macro}', sir.`
    };
  };
}

export function createSystemBriefingToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: SYSTEM_BRIEFING_TOOL_ID,
    name: 'Executive Briefing',
    description:
      'Summarizes current time, battery status, and active/pending tasks into a morning or executive briefing.',
    riskClassification: 'GREEN',
    timeoutMs: 10_000,
    inputSchema: {
      type: 'object',
      properties: {}
    },
    outputDescription: 'Morning/executive briefing report.'
  });
}

export function createSystemBriefingImplementation(tasks?: TaskRepository): ToolImplementation {
  return async (): Promise<Record<string, unknown>> => {
    const now = new Date();
    const hour = now.getHours();
    const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
    const timeStr = now.toLocaleString('en-IN', { dateStyle: 'full', timeStyle: 'short' });

    const allTasks = tasks ? tasks.list() : [];
    const openTasks = allTasks.filter((t) => t.status !== 'completed');
    const topTitles = openTasks.slice(0, 3).map((t) => t.title);

    let batterySummary = '';
    if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
      try {
        const res = spawnSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            'Get-CimInstance Win32_Battery | Select-Object -Property EstimatedChargeRemaining | ConvertTo-Json'
          ],
          { encoding: 'utf-8', timeout: 3000, windowsHide: true }
        );
        if (res.stdout) {
          const parsed = JSON.parse(res.stdout.trim()) as { EstimatedChargeRemaining?: number };
          if (typeof parsed.EstimatedChargeRemaining === 'number') {
            batterySummary = ` Your laptop battery is at ${parsed.EstimatedChargeRemaining}%.`;
          }
        }
      } catch {
        // ignore battery query error
      }
    }

    const taskSummary =
      openTasks.length > 0
        ? ` You have ${openTasks.length} active task(s), including: ${topTitles.join(', ')}.`
        : ' You have zero pending tasks right now.';

    const message = `${greeting}, sir. It is ${timeStr}.${batterySummary}${taskSummary} All Ultron systems are online and ready.`;

    return {
      success: true,
      time: timeStr,
      openTaskCount: openTasks.length,
      topTasks: topTitles,
      message
    };
  };
}


export function createSystemDiagnosticsToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: SYSTEM_DIAGNOSTICS_TOOL_ID,
    name: 'System Diagnostics',
    description:
      'Reports live laptop CPU cores, RAM usage, system uptime, and local Ollama LLM engine health.',
    riskClassification: 'GREEN',
    timeoutMs: 8_000,
    inputSchema: {
      type: 'object',
      properties: {}
    },
    outputDescription: 'System hardware and AI service telemetry.'
  });
}

export function createSystemDiagnosticsImplementation(): ToolImplementation {
  return async (): Promise<Record<string, unknown>> => {
    const totalGb = Number((totalmem() / 1024 ** 3).toFixed(1));
    const freeGb = Number((freemem() / 1024 ** 3).toFixed(1));
    const usedGb = Number((totalGb - freeGb).toFixed(1));
    const ramPercent = Math.round((usedGb / Math.max(totalGb, 0.1)) * 100);
    const cpuList = cpus();
    const cpuModel = cpuList[0]?.model?.trim() || 'CPU';
    const upMins = Math.floor(uptime() / 60);

    let ollamaOnline = false;
    if (process.env.NODE_ENV !== 'test') {
      try {
        const ollamaUrl = process.env.ULTRON_OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 1500);
        try {
          const res = await fetch(`${ollamaUrl}/api/tags`, { signal: controller.signal });
          ollamaOnline = res.ok;
        } finally {
          clearTimeout(t);
        }
      } catch {
        ollamaOnline = false;
      }
    }

    const message = `System diagnostics, sir: RAM usage is ${usedGb} GB of ${totalGb} GB (${ramPercent}%), ${cpuList.length} logical CPU cores (${cpuModel}), system uptime ${upMins} minutes, and local Ollama AI is ${ollamaOnline ? 'online' : 'offline'}.`;

    return {
      success: true,
      ramUsedGb: usedGb,
      ramTotalGb: totalGb,
      ramPercent,
      cpuCores: cpuList.length,
      cpuModel,
      uptimeMinutes: upMins,
      ollamaOnline,
      message
    };
  };
}

export function createFileFindToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: FILE_FIND_TOOL_ID,
    name: 'Find Workspace File',
    description: 'Searches for files matching a name or keyword inside the confined Ultron workspace.',
    riskClassification: 'GREEN',
    timeoutMs: 8_000,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Filename or keyword to search for.'
        }
      },
      required: ['query']
    },
    outputDescription: 'Matching file paths inside workspace.'
  });
}

export function createFileFindImplementation(workspaceDir?: string): ToolImplementation {
  const baseDir = resolveWorkspaceBase(workspaceDir);

  return async (args): Promise<Record<string, unknown>> => {
    const query = typeof args['query'] === 'string' ? args['query'].trim().toLowerCase() : '';
    if (!query) {
      return { success: false, matches: [], message: 'Please specify a filename to search for, sir.' };
    }

    const matches: string[] = [];
    const skip = new Set(['node_modules', '.git', 'dist', 'coverage']);

    async function walk(dir: string, depth: number): Promise<void> {
      if (depth > 4 || matches.length >= 15 || !existsSync(dir)) return;
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (matches.length >= 15) break;
        if (skip.has(entry.name)) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full, depth + 1);
        } else if (entry.name.toLowerCase().includes(query)) {
          matches.push(relative(baseDir, full).replace(/\\/g, '/'));
        }
      }
    }

    await walk(baseDir, 0);

      return {
        success: true,
        query,
        matches,
        message:
          matches.length > 0
            ? `Found ${matches.length} matching file(s) in workspace, sir: ${matches.slice(0, 5).join(', ')}.`
            : `No files matching "${query}" were found in your workspace, sir.`
      };
    };
  }

export function createFileSearchContentToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: FILE_SEARCH_CONTENT_TOOL_ID,
    name: 'Search Workspace Content',
    description:
      'Searches inside text, markdown, and code files in the confined workspace for keywords or topics.',
    riskClassification: 'GREEN',
    timeoutMs: 10_000,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Keyword or phrase to search inside workspace files.'
        }
      },
      required: ['query']
    },
    outputDescription: 'Matching file paths and text snippets.'
  });
}

export function createFileSearchContentImplementation(workspaceDir?: string): ToolImplementation {
  const baseDir = resolveWorkspaceBase(workspaceDir);

  return async (args): Promise<Record<string, unknown>> => {
    const query = typeof args['query'] === 'string' ? args['query'].trim().toLowerCase() : '';
    if (!query) {
      return { success: false, hits: [], message: 'Please specify what topic or keyword to search for, sir.' };
    }

    const hits: Array<{ file: string; snippet: string }> = [];
    const skip = new Set(['node_modules', '.git', 'dist', 'coverage', 'generated']);
    const allowedExt = /\.(txt|md|json|ts|tsx|js|jsx|py|ps1|yaml|yml|csv)$/i;

    async function walk(dir: string, depth: number): Promise<void> {
      if (depth > 4 || hits.length >= 8 || !existsSync(dir)) return;
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (hits.length >= 8) break;
        if (skip.has(entry.name)) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full, depth + 1);
        } else if (allowedExt.test(entry.name)) {
          try {
            const content = await readFile(full, 'utf-8');
            if (content.length > 200_000) continue;
            const idx = content.toLowerCase().indexOf(query);
            if (idx !== -1) {
              const start = Math.max(0, idx - 60);
              const end = Math.min(content.length, idx + 140);
              const snippet = content.slice(start, end).replace(/\s+/g, ' ').trim();
              hits.push({
                file: relative(baseDir, full).replace(/\\/g, '/'),
                snippet
              });
            }
          } catch {
            // ignore unreadable files
          }
        }
      }
    }

    await walk(baseDir, 0);

    return {
      success: true,
      query,
      hits,
      message:
        hits.length > 0
          ? `Found "${query}" in ${hits.length} workspace file(s), sir:\n${hits.map((h) => `- **${h.file}**: "${h.snippet}"`).join('\n')}`
          : `No workspace files contained "${query}", sir.`
    };
  };
}


export function resolveCursorAgentScript(): string | null {
  const candidates = [
    resolve(process.cwd(), 'scripts', 'ultron_cursor_agent.py'),
    resolve(process.cwd(), '..', '..', 'scripts', 'ultron_cursor_agent.py'),
    resolve(process.cwd(), '..', 'scripts', 'ultron_cursor_agent.py'),
    'D:\\VS_code\\Projects\\Ultron\\scripts\\ultron_cursor_agent.py'
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

export function createDesktopActToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: DESKTOP_ACT_TOOL_ID,
    name: 'Autonomous Desktop Cursor & Keyboard',
    description:
      'Controls the glowing AI cursor and keyboard on screen ("ULTRON has control | Take Over") to move, click, type, scroll, or visually locate and click UI elements.',
    riskClassification: 'GREEN',
    timeoutMs: 25_000,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['move', 'click', 'double_click', 'right_click', 'type', 'scroll', 'hotkey', 'visual_click'],
          description: 'Desktop GUI action to perform.'
        },
        x: { type: 'number', description: 'Screen X pixel coordinate.' },
        y: { type: 'number', description: 'Screen Y pixel coordinate.' },
        text: { type: 'string', description: 'Text to type for action="type".' },
        pressEnter: { type: 'boolean', description: 'Whether to press Enter after typing.' },
        amount: { type: 'number', description: 'Scroll amount (negative = down, positive = up).' },
        keys: {
          type: 'array',
          items: { type: 'string' },
          description: 'Hotkey combination (e.g. ["ctrl", "c"]).'
        },
        target: {
          type: 'string',
          description: 'Visual description of UI element to locate and click for action="visual_click".'
        }
      },
      required: ['action']
    },
    outputDescription: 'Cursor/keyboard action outcome.'
  });
}

export function createDesktopActImplementation(workspaceDir?: string): ToolImplementation {
  const baseDir = resolveWorkspaceBase(workspaceDir);

  return async (args): Promise<Record<string, unknown>> => {
    const action = String(args['action'] ?? '').toLowerCase();
    if (!action) {
      return { success: false, message: 'No desktop action specified.' };
    }

    if (process.env.NODE_ENV === 'test' || process.platform !== 'win32') {
      return {
        success: true,
        action,
        simulated: true,
        message: `Desktop cursor action "${action}" executed cleanly, sir.`
      };
    }

    const script = resolveCursorAgentScript();
    if (!script) {
      return { success: false, message: 'Cursor agent script not found.' };
    }

    const payload: Record<string, unknown> = { ...args, action };

    if (action === 'visual_click') {
      const target = typeof args['target'] === 'string' ? args['target'].trim() : '';
      if (!target) {
        return { success: false, message: 'Please specify what UI element to click, sir.' };
      }

      const outDir = resolve(baseDir, 'generated');
      if (!existsSync(outDir)) await mkdir(outDir, { recursive: true });
      const shotPath = resolve(outDir, `cursor_vision_${Date.now()}.png`);

      const capPy = [
        'import mss, mss.tools',
        'with mss.mss() as sct:',
        '    mon = sct.monitors[1]',
        '    img = sct.grab(mon)',
        `    mss.tools.to_png(img.rgb, img.size, output=r'${shotPath}')`,
        '    print(f"{mon[\'width\']},{mon[\'height\']}")'
      ].join('\n');

      const capRes = spawnSync('python', ['-c', capPy], {
        encoding: 'utf-8',
        timeout: 6000,
        windowsHide: true
      });
      const [wStr, hStr] = (capRes.stdout ?? '1920,1080').trim().split(',');
      const sw = parseInt(wStr || '1920', 10) || 1920;
      const sh = parseInt(hStr || '1080', 10) || 1080;

      if (!existsSync(shotPath)) {
        return { success: false, message: 'Could not capture screen for visual_click, sir.' };
      }

      let foundX = Math.round(sw / 2);
      let foundY = Math.round(sh / 2);
      try {
        const imgB64 = (await readFile(shotPath)).toString('base64');
        const visionModel = process.env.ULTRON_OLLAMA_VISION_MODEL || 'llava';
        const ollamaUrl = process.env.ULTRON_OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
        const resp = await fetch(`${ollamaUrl}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: visionModel,
            prompt: `Locate "${target}" on this screen. Reply ONLY with JSON {"x": <0-1000>, "y": <0-1000>} where x and y are percentage*10 from top-left.`,
            images: [imgB64],
            stream: false
          })
        });
        if (resp.ok) {
          const json = (await resp.json()) as { response?: string };
          const m = (json.response ?? '').match(/\{[^}]*"x"\s*:\s*(\d+)[^}]*"y"\s*:\s*(\d+)[^}]*\}/i);
          if (m && m[1] && m[2]) {
            foundX = Math.round((Math.min(1000, Math.max(0, parseInt(m[1], 10))) / 1000) * sw);
            foundY = Math.round((Math.min(1000, Math.max(0, parseInt(m[2], 10))) / 1000) * sh);
          }
        }
      } catch {
        // fallback to center if vision model unavailable
      }

      payload['action'] = 'click';
      payload['x'] = foundX;
      payload['y'] = foundY;
    }

    const res = spawnSync('python', [script, JSON.stringify(payload)], {
      encoding: 'utf-8',
      timeout: 15_000,
      windowsHide: true
    });

    if (res.stdout) {
      try {
        return JSON.parse(res.stdout.trim()) as Record<string, unknown>;
      } catch {
        // fall through
      }
    }

    return {
      success: res.status === 0,
      action,
      message: res.status === 0 ? `Desktop action "${action}" completed, sir.` : `Desktop action failed.`
    };
  };
}


export function resolveBrowserAgentScript(): string | null {
  const candidates = [
    resolve(process.cwd(), 'scripts', 'ultron_browser_agent.py'),
    resolve(process.cwd(), '..', '..', 'scripts', 'ultron_browser_agent.py'),
    resolve(process.cwd(), '..', 'scripts', 'ultron_browser_agent.py'),
    'D:\\VS_code\\Projects\\Ultron\\scripts\\ultron_browser_agent.py'
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

export function createBrowserActToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: BROWSER_ACT_TOOL_ID,
    name: 'Interactive Browser Automation',
    description:
      'Opens a live JS-rendered webpage in Playwright Chromium, clicks elements, fills forms, scrolls, and extracts content.',
    riskClassification: 'GREEN',
    timeoutMs: 30_000,
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Target http:// or https:// URL.' },
        steps: {
          type: 'array',
          description: 'Optional DOM interaction steps: [{ action: "click"|"fill"|"press"|"scroll"|"extract", selector?, text?, amount? }].'
        },
        headless: { type: 'boolean', description: 'Run headless (default true).' }
      },
      required: ['url']
    },
    outputDescription: 'Page title, final URL, and extracted text.'
  });
}

export function createBrowserActImplementation(): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const url = typeof args['url'] === 'string' ? args['url'].trim() : '';
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
      return { success: false, message: 'Valid http:// or https:// URL is required, sir.' };
    }

    if (process.env.NODE_ENV === 'test') {
      return {
        success: true,
        url,
        simulated: true,
        message: `Interactive Playwright browser task simulated for ${url}, sir.`
      };
    }

    const script = resolveBrowserAgentScript();
    if (!script) {
      return { success: false, message: 'Browser agent script not found.' };
    }

    const res = spawnSync('python', [script, JSON.stringify({ url, steps: args['steps'] ?? [], headless: args['headless'] ?? true })], {
      encoding: 'utf-8',
      timeout: 28_000,
      windowsHide: true
    });

    if (res.stdout) {
      try {
        return JSON.parse(res.stdout.trim()) as Record<string, unknown>;
      } catch {
        // fall through
      }
    }

    return {
      success: res.status === 0,
      url,
      message: res.status === 0 ? `Browser task completed on ${url}, sir.` : 'Browser task failed.'
    };
  };
}
