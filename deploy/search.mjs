import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const routes = new Map([
  ['!gh', 'github'], ['!papers', 'arxiv,semantic scholar'], ['!docs', 'mdn,stackoverflow'],
]);
const web = ['bing', 'yahoo', 'mwmbl', 'wikipedia', 'wikidata'];
const minute = 60000;

export function createSearch({ request = fetch, now = Date.now, braveKey } = {}) {
  const cache = new Map();
  const pending = new Map();
  const cooldown = new Map();
  const available = name => !(cooldown.get(name) > now());

  async function fallback(query) {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.searchParams.set('q', query);
    url.searchParams.set('count', '20');
    cooldown.set('braveapi', now() + 1000);
    const response = await request(url, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': braveKey },
      signal: AbortSignal.timeout(4500), redirect: 'error',
    });
    if (!response.ok) {
      const delay = Number(response.headers.get('retry-after')) || 0;
      cooldown.set('braveapi', now() + Math.max(15 * minute, delay * 1000));
      throw new Error('Brave unavailable');
    }
    const data = await response.json();
    return (data.web?.results ?? []).map(({ url, title, description }) => ({ url, title, content: description }));
  }

  async function lookup(params, probe) {
    const url = new URL('http://searxng:8080/search');
    url.search = params.toString();
    const args = url.searchParams;
    const query = args.get('q').trim();
    const prefix = query.split(/\s+/, 1)[0];
    const general = !args.get('engines') && !args.get('categories') && !/(^|\s)[!:]/.test(query);
    if (routes.has(prefix)) {
      args.set('q', query.slice(prefix.length).trim());
      args.set('engines', routes.get(prefix));
    } else if (general) {
      args.set('engines', web.filter(available).join(','));
    }
    let results = [];
    let failed = false;
    try {
      if (general && !args.get('engines')) throw new Error('Engines suspended');
      const response = await request(url, { signal: AbortSignal.timeout(5500), redirect: 'error' });
      if (!response.ok) throw new Error('Search unavailable');
      const data = await response.json();
      for (const [engine, reason] of data.unresponsive_engines ?? []) {
        if (!web.includes(engine)) continue;
        const delay = /too many|denied|captcha/i.test(reason) ? 30 : 3;
        cooldown.set(engine, now() + delay * minute);
        console.warn(`Suspending ${engine} for ${delay} minutes`);
      }
      results = data.results.filter(item => /^https?:\/\//i.test(item?.url));
    } catch {
      failed = true;
    }
    if (!results.length && !probe && general && braveKey && available('braveapi') && (args.get('pageno') || '1') === '1') {
      results = await fallback(query);
      failed = false;
    }
    if (failed || (probe && !results.length)) throw new Error('Search unavailable');
    return { results };
  }

  return async (params, probe = false) => {
    if (probe) return lookup(params, true);
    const key = params.toString();
    const entry = cache.get(key);
    if (entry?.expires > now()) return entry.data;
    if (pending.has(key)) return pending.get(key);
    const task = lookup(params, false).then(data => {
      if (data.results.length && JSON.stringify(data).length <= 128000) {
        if (cache.size >= 256) cache.delete(cache.keys().next().value);
        cache.set(key, { data, expires: now() + 30 * minute });
      }
      return data;
    }).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  };
}

export function searchServer(search) {
  return createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    let probe = false;
    try {
      const { pathname, searchParams } = new URL(req.url, 'http://localhost');
      probe = pathname === '/health';
      if (req.method !== 'GET' || (!probe && (pathname !== '/search' || !searchParams.get('q')?.trim()))) {
        return res.writeHead(400).end('{}');
      }
      const params = probe ? new URLSearchParams({ q: 'Firecrawl documentation', format: 'json' }) : searchParams;
      params.set('format', 'json');
      const data = await search(params, probe);
      res.end(JSON.stringify(probe ? { count: data.results.length } : data));
    } catch {
      console.error(probe ? 'Search health probe failed' : 'Search request failed');
      res.writeHead(503).end('{"results":[]}');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  searchServer(createSearch({ braveKey: process.env.BRAVE_SEARCH_API_KEY })).listen(8080);
}
