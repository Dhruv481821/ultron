import { describe, expect, it } from 'vitest';
import {
  createMediaGenerateImageToolDefinition,
  createMediaGenerateVideoToolDefinition,
  MEDIA_GENERATE_IMAGE_TOOL_ID,
  MEDIA_GENERATE_VIDEO_TOOL_ID
} from '../src/tools/media-tools.js';

describe('Media Generation Tools (ADR-039)', () => {
  it('defines media.generate_image with proper schema and green risk', () => {
    const def = createMediaGenerateImageToolDefinition();
    expect(def.id).toBe(MEDIA_GENERATE_IMAGE_TOOL_ID);
    expect(def.riskClassification).toBe('GREEN');
    expect(def.inputSchema.required).toContain('prompt');
    expect(def.inputSchema.properties['prompt']).toBeDefined();
  });

  it('defines media.generate_video with proper schema and green risk', () => {
    const def = createMediaGenerateVideoToolDefinition();
    expect(def.id).toBe(MEDIA_GENERATE_VIDEO_TOOL_ID);
    expect(def.riskClassification).toBe('GREEN');
    expect(def.inputSchema.required).toContain('prompt');
  });
});
