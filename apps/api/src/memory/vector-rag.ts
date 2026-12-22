import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface VectorRagChunk {
  id: string;
  source: string;
  text: string;
  embedding: number[];
  updatedAt: string;
}

export interface VectorRagHit {
  id: string;
  source: string;
  text: string;
  score: number;
}

function resolveVectorStorePath(customPath?: string): string {
  if (customPath) return customPath;
  const cwd = process.cwd();
  if (existsSync(resolve(cwd, 'data'))) return resolve(cwd, 'data', 'vector-rag.json');
  if (existsSync(resolve(cwd, '..', '..', 'data'))) {
    return resolve(cwd, '..', '..', 'data', 'vector-rag.json');
  }
  return resolve(cwd, 'data', 'vector-rag.json');
}

export function cosineSimilarity(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

function lexicalScore(query: string, text: string): number {
  const qTokens = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
  if (qTokens.length === 0) return 0;
  const lower = text.toLowerCase();
  let hits = 0;
  for (const tok of qTokens) {
    if (lower.includes(tok)) hits += 1;
  }
  return hits / qTokens.length;
}

export async function embedWithOllama(
  text: string,
  baseUrl = 'http://127.0.0.1:11434',
  model = 'nomic-embed-text'
): Promise<number[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt: text }),
      signal: controller.signal
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { embedding?: unknown };
    return Array.isArray(data.embedding)
      ? data.embedding.filter((n): n is number => typeof n === 'number')
      : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function loadVectorStore(customPath?: string): VectorRagChunk[] {
  const filePath = resolveVectorStorePath(customPath);
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as VectorRagChunk[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveVectorStore(chunks: VectorRagChunk[], customPath?: string): void {
  const filePath = resolveVectorStorePath(customPath);
  if (!existsSync(dirname(filePath))) {
    mkdirSync(dirname(filePath), { recursive: true });
  }
  writeFileSync(filePath, JSON.stringify(chunks, null, 2), 'utf-8');
}

export async function indexVectorDocument(
  input: { id: string; source: string; text: string },
  options?: { customPath?: string; ollamaBaseUrl?: string; model?: string }
): Promise<VectorRagChunk> {
  const cleanText = input.text.trim();
  const embedding = await embedWithOllama(
    cleanText,
    options?.ollamaBaseUrl,
    options?.model
  );
  const chunk: VectorRagChunk = {
    id: input.id,
    source: input.source,
    text: cleanText,
    embedding,
    updatedAt: new Date().toISOString()
  };
  const list = loadVectorStore(options?.customPath).filter((c) => c.id !== input.id);
  list.push(chunk);
  saveVectorStore(list, options?.customPath);
  return chunk;
}

export async function searchVectorRag(
  query: string,
  options?: { topK?: number; customPath?: string; ollamaBaseUrl?: string; model?: string }
): Promise<VectorRagHit[]> {
  const chunks = loadVectorStore(options?.customPath);
  if (chunks.length === 0) return [];
  const topK = options?.topK ?? 4;
  const queryEmbedding = await embedWithOllama(
    query,
    options?.ollamaBaseUrl,
    options?.model
  );

  const scored: VectorRagHit[] = chunks.map((chunk) => {
    const vecScore =
      queryEmbedding.length > 0 && chunk.embedding.length === queryEmbedding.length
        ? cosineSimilarity(queryEmbedding, chunk.embedding)
        : 0;
    const lex = lexicalScore(query, chunk.text);
    const score = queryEmbedding.length > 0 && chunk.embedding.length > 0
      ? vecScore * 0.75 + lex * 0.25
      : lex;
    return {
      id: chunk.id,
      source: chunk.source,
      text: chunk.text,
      score
    };
  });

  return scored
    .filter((h) => h.score > 0.1)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}
