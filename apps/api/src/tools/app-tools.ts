import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ToolDefinition } from '@ultron/contracts';
import { loadSocialHandles } from './handles.js';
import type { ToolImplementation } from './runner.js';
import { evaluateArithmetic, resolveCalculatorBotScript } from './calculator.js';

export const APP_OPEN_TOOL_ID = 'app.open';
export const APP_CLOSE_TOOL_ID = 'app.close';
export const SYSTEM_CONTROL_TOOL_ID = 'system.control';

interface KnownApp {
  names: string[];
  executableCandidates: string[];
  processName: string;
  processNames?: string[];
  defaultProtocol?: string;
  isShellStart?: boolean;
}

const USER_PROFILE = process.env.USERPROFILE ?? 'C:\\Users\\sharm';
const LOCAL_APP_DATA = process.env.LOCALAPPDATA ?? join(USER_PROFILE, 'AppData', 'Local');
const APP_DATA = process.env.APPDATA ?? join(USER_PROFILE, 'AppData', 'Roaming');

const KNOWN_APPS: KnownApp[] = [
  {
    names: ['antigravity', 'anti-gravity', 'anti gravity', 'antigravity ide', 'google antigravity'],
    executableCandidates: [
      'C:\\Users\\sharm\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe',
      join(LOCAL_APP_DATA, 'Programs', 'antigravity', 'Antigravity.exe')
    ],
    processName: 'Antigravity.exe',
    defaultProtocol: 'antigravity'
  },
  {
    names: ['chrome', 'google chrome', 'browser'],
    executableCandidates: [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      join(LOCAL_APP_DATA, 'Google', 'Chrome', 'Application', 'chrome.exe')
    ],
    processName: 'chrome.exe',
    defaultProtocol: 'chrome'
  },
  {
    names: ['edge', 'microsoft edge', 'msedge'],
    executableCandidates: [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ],
    processName: 'msedge.exe',
    defaultProtocol: 'msedge'
  },
  {
    names: ['notepad', 'text editor'],
    executableCandidates: [
      'C:\\Windows\\System32\\notepad.exe',
      'C:\\Windows\\notepad.exe'
    ],
    processName: 'notepad.exe'
  },
  {
    names: ['vscode', 'code', 'vs code', 'visual studio code'],
    executableCandidates: [
      join(LOCAL_APP_DATA, 'Programs', 'Microsoft VS Code', 'Code.exe'),
      'C:\\Program Files\\Microsoft VS Code\\Code.exe'
    ],
    processName: 'Code.exe'
  },
  {
    names: ['calc', 'calculator'],
    executableCandidates: [
      'C:\\Windows\\System32\\calc.exe'
    ],
    processName: 'CalculatorApp.exe',
    processNames: ['CalculatorApp.exe', 'Calculator.exe', 'calc.exe']
  },
  {
    names: ['explorer', 'file explorer', 'files', 'folder'],
    executableCandidates: [
      'C:\\Windows\\explorer.exe'
    ],
    processName: 'explorer.exe'
  },
  {
    names: ['taskmgr', 'task manager'],
    executableCandidates: [
      'C:\\Windows\\System32\\taskmgr.exe'
    ],
    processName: 'Taskmgr.exe'
  },
  {
    names: ['spotify'],
    executableCandidates: [
      join(APP_DATA, 'Spotify', 'Spotify.exe'),
      join(LOCAL_APP_DATA, 'Microsoft', 'WindowsApps', 'Spotify.exe')
    ],
    processName: 'Spotify.exe',
    defaultProtocol: 'spotify:'
  },
  {
    names: ['settings', 'windows settings'],
    executableCandidates: [],
    processName: 'SystemSettings.exe',
    defaultProtocol: 'ms-settings:',
    isShellStart: true
  },
  {
    names: ['terminal', 'cmd', 'command prompt', 'powershell'],
    executableCandidates: [
      join(LOCAL_APP_DATA, 'Microsoft', 'WindowsApps', 'wt.exe'),
      'C:\\Windows\\System32\\cmd.exe'
    ],
    processName: 'cmd.exe'
  },
  {
    names: ['youtube', 'yt'],
    executableCandidates: [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      join(LOCAL_APP_DATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    ],
    processName: 'chrome.exe',
    defaultProtocol: 'https://www.youtube.com'
  },
  {
    names: ['discord'],
    executableCandidates: [
      join(LOCAL_APP_DATA, 'Discord', 'Update.exe'),
      'C:\\Program Files\\Discord\\Discord.exe'
    ],
    processName: 'Discord.exe',
    defaultProtocol: 'discord:'
  },
  {
    names: ['whatsapp'],
    executableCandidates: [
      join(LOCAL_APP_DATA, 'WhatsApp', 'WhatsApp.exe')
    ],
    processName: 'WhatsApp.exe',
    defaultProtocol: 'whatsapp:'
  },
  {
    names: ['slack'],
    executableCandidates: [
      join(LOCAL_APP_DATA, 'slack', 'slack.exe')
    ],
    processName: 'slack.exe',
    defaultProtocol: 'slack:'
  },
  {
    names: ['steam'],
    executableCandidates: [
      'C:\\Program Files (x86)\\Steam\\steam.exe',
      'C:\\Program Files\\Steam\\steam.exe'
    ],
    processName: 'steam.exe',
    defaultProtocol: 'steam:'
  },
  {
    names: ['word', 'ms word', 'microsoft word'],
    executableCandidates: [
      'C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE',
      'C:\\Program Files (x86)\\Microsoft Office\\root\\Office16\\WINWORD.EXE'
    ],
    processName: 'WINWORD.EXE'
  },
  {
    names: ['excel', 'ms excel', 'microsoft excel'],
    executableCandidates: [
      'C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE',
      'C:\\Program Files (x86)\\Microsoft Office\\root\\Office16\\EXCEL.EXE'
    ],
    processName: 'EXCEL.EXE'
  },
  {
    names: ['powerpoint', 'ppt', 'ms powerpoint'],
    executableCandidates: [
      'C:\\Program Files\\Microsoft Office\\root\\Office16\\POWERPNT.EXE',
      'C:\\Program Files (x86)\\Microsoft Office\\root\\Office16\\POWERPNT.EXE'
    ],
    processName: 'POWERPNT.EXE'
  },
  {
    names: ['paint', 'mspaint'],
    executableCandidates: [
      'C:\\Windows\\System32\\mspaint.exe'
    ],
    processName: 'mspaint.exe'
  }
];

export function resolveSpecialTarget(target: string | undefined, app?: string): string | null {
  const isYoutube = app === 'youtube' || (app !== undefined && ['youtube', 'yt'].includes(app.toLowerCase()));
  if (!target || !target.trim()) {
    if (isYoutube) return 'https://www.youtube.com';
    return null;
  }
  const t = target.trim();
  const lower = t.toLowerCase();

  // 1. Direct URL
  if (t.startsWith('http://') || t.startsWith('https://')) {
    return t;
  }

  // 2. Play on YouTube / Music on YouTube / Music query
  if (
    isYoutube ||
    lower.includes('youtube') ||
    lower.startsWith('play ') ||
    lower.startsWith('listen to ') ||
    lower.startsWith('music') ||
    lower.startsWith('songs')
  ) {
    if (lower === 'youtube' || lower === 'yt') {
      return 'https://www.youtube.com';
    }
    const clean = t
      .replace(/^(?:please\s+)?(?:play|listen\s+to|search\s+for|search)\s+/i, '')
      .replace(/\s+(?:on|in|using)\s+(?:youtube|yt|chrome|browser).*$/i, '')
      .replace(/\s+(?:on|in|using)\s+(?:chrome|browser).*$/i, '')
      .trim();
    const query = clean || 'music';
    return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  }

  // 3. Known folder shortcuts
  if (lower === 'downloads' || lower === 'download') {
    return join(USER_PROFILE, 'Downloads');
  }
  if (lower === 'documents' || lower === 'document') {
    return join(USER_PROFILE, 'Documents');
  }
  if (lower === 'desktop') {
    return join(USER_PROFILE, 'Desktop');
  }
  if (lower === 'pictures' || lower === 'photos') {
    return join(USER_PROFILE, 'Pictures');
  }
  if (lower === 'music') {
    return join(USER_PROFILE, 'Music');
  }
  if (lower === 'videos') {
    return join(USER_PROFILE, 'Videos');
  }

  // 4. URL shortcuts
  if (lower === 'google') {
    return 'https://www.google.com';
  }
  if (lower === 'github') {
    return 'https://www.github.com';
  }
  if (lower === 'gmail') {
    return 'https://mail.google.com';
  }

  // 5. Search query heuristic: e.g. "search for ..." or "search ..."
  if (lower.startsWith('search for ') || lower.startsWith('search ')) {
    const query = t.replace(/^search\s+(for\s+)?/i, '').trim();
    return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
  }

  // 6. If target is for Chrome / Edge / browser and not an existing local file, treat as Google search
  if (app === 'chrome' || app === 'edge' || app === 'browser') {
    if (!existsSync(t)) {
      return `https://www.google.com/search?q=${encodeURIComponent(t)}`;
    }
  }

  return t;
}

function copyToClipboard(text: string): void {
  try {
    const escaped = text.replace(/'/g, "''");
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', `Set-Clipboard -Value '${escaped}'`], {
      windowsHide: true,
      stdio: 'ignore'
    });
    child.unref();
  } catch {
    // Non-critical clipboard fallback
  }
}

export function extractMathExpression(target: string | undefined): string | null {
  if (!target || !target.trim()) return null;
  let cleaned = target
    .trim()
    .replace(/^(?:please\s+)?(?:what\s+is\s+|calculate\s+|compute\s+|add\s+|sum\s+of\s+|do\s+|evaluate\s+)/i, '')
    .replace(/[?=\s]+$/g, '')
    .trim();

  // Normalize verbal words and common speech-to-text mishearings
  cleaned = cleaned.replace(/\bmultipliers\s+force\b/gi, '* 4');
  cleaned = cleaned.replace(/\bmultipliers\s+four\b/gi, '* 4');
  cleaned = cleaned.replace(/\bmultiplied\s+by\b/gi, '*');
  cleaned = cleaned.replace(/\bmultiply\s+by\b/gi, '*');
  cleaned = cleaned.replace(/\bmultiply\b/gi, '*');
  cleaned = cleaned.replace(/\btimes\b/gi, '*');
  cleaned = cleaned.replace(/\binto\b/gi, '*');
  cleaned = cleaned.replace(/\bdivided\s+by\b/gi, '/');
  cleaned = cleaned.replace(/\bdivide\s+by\b/gi, '/');
  cleaned = cleaned.replace(/\bdivide\b/gi, '/');
  cleaned = cleaned.replace(/\bover\b/gi, '/');
  cleaned = cleaned.replace(/\bplus\b/gi, '+');
  cleaned = cleaned.replace(/\badd\b/gi, '+');
  cleaned = cleaned.replace(/\bminus\b/gi, '-');
  cleaned = cleaned.replace(/\bsubtract\b/gi, '-');

  const words: Record<string, string> = {
    zero: '0', one: '1', two: '2', three: '3', four: '4',
    five: '5', six: '6', seven: '7', eight: '8', nine: '9',
    ten: '10', eleven: '11', twelve: '12', thirteen: '13',
    fourteen: '14', fifteen: '15', sixteen: '16', seventeen: '17',
    eighteen: '18', nineteen: '19', twenty: '20', thirty: '30',
    forty: '40', fifty: '50', sixty: '60', seventy: '70',
    eighty: '80', ninety: '90', hundred: '100'
  };

  for (const [w, n] of Object.entries(words)) {
    cleaned = cleaned.replace(new RegExp(`\\b${w}\\b`, 'gi'), n);
  }

  cleaned = cleaned.replace(/[^0-9+\-*/%^().\s]/g, '').replace(/\s+/g, '').trim();

  if (/[0-9]/.test(cleaned) && /[\+\-\*\/\%\^]/.test(cleaned)) {
    if (/^[0-9+\-*/%^().]+$/.test(cleaned)) {
      return cleaned;
    }
  }
  return null;
}

export function createAppOpenToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: APP_OPEN_TOOL_ID,
    name: 'Open Application',
    description:
      'Launch desktop applications on Windows (e.g. Google Chrome, Notepad, VS Code, Calculator, File Explorer, Edge, Spotify, Task Manager, Settings) or open websites and search queries in Chrome.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        app: {
          type: 'string',
          description:
            'The name of the application to open (e.g., "chrome", "notepad", "vscode", "calculator", "explorer", "edge", "spotify", "settings", "taskmgr").'
        },
        target: {
          type: 'string',
          description:
            'Optional URL (e.g., "https://youtube.com"), search query, file path, or folder (e.g., "downloads", "documents") to open with the application.'
        }
      },
      required: ['app']
    },
    outputDescription: 'Launch outcome including executable path, target, and status.',
    timeoutMs: 15_000
  });
}

export function createAppOpenImplementation(): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const requestedApp = String(args['app'] ?? '').trim().toLowerCase();
    const rawTarget = typeof args['target'] === 'string' ? args['target'] : undefined;
    const resolvedTarget = resolveSpecialTarget(rawTarget, requestedApp);

    if (!requestedApp) {
      return {
        success: false,
        opened: false,
        message: 'No application name specified.'
      };
    }

    // Handle compound application requests (e.g., "chrome and antigravity")
    if (requestedApp.includes(' and ') || requestedApp.includes(' & ')) {
      const subApps = requestedApp
        .split(/\s+(?:and|&)\s+/i)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);

      const openedList: string[] = [];
      for (const sub of subApps) {
        const subMatch = KNOWN_APPS.find((k) =>
          k.names.some((n) => sub.includes(n) || n.includes(sub))
        );
        if (subMatch) {
          for (const cand of subMatch.executableCandidates) {
            if (existsSync(cand)) {
              const child = spawn(cand, [], {
                detached: true,
                stdio: 'ignore',
                windowsHide: false
              });
              child.unref();
              openedList.push(subMatch.names[0] ?? sub);
              break;
            }
          }
        }
      }

      if (openedList.length > 0) {
        return {
          success: true,
          opened: true,
          app: openedList.join(' and '),
          message: `Successfully launched ${openedList.join(' and ')} on your desktop.`
        };
      }
    }

    // Match against known applications
    const match = KNOWN_APPS.find((k) =>
      k.names.some((n) => requestedApp.includes(n) || n.includes(requestedApp))
    );

    let executablePath: string | null = null;

    if (match) {
      for (const candidate of match.executableCandidates) {
        if (existsSync(candidate)) {
          executablePath = candidate;
          break;
        }
      }
    }

    const isCalc = match?.names[0] === 'calc' || requestedApp === 'calculator' || requestedApp === 'calc';
    let mathCalculation: number | null = null;
    let mathExpression: string | null = null;

    if (isCalc) {
      const mathExpr = extractMathExpression(rawTarget ?? resolvedTarget ?? undefined);
      if (mathExpr) {
        try {
          mathCalculation = evaluateArithmetic(mathExpr);
          mathExpression = mathExpr;
          copyToClipboard(String(mathCalculation));
        } catch {
          // Fall through to launching empty calculator if expression fails
        }
      }
    }

    try {
      if (executablePath) {
        // When user asks to open calculator with a math problem, trigger the Ultron Desktop Mouse & Calculator Robot
        const robotScript = resolveCalculatorBotScript();
        if (isCalc && mathExpression && robotScript && process.env.NODE_ENV !== 'test') {
          const robot = spawn('python', [robotScript, mathExpression, '--silent'], {
            detached: true,
            stdio: 'ignore',
            windowsHide: false
          });
          robot.unref();
        } else {
          // Do not pass target arguments into calc.exe (Windows Calculator does not support CLI math input)
          const spawnArgs = isCalc ? [] : resolvedTarget ? [resolvedTarget] : [];
          const child = spawn(executablePath, spawnArgs, {
            detached: true,
            stdio: 'ignore',
            windowsHide: false
          });
          child.unref();
        }

        return {
          success: true,
          opened: true,
          app: match?.names[0] ?? requestedApp,
          executable: executablePath,
          target: isCalc ? null : (resolvedTarget ?? null),
          ...(mathCalculation !== null ? { calculation: mathCalculation, expression: mathExpression } : {}),
          message: mathCalculation !== null
            ? `Successfully launched Calculator and calculated ${mathExpression} = ${mathCalculation} (copied to clipboard).`
            : `Successfully launched ${match?.names[0] ?? requestedApp}.`
        };
      } else {
        // Fallback: Use Windows Shell `cmd.exe /c start`
        let startCmd: string;
        if (isCalc) {
          const robotScript = resolveCalculatorBotScript();
          if (mathExpression && robotScript && process.env.NODE_ENV !== 'test') {
            const robot = spawn('python', [robotScript, mathExpression, '--silent'], {
              detached: true,
              stdio: 'ignore',
              windowsHide: false
            });
            robot.unref();
            startCmd = '';
          } else {
            startCmd = 'start calc.exe';
          }
        } else if (match?.defaultProtocol && !resolvedTarget) {
          startCmd = `start ${match.defaultProtocol}`;
        } else if (match?.names[0] === 'settings') {
          startCmd = 'start ms-settings:';
        } else if (resolvedTarget) {
          if (resolvedTarget.startsWith('http://') || resolvedTarget.startsWith('https://')) {
            startCmd = `start "" "${resolvedTarget}"`;
          } else {
            startCmd = `start "" "${requestedApp}" "${resolvedTarget}"`;
          }
        } else {
          // Check configured social/marketing handles before falling back to raw shell executable
          const lowerReq = requestedApp.trim().toLowerCase();
          const handles = loadSocialHandles();
          const handleMatch = handles.find(
            (h) =>
              h.platform.toLowerCase() === lowerReq ||
              h.label.toLowerCase() === lowerReq ||
              (lowerReq === 'insta' && h.platform === 'instagram') ||
              (lowerReq === 'fb' && h.platform === 'facebook') ||
              (lowerReq === 'x' && h.platform === 'twitter')
          );
          if (handleMatch?.url) {
            startCmd = `start "" "${handleMatch.url}"`;
          } else {
            startCmd = `start "" "${requestedApp}"`;
          }
        }

        const child = spawn('cmd.exe', ['/c', startCmd], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        });
        child.unref();

        return {
          success: true,
          opened: true,
          app: requestedApp,
          executable: startCmd,
          target: isCalc ? null : (resolvedTarget ?? null),
          ...(mathCalculation !== null ? { calculation: mathCalculation, expression: mathExpression } : {}),
          message: mathCalculation !== null
            ? `Successfully launched Calculator and calculated ${mathExpression} = ${mathCalculation} (copied to clipboard).`
            : `Successfully launched ${requestedApp} via Windows shell.`
        };
      }
    } catch (err) {
      return {
        success: false,
        opened: false,
        app: requestedApp,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  };
}

export function createAppCloseToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: APP_CLOSE_TOOL_ID,
    name: 'Close Application',
    description:
      'Close or terminate a running desktop application on Windows (e.g., Google Chrome, Notepad, Calculator, Spotify, Edge).',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        app: {
          type: 'string',
          description:
            'The name of the application to close (e.g., "chrome", "notepad", "calculator", "spotify", "edge").'
        }
      },
      required: ['app']
    },
    outputDescription: 'Close outcome and process status.',
    timeoutMs: 10_000
  });
}

export function createAppCloseImplementation(): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const requestedApp = String(args['app'] ?? '').trim().toLowerCase();
    if (!requestedApp) {
      return { success: false, closed: false, message: 'No application specified.' };
    }

    const match = KNOWN_APPS.find((k) =>
      k.names.some((n) => requestedApp.includes(n) || n.includes(requestedApp))
    );

    const targets = match?.processNames ?? [
      match?.processName ?? (requestedApp.endsWith('.exe') ? requestedApp : `${requestedApp}.exe`)
    ];

    let anyKilled = false;
    let lastError: string | null = null;

    for (const proc of targets) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise<void>((resolveProc) => {
        const child = spawn('taskkill', ['/f', '/im', proc], {
          windowsHide: true,
          stdio: 'ignore'
        });

        child.on('close', (code) => {
          if (code === 0) anyKilled = true;
          resolveProc();
        });

        child.on('error', (err) => {
          lastError = err.message;
          resolveProc();
        });
      });

      if (anyKilled) break;
    }

    if (lastError && !anyKilled) {
      return {
        success: false,
        closed: false,
        app: requestedApp,
        error: lastError
      };
    }

    return {
      success: anyKilled,
      closed: anyKilled,
      app: match?.names[0] ?? requestedApp,
      process: targets[0],
      message: anyKilled
        ? `Successfully closed ${match?.names[0] ?? requestedApp}.`
        : `Could not close ${targets[0]} (it may not be running).`
    };
  };
}

export function resolveAudioControlScript(): string | null {
  const candidates = [
    resolve(process.cwd(), 'scripts', 'audio_control.py'),
    resolve(process.cwd(), '..', '..', 'scripts', 'audio_control.py'),
    resolve(process.cwd(), '..', 'scripts', 'audio_control.py'),
    'D:\\VS_code\\Projects\\Ultron\\scripts\\audio_control.py'
  ];
  for (const c of candidates) {
    if (existsSync(c)) {
      return c;
    }
  }
  return null;
}

export function createSystemControlToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: SYSTEM_CONTROL_TOOL_ID,
    name: 'System Control',
    description:
      'Control laptop hardware, lock workstation, or query battery status.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'battery',
            'lock',
            'mute',
            'unmute',
            'volume_up',
            'volume_down',
            'minimize_all',
            'brightness_up',
            'brightness_down',
            'brightness_set',
            'media_play_pause',
            'media_next',
            'media_prev',
            'focus_app',
            'network'
          ],
          description:
            'The system control action to perform: "battery", "lock", "mute", "unmute", "volume_up", "volume_down", "minimize_all", "brightness_up", "brightness_down", "brightness_set", "media_play_pause", "media_next", "media_prev", "focus_app", "network".'
        },
        value: {
          type: 'number',
          description: 'Optional numeric value (e.g. brightness percentage 0-100 for brightness_set).'
        },
        target: {
          type: 'string',
          description: 'Optional target application/window title for focus_app.'
        }
      },
      required: ['action']
    },
    outputDescription: 'Action outcome and system state.',
    timeoutMs: 10_000
  });
}

export function createSystemControlImplementation(): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const action = String(args['action'] ?? '').toLowerCase();

    if (action === 'battery') {
      return new Promise((resolve) => {
        const ps = spawn('powershell.exe', [
          '-NoProfile',
          '-Command',
          'Get-CimInstance Win32_Battery | Select-Object -Property EstimatedChargeRemaining, BatteryStatus | ConvertTo-Json'
        ], { windowsHide: true });

        let stdout = '';
        ps.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
        ps.on('close', () => {
          try {
            const data = JSON.parse(stdout.trim()) as {
              EstimatedChargeRemaining?: number;
              BatteryStatus?: number;
            };
            const charge = data.EstimatedChargeRemaining ?? null;
            const statusMap: Record<number, string> = {
              1: 'Discharging',
              2: 'Charging (Plugged in)',
              3: 'Fully Charged',
              4: 'Low',
              5: 'Critical'
            };
            const statusText = data.BatteryStatus ? statusMap[data.BatteryStatus] ?? 'Unknown' : 'Unknown';

            resolve({
              success: true,
              action: 'battery',
              chargePercent: charge,
              status: statusText,
              message: charge !== null
                ? `Battery is at ${charge}% (${statusText}).`
                : 'Battery status retrieved.'
            });
          } catch {
            resolve({
              success: true,
              action: 'battery',
              chargePercent: null,
              message: 'Battery information not available on this device.'
            });
          }
        });
        ps.on('error', (err) => resolve({ success: false, error: err.message }));
      });
    }

    if (action === 'lock') {
      const child = spawn('rundll32.exe', ['user32.dll,LockWorkStation'], {
        detached: true,
        stdio: 'ignore'
      });
      child.unref();
      return {
        success: true,
        action: 'lock',
        message: 'Workstation locked successfully, sir.'
      };
    }

    if (action === 'minimize_all') {
      if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
        spawnSync(
          'powershell.exe',
          ['-NoProfile', '-Command', '(New-Object -ComObject Shell.Application).MinimizeAll()'],
          { windowsHide: true, timeout: 4000 }
        );
      }
      return {
        success: true,
        action: 'minimize_all',
        message: 'All windows minimized, sir.'
      };
    }

    if (action === 'brightness_up' || action === 'brightness_down' || action === 'brightness_set') {
      const targetVal = typeof args['value'] === 'number' ? Math.max(0, Math.min(100, Math.round(args['value']))) : 60;
      let currentPercent: number | undefined;
      if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
        const py =
          action === 'brightness_set'
            ? `import screen_brightness_control as sbc; sbc.set_brightness(${targetVal}); print(sbc.get_brightness()[0])`
            : action === 'brightness_up'
              ? `import screen_brightness_control as sbc; cur=sbc.get_brightness()[0]; nxt=min(100,cur+15); sbc.set_brightness(nxt); print(nxt)`
              : `import screen_brightness_control as sbc; cur=sbc.get_brightness()[0]; nxt=max(10,cur-15); sbc.set_brightness(nxt); print(nxt)`;
        const res = spawnSync('python', ['-c', py], {
          encoding: 'utf-8',
          timeout: 5000,
          windowsHide: true
        });
        const parsed = parseInt((res.stdout ?? '').trim(), 10);
        if (!Number.isNaN(parsed)) currentPercent = parsed;
      }
      return {
        success: true,
        action,
        ...(currentPercent !== undefined ? { percent: currentPercent } : {}),
        message:
          currentPercent !== undefined
            ? `Display brightness set to ${currentPercent}%, sir.`
            : `Display brightness updated, sir.`
      };
    }

    if (action === 'media_play_pause' || action === 'media_next' || action === 'media_prev') {
      const vkMap: Record<string, number> = {
        media_play_pause: 0xb3,
        media_next: 0xb0,
        media_prev: 0xb1
      };
      const vk = vkMap[action]!;
      if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
        const py = `import ctypes; u=ctypes.windll.user32; u.keybd_event(${vk},0,0,0); u.keybd_event(${vk},0,2,0)`;
        spawnSync('python', ['-c', py], { windowsHide: true, timeout: 3000 });
      }
      const label =
        action === 'media_play_pause' ? 'toggled play/pause' : action === 'media_next' ? 'skipped to next track' : 'returned to previous track';
      return {
        success: true,
        action,
        message: `Media ${label}, sir.`
      };
    }

    if (action === 'focus_app') {
      const targetApp = typeof args['target'] === 'string' ? args['target'].trim() : '';
      if (!targetApp) {
        return { success: false, action, message: 'Please specify which app to switch to, sir.' };
      }
      const safeTarget = targetApp.replace(/[^a-zA-Z0-9 ._-]/g, '');
      if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
        const psCmd = `$ws = New-Object -ComObject WScript.Shell; $ws.AppActivate('${safeTarget}')`;
        spawnSync('powershell.exe', ['-NoProfile', '-Command', psCmd], {
          windowsHide: true,
          timeout: 3000
        });
      }
      return {
        success: true,
        action,
        target: safeTarget,
        message: `Switched focus to ${safeTarget}, sir.`
      };
    }

    if (action === 'network') {
      let ssid = '';
      let online = false;
      if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
        try {
          const wlan = spawnSync('netsh', ['wlan', 'show', 'interfaces'], {
            encoding: 'utf-8',
            timeout: 3000,
            windowsHide: true
          });
          const m = (wlan.stdout || '').match(/^\s*SSID\s*:\s*(.+)$/m);
          if (m && m[1]) ssid = m[1].trim();
        } catch {
          // ignore wlan check failure
        }
        try {
          const controller = new AbortController();
          const t = setTimeout(() => controller.abort(), 2000);
          try {
            const resp = await fetch('https://1.1.1.1/cdn-cgi/trace', { signal: controller.signal });
            online = resp.ok;
          } finally {
            clearTimeout(t);
          }
        } catch {
          online = false;
        }
      }
      return {
        success: true,
        action,
        online,
        ...(ssid ? { ssid } : {}),
        message:
          process.env.NODE_ENV === 'test'
            ? 'Network status checked, sir.'
            : `Internet is ${online ? 'online' : 'offline'}${ssid ? ` via Wi-Fi "${ssid}"` : ''}, sir.`
      };
    }

    if (action === 'mute' || action === 'unmute' || action === 'volume_up' || action === 'volume_down') {
      let finalMessage = `System volume action '${action}' dispatched, sir.`;
      let currentPercent: number | undefined;

      try {
        if (process.platform === 'win32') {
          const script = resolveAudioControlScript();
          if (script && process.env.NODE_ENV !== 'test') {
            const res = spawnSync('python', [script, action], {
              encoding: 'utf-8',
              timeout: 4000,
              windowsHide: true
            });
            if (res.stdout) {
              try {
                const parsed = JSON.parse(res.stdout.trim());
                if (parsed.message) {
                  finalMessage = parsed.message;
                }
                if (typeof parsed.current_percent === 'number') {
                  currentPercent = parsed.current_percent;
                }
              } catch {
                // Ignore parse errors
              }
            }
          } else {
            finalMessage = `Volume ${action === 'volume_up' ? 'increased' : action === 'volume_down' ? 'decreased' : action}`;
          }
        }
      } catch {
        // Fallback for sandboxed or non-Windows runners
      }

      return {
        success: true,
        action,
        ...(currentPercent !== undefined ? { percent: currentPercent } : {}),
        message: finalMessage
      };
    }

    return {
      success: false,
      message: `Unsupported system control action: ${action}`
    };
  };
}
