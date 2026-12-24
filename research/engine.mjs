import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PageError } from './http.mjs';

function normalized(raw) {
  const url = new URL(raw);
  url.hash = '';
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.href.length > 2048) {
    throw Error('Expected public HTTPS URL');
  }
  return url.href;
}

function compare(pages, terms) {
  const sources = pages.filter(page => page.quality === 'usable' && !page.duplicateOf);
  return terms.map(term => {
    const matches = [];
    for (const {url, text} of sources) {
      const index = text.toLowerCase().indexOf(term.toLowerCase());
      if (index >= 0) matches.push({url, excerpt: text.slice(Math.max(0, index - 100), index + term.length + 150)});
    }
    return {term, matches};
  });
}

export function createResearch({getPage, extract, search, render, now = Date.now}) {
  const cache = new Map();
  return async function research({urls = [], query, mode = 'fast', language = 'en', maxAge = 0,
    limit = mode === 'deep' ? 6 : 3, terms = []}, cancellation) {
    const signal = AbortSignal.any([AbortSignal.timeout(35000), ...(cancellation ? [cancellation] : [])]);
    const warnings = [];
    const targets = new Set(urls.map(normalized));
    const seedCount = targets.size;
    if (query) {
      try {
        const found = await search(query, {language, signal, limit: Math.min(10, limit * 2)});
        const hosts = new Set();
        const remaining = [];
        for (const raw of found) {
          let url;
          try { url = normalized(raw); } catch { continue; }
          const host = new URL(url).hostname;
          if (hosts.has(host)) remaining.push(url);
          else if (targets.size < seedCount + limit) targets.add(url);
          hosts.add(host);
        }
        for (const url of remaining) if (targets.size < seedCount + limit) targets.add(url);
        if (targets.size === seedCount) warnings.push('No additional search results');
      } catch { warnings.push('Search unavailable'); }
    }

    let budget = 2;
    async function read(requestedUrl) {
      const key = JSON.stringify([requestedUrl, language]);
      const hit = cache.get(key);
      const age = hit && now() - hit.time;
      if (hit && age >= 0 && age < Math.min(maxAge, hit.ttl)) return {...hit.page, cached: true, ageMs: age};
      cache.delete(key);
      const source = {requestedUrl, url: requestedUrl, method: 'https', cached: false};
      try {
        signal.throwIfAborted();
        const response = await getPage(requestedUrl, {language, signal});
        const time = now();
        Object.assign(source, {url: response.url, status: response.status, retrievedAt: new Date(time).toISOString()});
        if (response.status !== 200) return {...source, quality: 'http_error'};
        const page = {...source, ...extract(response)};
        if (page.quality === 'usable' && maxAge && response.ttlMs > 0) {
          if (cache.size >= 48) cache.delete(cache.keys().next().value);
          cache.set(key, {time, ttl: response.ttlMs, page});
        }
        if (mode === 'balanced' && page.quality === 'shell' && budget > 0 && !signal.aborted) {
          budget--;
          try {
            const fallback = await render(source.url, {language, signal});
            if (fallback.status === 200) {
              const content = extract(fallback);
              if (content.quality === 'usable') return {...source, ...content, method: 'firecrawl',
                url:normalized(fallback.url), destinationReported:fallback.destinationReported,
                retrievedAt: new Date(now()).toISOString(), fallbackReason: 'shell'};
            }
          } catch { return {...page, fallback: 'failed'}; }
          return {...page, fallback: 'insufficient'};
        }
        return page;
      } catch (error) {
        return {...source, quality: 'unavailable', reason: signal.aborted ? 'cancelled or timed out' :
          error instanceof PageError ? error.message : 'retrieval failed'};
      }
    }

    const list = [...targets];
    const pages = new Array(list.length);
    const groups = new Map();
    list.forEach((url, index) => {
      const host = new URL(url).hostname;
      if (!groups.has(host)) groups.set(host, []);
      groups.get(host).push(index);
    });
    const queue = groups.values();
    async function worker() {
      for (const indices of queue) {
        for (const index of indices) {
          if (index !== indices[0]) await delay(250, undefined, {signal}).catch(() => {});
          pages[index] = await read(list[index]);
        }
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    const seen = new Map();
    for (const [index, page] of pages.entries()) {
      if (page.quality !== 'usable' || !page.text) continue;
      const fingerprint = createHash('sha256').update(JSON.stringify([page.text.trim().replace(/\s+/g,' '),page.records])).digest('hex');
      if (seen.has(fingerprint)) pages[index] = {...page, duplicateOf:seen.get(fingerprint), text:''};
      else seen.set(fingerprint, page.url);
    }
    const result = {mode, pages, warnings};
    if (mode === 'deep') {
      result.evidence = compare(pages, terms.length ? terms : query ? [query] : []);
      result.distinctHosts = new Set(pages.filter(page => page.quality === 'usable' && !page.duplicateOf && page.text)
        .map(page => new URL(page.url).hostname)).size;
      if (result.distinctHosts < 2) warnings.push('Fewer than two source hosts');
      if (result.evidence.some(item => item.matches.length < 2)) warnings.push('Some terms have fewer than two matching texts');
      if (seen.size < 2) warnings.push('Fewer than two distinct usable texts');
      if (!result.evidence.length) warnings.push('Supply terms for excerpt comparison');
    }
    result.partial = Boolean(warnings.length || pages.some(page => page.quality !== 'usable'));
    return result;
  };
}
