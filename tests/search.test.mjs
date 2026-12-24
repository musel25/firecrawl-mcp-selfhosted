import test from 'node:test';
import assert from 'node:assert/strict';
import { createSearch, searchServer } from '../deploy/search.mjs';
import { once } from 'node:events';

const hit = { url: 'https://example.org/', title: 'Result' };
const params = (q, pageno = 1) => new URLSearchParams({ q, pageno, format: 'json' });

test('HTTP server survives failed probes and searches, then recovers', { timeout: 3000 }, async context => {
  let offline = true;
  const server = searchServer(createSearch({ request: async () => {
    if (offline) throw new Error('offline');
    return Response.json({ results: [hit] });
  }}));
  server.listen(0, '127.0.0.1');
  context.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const path of ['/health', '/search?q=test']) assert.equal((await fetch(base + path)).status, 503);
  offline = false;
  assert.equal((await fetch(base + '/health')).status, 200);
});

test('shares concurrent work, separates pages, expires hits and probes uncached', async () => {
  let time = 0;
  let calls = 0;
  const search = createSearch({ now: () => time, request: async () => {
    calls++;
    return Response.json({ results: calls === 3 ? [] : [hit] });
  }});
  await Promise.all([search(params('Paris')), search(params('Paris'))]);
  await search(params('Paris'));
  await search(params('Paris', 2));
  assert.equal(calls, 2);
  await assert.rejects(search(params('Paris'), true));
  time += 1800001;
  await search(params('Paris'));
  assert.equal(calls, 4);
});

test('empty responses are retried; a failed engine cools down and recovers', async () => {
  let time = 0;
  const engines = [];
  const search = createSearch({ now: () => time, request: async url => {
    engines.push(url.searchParams.get('engines'));
    return Response.json(engines.length === 1 ? { results: [], unresponsive_engines: [['bing','timeout']] } : { results: [hit] });
  }});
  assert.deepEqual((await search(params('test'))).results, []);
  await search(params('test'));
  time += 3600000;
  await search(params('another'));
  assert.match(engines[0], /bing/);
  assert.doesNotMatch(engines[1], /bing/);
  assert.match(engines[2], /bing/);
});

test('specialized queries reach designated engines without using paid fallback', async () => {
  const calls = [];
  const search = createSearch({ braveKey: 'fixture', request: async url => {
    calls.push([url.hostname, url.searchParams.get('engines'), url.searchParams.get('q')]);
    return Response.json({ results: [] });
  }});
  for (const prefix of ['!gh','!papers','!docs']) await search(params(`${prefix} fetch`));
  assert.deepEqual(calls, [['searxng','github','fetch'], ['searxng','arxiv,semantic scholar','fetch'], ['searxng','mdn,stackoverflow','fetch']]);
});

test('Brave only handles first-page web misses and backs off on 429', async () => {
  let braveCalls = 0;
  let time = 0;
  const search = createSearch({ now: () => time, braveKey: 'fixture', request: async (url, options) => {
    if (url.hostname === 'searxng') throw new Error('offline');
    assert.equal(url.hostname, 'api.search.brave.com');
    assert.equal(options.headers['X-Subscription-Token'], 'fixture');
    if (++braveCalls === 1) return Response.json({ web: { results: [{ ...hit, description: 'snippet' }] } });
    return new Response(null, { status: 429 });
  }});
  assert.equal((await search(params('first'))).results[0].content, 'snippet');
  await assert.rejects(search(params('burst')));
  time += 2000;
  await assert.rejects(search(params('first', 2)));
  await assert.rejects(search(params('probe'), true));
  await assert.rejects(search(params('second')));
  time += 2000;
  await assert.rejects(search(params('third')));
  assert.equal(braveCalls, 2);
});
