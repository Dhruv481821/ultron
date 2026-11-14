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

function parseSearchResultsFromHtml(html: string, limit: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];

  const linkRegex =
    /<a[^>]+(?:class=['"][^'"]*(?:result-link|result__a)[^'"]*['"][^>]*href=["']([^"']+)["']|href=["']([^"']+)["'][^>]*class=['"][^'"]*(?:result-link|result__a)[^'"]*['"])[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex =
    /<(?:td|a)[^>]+class=['"][^'"]*(?:result-snippet|result__snippet)[^'"]*['"][^>]*>([\s\S]*?)<\/(?:td|a)>/gi;

  const links: Array<{ url: string; title: string }> = [];
  let m: RegExpExecArray | null;

  while ((m = linkRegex.exec(html)) !== null && links.length < limit * 2) {
    let targetUrl = (m[1] || m[2]) ?? '';
    const uddgMatch = targetUrl.match(/[?&]uddg=([^&]+)/);
    if (uddgMatch && uddgMatch[1]) {
      try {
        targetUrl = decodeURIComponent(uddgMatch[1]);
      } catch {
        // Fall back to raw URL
      }
    }
    const title = stripHtml(m[3] ?? '');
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

export async function searchDuckDuckGo(
  query: string,
  limit: number,
  signal?: AbortSignal
): Promise<WebSearchResult[]> {
  const response = await fetch('https://lite.duckduckgo.com/lite/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'Mozilla/5.0'
    },
    body: `q=${encodeURIComponent(query)}`,
    ...(signal ? { signal } : {})
  });

  if (!response.ok) {
    throw new Error(`DuckDuckGo returned HTTP status ${response.status.toString()}`);
  }

  const html = await response.text();
  return parseSearchResultsFromHtml(html, limit);
}

export async function searchWeather(
  location: string,
  signal?: AbortSignal
): Promise<WebSearchResult | null> {
  try {
    const url = `https://wttr.in/${encodeURIComponent(location)}?format=j1`;
    const response = await fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': 'UltronBot/1.0' },
      ...(signal ? { signal } : {})
    });

    if (!response.ok) return null;

    interface WttrCondition {
      temp_C?: string;
      temp_F?: string;
      FeelsLikeC?: string;
      FeelsLikeF?: string;
      humidity?: string;
      windspeedKmph?: string;
      weatherDesc?: Array<{ value?: string }>;
    }
    interface WttrData {
      current_condition?: WttrCondition[];
      nearest_area?: Array<{ areaName?: Array<{ value?: string }>; country?: Array<{ value?: string }> }>;
    }

    const data = (await response.json()) as WttrData;
    const cond = data.current_condition?.[0];
    if (!cond) return null;

    const areaName = data.nearest_area?.[0]?.areaName?.[0]?.value || location;
    const country = data.nearest_area?.[0]?.country?.[0]?.value || '';
    const desc = cond.weatherDesc?.[0]?.value || 'Clear';
    const tempC = cond.temp_C || '0';
    const tempF = cond.temp_F || '32';
    const feelsLikeC = cond.FeelsLikeC || tempC;
    const humidity = cond.humidity || '0';
    const wind = cond.windspeedKmph || '0';

    return {
      title: `Live Weather for ${areaName}${country ? `, ${country}` : ''}`,
      url: `https://wttr.in/${encodeURIComponent(location)}`,
      snippet: `Currently in ${areaName}: ${tempC}°C (${tempF}°F), feels like ${feelsLikeC}°C. Condition: ${desc}. Humidity: ${humidity}%, Wind: ${wind} km/h.`
    };
  } catch {
    return null;
  }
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
    ...(signal ? { signal } : {})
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

    // 0. If query is a weather inquiry, fetch live meteorological data first
    const weatherMatch = query.match(/^(?:what(?:'s|\s+is)\s+the\s+)?weather(?:\s+(?:in|for|at))?\s+([a-zA-Z\s,]+)$/i);
    if (weatherMatch && weatherMatch[1]) {
      const weatherRes = await searchWeather(weatherMatch[1].trim(), context.signal);
      if (weatherRes) {
        results.push(weatherRes);
      }
    }

    // 1. Try DuckDuckGo if we still need results
    if (results.length < limit) {
      try {
        const ddgResults = await searchDuckDuckGo(query, limit - results.length, context.signal);
        results.push(...ddgResults);
      } catch {
        // Fall through to Wikipedia
      }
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
