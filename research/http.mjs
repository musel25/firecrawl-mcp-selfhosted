import dns from 'node:dns/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MAX_TTL_MS = 300_000;
const TIMEOUT_MS = 10_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const GLOBAL_IPV6 = ipaddr.parseCIDR('2000::/3');
const DOCUMENTATION_IPV6 = ipaddr.parseCIDR('3fff::/20');

export class PageError extends Error {}

function httpsUrl(value, base) {
  let url;
  try {
    url = new URL(value, base);
  } catch {
    throw new PageError('Invalid URL');
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) {
    throw new PageError('Only public HTTPS URLs on port 443 are allowed');
  }
  url.hash = '';
  return url;
}

function isPublic({ address, family }) {
  if (!family || isIP(address) !== family) return false;
  const parsed = ipaddr.parse(address);
  return parsed.range() === 'unicast' && (family === 4 || (
    parsed.match(GLOBAL_IPV6) && !parsed.match(DOCUMENTATION_IPV6)
  ));
}

async function resolvePublic(host, signal) {
  const family = isIP(host);
  let records;
  if (family) {
    records = [{ address: host, family }];
  } else {
    let abort;
    const aborted = new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });
    try {
      signal.throwIfAborted();
      records = await Promise.race([dns.lookup(host, { all: true }), aborted]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }
  if (!records.length || !records.every(isPublic)) throw new PageError('Non-public address');
  return records[0];
}

function open(url, pinned, headers, signal) {
  return new Promise((resolve, reject) => {
    https.get(url, {
      agent: false,
      autoSelectFamily: false,
      rejectUnauthorized: true,
      headers,
      signal,
      lookup(_host, options, callback) {
        if (options.all) callback(null, [pinned]);
        else callback(null, pinned.address, pinned.family);
      },
    }, resolve).on('error', reject);
  });
}

function freshness(headers) {
  if (headers['set-cookie'] !== undefined || headers['set-cookie2'] !== undefined ||
      /\bno-cache\b/i.test(headers.pragma ?? '')) return 0;
  if (headers.vary !== undefined &&
      headers.vary.toLowerCase().split(',').some((name) => name.trim() !== 'accept-language')) return 0;

  const control = headers['cache-control'] ?? '';
  const directive = /(?:^|,)\s*([\w!#$%&'*+.^`|~-]+)(?:\s*=\s*("(?:[^"\\]|\\.)*"|[\w!#$%&'*+.^`|~-]+))?\s*/gy;
  const lifetimes = new Map();
  let offset = 0;
  while (offset < control.length) {
    const match = directive.exec(control);
    if (!match) return 0;
    offset = directive.lastIndex;
    const name = match[1].toLowerCase();
    if (name === 'private' || name === 'no-cache' || name === 'no-store') return 0;
    if (name === 'max-age' || name === 's-maxage') {
      const value = match[2]?.replace(/^"|"$/g, '');
      if (!/^\d+$/.test(value ?? '') || lifetimes.has(name)) return 0;
      lifetimes.set(name, Number(value));
    }
  }

  const age = headers.age ?? '0';
  if (!lifetimes.size || !/^\d+$/.test(age)) return 0;
  const date = Date.parse(headers.date);
  const apparentAge = Number.isFinite(date) ? Math.max(0, Date.now() - date) : 0;
  const remaining = Math.min(...lifetimes.values()) * 1000 - Math.max(Number(age) * 1000, apparentAge);
  return Math.max(0, Math.min(MAX_TTL_MS, remaining)) || 0;
}

async function readBody(response) {
  const encoding = response.headers['content-encoding'];
  if (encoding && encoding.toLowerCase() !== 'identity') throw new PageError('Unsupported content encoding');
  if (Number(response.headers['content-length']) > MAX_BYTES) throw new PageError('Response too large');
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new PageError('Response too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

export async function getPage(input, { signal, language } = {}) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const headers = { 'accept-encoding': 'identity', 'user-agent': 'FirecrawlResearch/1.0 (+https://github.com/musel25/firecrawl-mcp-selfhosted)' };
  if (language) headers['accept-language'] = language;

  try {
    let url = httpsUrl(input);
    let cacheUntil = Infinity;
    for (let redirects = 0; ; redirects++) {
      combined.throwIfAborted();
      const host = url.hostname.replace(/^\[|\]$/g, '');
      const pinned = await resolvePublic(host, combined);
      combined.throwIfAborted();
      const response = await open(url, pinned, headers, combined);
      try {
        const status = response.statusCode;
        const { location, 'content-type': contentType = '' } = response.headers;
        cacheUntil = Math.min(cacheUntil, Date.now() + freshness(response.headers));
        if (REDIRECTS.has(status) && location) {
          if (redirects >= MAX_REDIRECTS) throw new PageError('Too many redirects');
          url = httpsUrl(location, url);
          continue;
        }
        if (status < 200 || status >= 300) return { url: url.href, status, body: '', contentType, ttlMs: 0 };
        const body = await readBody(response);
        combined.throwIfAborted();
        const ttlMs = status === 206 ? 0 : Math.max(0, cacheUntil - Date.now());
        return { url: url.href, status, body, contentType, ttlMs };
      } finally {
        response.destroy();
      }
    }
  } catch (error) {
    if (signal?.aborted) throw new PageError('Request aborted');
    if (timeout.aborted) throw new PageError('Request timed out');
    if (error instanceof PageError) throw error;
    throw new PageError('HTTPS request failed');
  }
}
