import type { ToolDefinition } from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

export const WEB_SEARCH_TOOL_ID = 'web.search';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export function createWebSearchToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: WEB_SEARCH_TOOL_ID,
    name: 'Web Search',
    description:
      'Searches the web in real-time for public information, current events, technical documentation, definitions, news, and facts.',
    riskClassification: 'GREEN',
    timeoutMs: 10_000,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'The search query or keywords to look up on the web.'
        },
        maxResults: {
          type: 'number',
          description: 'Maximum number of results to return (1-10, default 5).'
        }
      },
      required: ['query']
    },
    outputDescription:
      'Search results including titles, snippets, and verified source URLs: { query: string, count: number, results: Array<{ title, url, snippet }> }'
  });
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripHtml(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ''));
}

export async function searchDuckDuckGo(
  query: string,
  limit: number,
  signal?: AbortSignal
): Promise<WebSearchResult[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
    },
    signal
  });

  if (!response.ok) {
    throw new Error(`DuckDuckGo returned HTTP status ${response.status.toString()}`);
  }

  const html = await response.text();
  const results: WebSearchResult[] = [];

  const linkRegex = /<a[^>]+class=["'][^"']*result__a[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex = /<a[^>]+class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;

  const links: Array<{ url: string; title: string }> = [];
  let m: RegExpExecArray | null;

  while ((m = linkRegex.exec(html)) !== null && links.length < limit * 2) {
    let targetUrl = m[1] ?? '';
    const uddgMatch = targetUrl.match(/[?&]uddg=([^&]+)/);
    if (uddgMatch && uddgMatch[1]) {
      try {
        targetUrl = decodeURIComponent(uddgMatch[1]);
      } catch {
        // Fall back to raw URL
      }
    }
    const title = stripHtml(m[2] ?? '');
    if (targetUrl && title) {
      links.push({ url: targetUrl, title });
    }
  }

  const snippets: string[] = [];
  while ((m = snippetRegex.exec(html)) !== null && snippets.length < links.length) {
    snippets.push(stripHtml(m[1] ?? ''));
  }

  for (let i = 0; i < links.length && results.length < limit; i++) {
    const link = links[i];
    if (link) {
      results.push({
        title: link.title,
        url: link.url,
        snippet: snippets[i] || ''
      });
    }
  }

  return results;
}

export async function searchWikipedia(
  query: string,
  limit: number,
  signal?: AbortSignal
): Promise<WebSearchResult[]> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&utf8=1`;
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'User-Agent': 'UltronBot/1.0 (https://github.com/ultron; ultron@local.network)'
    },
    signal
  });

  if (!response.ok) {
    throw new Error(`Wikipedia returned HTTP status ${response.status.toString()}`);
  }

  interface WikiSearchResponse {
    query?: {
      search?: Array<{
        title: string;
        snippet: string;
        pageid: number;
      }>;
    };
  }

  const data = (await response.json()) as WikiSearchResponse;
  const hits = data.query?.search ?? [];

  return hits.slice(0, limit).map((h) => ({
    title: h.title,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/\s+/g, '_'))}`,
    snippet: stripHtml(h.snippet)
  }));
}

export function createWebSearchImplementation(): ToolImplementation {
  return async (args, context): Promise<Record<string, unknown>> => {
    const rawQuery = args['query'];
    if (typeof rawQuery !== 'string' || rawQuery.trim().length === 0) {
      throw new Error("web.search requires a non-empty 'query' string.");
    }
    const query = rawQuery.trim();
    const limit =
      typeof args['maxResults'] === 'number' && args['maxResults'] >= 1 && args['maxResults'] <= 10
        ? Math.floor(args['maxResults'])
        : 5;

    let results: WebSearchResult[] = [];

    // 1. Try DuckDuckGo first
    try {
      results = await searchDuckDuckGo(query, limit, context.signal);
    } catch {
      results = [];
    }

    // 2. Fall back to Wikipedia if DuckDuckGo yields 0 results or fails
    if (results.length === 0) {
      try {
        results = await searchWikipedia(query, limit, context.signal);
      } catch {
        results = [];
      }
    }

    return {
      query,
      count: results.length,
      results
    };
  };
}
