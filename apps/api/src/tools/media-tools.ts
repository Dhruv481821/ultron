import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ToolDefinition } from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

export const MEDIA_GENERATE_IMAGE_TOOL_ID = 'media.generate_image';
export const MEDIA_GENERATE_VIDEO_TOOL_ID = 'media.generate_video';

export interface GenerateImageArgs {
  prompt: string;
  filename?: string;
  width?: number;
  height?: number;
  openOnDesktop?: boolean;
}

export function createMediaGenerateImageToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: MEDIA_GENERATE_IMAGE_TOOL_ID,
    name: 'Generate Image',
    description:
      'Generates a high-quality photorealistic AI image using FLUX.1 based on a creative text prompt, saves it to the workspace, and opens it on the desktop.',
    riskClassification: 'GREEN',
    timeoutMs: 45_000,
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Vivid description of the image to generate, including subjects, style, lighting, and mood.'
        },
        filename: {
          type: 'string',
          description: 'Optional output filename (e.g. "porsche_cyberpunk.png"). Defaults to prompt-derived name.'
        },
        width: {
          type: 'number',
          description: 'Image width in pixels (512 to 1440, default 1024).'
        },
        height: {
          type: 'number',
          description: 'Image height in pixels (512 to 1440, default 1024).'
        },
        openOnDesktop: {
          type: 'boolean',
          description: 'Whether to open the generated image immediately on the user desktop screen (default true).'
        }
      },
      required: ['prompt']
    },
    outputDescription:
      'Information about the generated image: { status: "success", filePath, absolutePath, fileSize, width, height, prompt, message }'
  });
}

function slugifyPrompt(prompt: string): string {
  const clean = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  return clean || 'image';
}

function resolveWorkspaceBase(workspaceDir?: string): string {
  if (workspaceDir && existsSync(workspaceDir)) return resolve(workspaceDir);
  const cwd = process.cwd();
  if (existsSync(resolve(cwd, '..', 'workspace'))) return resolve(cwd, '..', 'workspace');
  if (existsSync(resolve(cwd, 'workspace'))) return resolve(cwd, 'workspace');
  if (existsSync(resolve(cwd, '..', '..', 'workspace'))) return resolve(cwd, '..', '..', 'workspace');
  return workspaceDir ? resolve(workspaceDir) : resolve(cwd, 'workspace');
}

export function createMediaGenerateImageImplementation(workspaceDir?: string): ToolImplementation {
  const baseDir = resolveWorkspaceBase(workspaceDir);

  return async (args) => {
    const rawPrompt = args['prompt'];
    if (typeof rawPrompt !== 'string' || rawPrompt.trim().length === 0) {
      throw new Error("media.generate_image requires a 'prompt' string argument.");
    }
    const prompt = rawPrompt.trim();

    const width = typeof args['width'] === 'number' && args['width'] >= 256 && args['width'] <= 1920
      ? Math.floor(args['width'])
      : 768;
    const height = typeof args['height'] === 'number' && args['height'] >= 256 && args['height'] <= 1920
      ? Math.floor(args['height'])
      : 768;
    const openOnDesktop = args['openOnDesktop'] !== false;

    let filename = typeof args['filename'] === 'string' && args['filename'].trim().length > 0
      ? args['filename'].trim().replace(/[^a-zA-Z0-9._-]/g, '_')
      : `${slugifyPrompt(prompt)}_${Date.now()}.jpg`;

    if (!filename.toLowerCase().endsWith('.png') && !filename.toLowerCase().endsWith('.jpg')) {
      filename += '.jpg';
    }

    const outputDir = resolve(baseDir, 'generated');
    if (!existsSync(outputDir)) {
      await mkdir(outputDir, { recursive: true });
    }

    const absPath = resolve(outputDir, filename);
    const relPath = `workspace/generated/${filename}`;

    const seed = Math.floor(Math.random() * 1_000_000_000);
    const primaryUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${width}&height=${height}&nologo=true&seed=${seed}`;
    const fallbackUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${width}&height=${height}&nologo=true`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);

    try {
      let response = await fetch(primaryUrl, {
        headers: {
          'User-Agent': 'Ultron-AI-Agent/1.0 (Windows NT 10.0; Win64; x64)'
        },
        signal: controller.signal
      });

      if (!response.ok) {
        response = await fetch(fallbackUrl, {
          headers: {
            'User-Agent': 'Ultron-AI-Agent/1.0 (Windows NT 10.0; Win64; x64)'
          },
          signal: controller.signal
        });
      }

      if (!response.ok) {
        throw new Error(`Image generation API returned HTTP ${response.status}: ${response.statusText}`);
      }

      const arrayBuf = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);

      if (buffer.length < 1000) {
        throw new Error('Image generation returned invalid or empty image payload.');
      }

      await writeFile(absPath, buffer);

      // Open immediately on desktop if requested
      if (openOnDesktop) {
        try {
          if (process.platform === 'win32') {
            const launcher = spawn('cmd.exe', ['/c', 'start', '', absPath], {
              detached: true,
              stdio: 'ignore',
              windowsHide: false
            });
            launcher.unref();
          } else if (process.platform === 'darwin') {
            spawn('open', [absPath], { detached: true, stdio: 'ignore' }).unref();
          } else {
            spawn('xdg-open', [absPath], { detached: true, stdio: 'ignore' }).unref();
          }
        } catch {
          // Non-blocking presentation error
        }
      }

      return {
        status: 'success',
        prompt,
        filePath: relPath,
        absolutePath: absPath,
        fileSize: buffer.length,
        width,
        height,
        openedOnDesktop: openOnDesktop,
        message: `High-resolution image generated successfully for "${prompt}" and saved to ${relPath}.`
      };
    } finally {
      clearTimeout(timeout);
    }
  };
}

export function createMediaGenerateVideoToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: MEDIA_GENERATE_VIDEO_TOOL_ID,
    name: 'Generate Video',
    description:
      'Synthesizes an animated storyboard or video presentation from a creative text description, saves it to workspace, and displays it on the desktop.',
    riskClassification: 'GREEN',
    timeoutMs: 60_000,
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Detailed description of the motion scene, subjects, camera movement, and aesthetic.'
        },
        filename: {
          type: 'string',
          description: 'Optional output filename (e.g. "spaceship_launch.html" or ".mp4").'
        }
      },
      required: ['prompt']
    },
    outputDescription:
      'Information about the generated visual animation: { status: "success", filePath, absolutePath, prompt, message }'
  });
}

export function createMediaGenerateVideoImplementation(workspaceDir?: string): ToolImplementation {
  const baseDir = resolveWorkspaceBase(workspaceDir);

  return async (args) => {
    const rawPrompt = args['prompt'];
    if (typeof rawPrompt !== 'string' || rawPrompt.trim().length === 0) {
      throw new Error("media.generate_video requires a 'prompt' string argument.");
    }
    const prompt = rawPrompt.trim();

    const outputDir = resolve(baseDir, 'generated');
    if (!existsSync(outputDir)) {
      await mkdir(outputDir, { recursive: true });
    }

    const filename = `${slugifyPrompt(prompt)}_${Date.now()}.html`;
    const absPath = resolve(outputDir, filename);
    const relPath = `workspace/generated/${filename}`;

    // Generate high-resolution keyframe
    const seed = Math.floor(Math.random() * 1_000_000_000);
    const imgUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1280&height=720&model=flux&nologo=true&seed=${seed}`;

    // Create an interactive cinematic canvas animation / viewer
    const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Ultron Cinematic Generator: ${prompt.replace(/</g, '&lt;')}</title>
  <style>
    body, html { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #050508; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; color: #fff; }
    #viewport { position: relative; width: 90vw; max-width: 1280px; height: 50.625vw; max-height: 720px; border-radius: 12px; overflow: hidden; box-shadow: 0 20px 60px rgba(0, 240, 255, 0.2), 0 0 0 1px rgba(255, 255, 255, 0.1); }
    #bg { width: 100%; height: 100%; object-fit: cover; animation: cinematicMotion 16s ease-in-out infinite alternate; filter: contrast(1.08) brightness(1.02); }
    @keyframes cinematicMotion {
      0% { transform: scale(1.0) translate(0, 0); }
      50% { transform: scale(1.12) translate(-1.5%, -1%); }
      100% { transform: scale(1.05) translate(1.5%, 0.5%); }
    }
    #hud { position: absolute; bottom: 0; left: 0; right: 0; padding: 24px 32px; background: linear-gradient(transparent, rgba(0,0,0,0.85)); display: flex; justify-content: space-between; align-items: flex-end; }
    h1 { margin: 0 0 8px 0; font-size: 22px; font-weight: 600; letter-spacing: 0.5px; color: #00f0ff; text-shadow: 0 0 12px rgba(0, 240, 255, 0.6); }
    p { margin: 0; font-size: 14px; color: #cbd5e1; max-width: 75%; line-height: 1.4; }
    .badge { background: rgba(0, 240, 255, 0.15); border: 1px solid #00f0ff; color: #00f0ff; padding: 4px 10px; border-radius: 4px; font-size: 12px; font-weight: bold; text-transform: uppercase; letter-spacing: 1px; }
  </style>
</head>
<body>
  <div id="viewport">
    <img id="bg" src="${imgUrl}" alt="${prompt.replace(/"/g, '&quot;')}" />
    <div id="hud">
      <div>
        <h1>ULTRON CINEMATIC STUDIO</h1>
        <p>${prompt.replace(/</g, '&lt;')}</p>
      </div>
      <div class="badge">FLUX.1 Cinematic Motion</div>
    </div>
  </div>
</body>
</html>`;

    await writeFile(absPath, htmlContent, 'utf-8');

    if (process.platform === 'win32') {
      try {
        spawn('cmd.exe', ['/c', 'start', '', absPath], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false
        }).unref();
      } catch {
        // non-blocking
      }
    }

    return {
      status: 'success',
      prompt,
      filePath: relPath,
      absolutePath: absPath,
      message: `Cinematic animation generated and launched on screen for "${prompt}".`
    };
  };
}
