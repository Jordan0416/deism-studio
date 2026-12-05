/**
 * Address-bar input handling for the built-in browser. Pure, so it can be
 * shared by the renderer (display) and the main process (enforcement).
 * Only http: and https: pages can ever be loaded.
 */

export type SearchEngine = 'duckduckgo' | 'google' | 'bing' | 'brave';
export const SEARCH_ENGINES: readonly SearchEngine[] = ['duckduckgo', 'google', 'bing', 'brave'];

const SEARCH_URL: Record<SearchEngine, string> = {
  duckduckgo: 'https://duckduckgo.com/?q=',
  google: 'https://www.google.com/search?q=',
  bing: 'https://www.bing.com/search?q=',
  brave: 'https://search.brave.com/search?q=',
};

export const MAX_URL_INPUT = 2048;

/** True only for absolute http(s) URLs. */
export function isWebUrl(u: string): boolean {
  try {
    const p = new URL(u);
    return (p.protocol === 'http:' || p.protocol === 'https:') && Boolean(p.hostname);
  } catch {
    return false;
  }
}

/**
 * Turn address-bar text into a URL to load:
 *  - http(s) URLs load as-is; any other scheme (file:, javascript:, data:, ...) is refused
 *  - something that looks like a host ("example.com", "localhost:3000") gets https://
 *    (http:// for localhost / 127.0.0.1)
 *  - anything else becomes a search with the chosen engine
 * Returns null for empty or refused input.
 */
export function resolveAddress(input: string, engine: SearchEngine = 'duckduckgo'): string | null {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (!text || text.length > MAX_URL_INPUT) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^(javascript|data|file|vbscript|about|chrome|devtools|blob):/i.test(text)) {
    return isWebUrl(text) ? new URL(text).toString() : null;
  }
  if (!/\s/.test(text)) {
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/.*)?$/i.test(text);
    const hostLike = /^([a-z0-9-]+\.)+[a-z]{2,63}(:\d{1,5})?([/?#].*)?$/i.test(text) || /^\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?([/?#].*)?$/.test(text);
    if (local || hostLike) {
      const url = `${local ? 'http' : 'https'}://${text}`;
      return isWebUrl(url) ? new URL(url).toString() : null;
    }
  }
  return SEARCH_URL[engine] + encodeURIComponent(text);
}

/** Short label for a URL in the tab strip when the page has no title yet. */
export function displayHost(u: string): string {
  try {
    return new URL(u).hostname.replace(/^www\./, '') || u;
  } catch {
    return u;
  }
}

export interface QuickLink {
  title: string;
  url: string;
  note: string;
}

/** Start-page shortcuts relevant to tuning sound. */
export const QUICK_LINKS: readonly QuickLink[] = [
  { title: 'Equalizer APO', url: 'https://sourceforge.net/projects/equalizerapo/', note: 'Downloads and project page' },
  { title: 'APO documentation', url: 'https://sourceforge.net/p/equalizerapo/wiki/Documentation/', note: 'Config file reference' },
  { title: 'AutoEq', url: 'https://autoeq.app/', note: 'Headphone correction curves' },
  { title: 'Test tones', url: 'https://www.youtube.com/results?search_query=frequency+sweep+20hz+20khz', note: 'Frequency sweeps for listening checks' },
];
