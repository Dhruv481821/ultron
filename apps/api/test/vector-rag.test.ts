import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cosineSimilarity,
  indexVectorDocument,
  searchVectorRag
} from '../src/memory/vector-rag.js';

describe('Vector Embeddings RAG', () => {
  it('computes cosine similarity accurately', () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1, 5);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 5);
    expect(cosineSimilarity([], [1, 2])).toBe(0);
  });

  it('indexes and searches documents with lexical fallback when Ollama is offline', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ultron-vrag-'));
    try {
      const storePath = join(dir, 'vector-rag.json');
      await indexVectorDocument(
        {
          id: 'doc-1',
          source: 'marketing-plan',
          text: 'Meta Ads Q4 budget is $500 per day targeting Instagram Reels.'
        },
        { customPath: storePath, ollamaBaseUrl: 'http://127.0.0.1:59999' }
      );
      await indexVectorDocument(
        {
          id: 'doc-2',
          source: 'seo-notes',
          text: 'Semrush keyword audit for organic blog traffic growth.'
        },
        { customPath: storePath, ollamaBaseUrl: 'http://127.0.0.1:59999' }
      );

      const hits = await searchVectorRag('Instagram Reels budget', {
        customPath: storePath,
        ollamaBaseUrl: 'http://127.0.0.1:59999'
      });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]?.id).toBe('doc-1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
