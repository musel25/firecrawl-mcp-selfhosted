import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { getPage } from '../research/http.mjs';

const origin = 'https://origin.example/';
const publicAddress = { address: '93.184.216.34', family: 4 };

function fixture(context, { records = () => [publicAddress], replies = [] } = {}) {
  const resolved = [];
  const requests = [];
  context.mock.method(dns, 'lookup', (host, options) => {
    assert.equal(options.all, true);
    resolved.push(host);
    return records(host);
  });
  context.mock.method(https, 'get', (url, options, onResponse) => {
    const request = new EventEmitter();
    let pinned;
    options.lookup(url.hostname, {}, (error, address, family) => {
      assert.ifError(error);
      pinned = { address, family };
    });
    requests.push({ url: url.href, pinned, options });
    const reply = replies.shift();
    queueMicrotask(() => {
      if (reply instanceof Error) return request.emit('error', reply);
      assert.ok(reply, 'unexpected HTTPS request');
      const { status = 200, headers = {}, chunks = [] } = reply;
      const response = Object.assign(Readable.from(chunks), { statusCode: status, headers });
      onResponse(response);
    });
    return request;
  });
  return { resolved, requests };
}

test('resolves and pins every redirect hop while preserving the original HTTPS hostname', async (context) => {
  context.mock.method(Date, 'now', () => 1_800_000_000_000);
  const next = { address: '2606:4700::1111', family: 6 };
  const { resolved, requests } = fixture(context, {
    records: (host) => host === 'origin.example' ? [publicAddress] : [next],
    replies: [
      { status: 301, headers: { location: 'https://next.example/result', 'cache-control': 'max-age=900' } },
      { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'max-age=900', vary: 'Accept-Language' }, chunks: [Buffer.from('héllo')] },
    ],
  });
  assert.deepEqual(await getPage(origin, { language: 'fr' }), {
    url: 'https://next.example/result', status: 200, body: 'héllo',
    contentType: 'text/html; charset=utf-8', ttlMs: 300_000,
  });
  assert.deepEqual(resolved, ['origin.example', 'next.example']);
  assert.deepEqual(requests.map(({ pinned }) => pinned), [publicAddress, next]);
  assert.deepEqual(requests.map(({ url }) => url), [origin, 'https://next.example/result']);
  for (const { options } of requests) {
    assert.equal(options.headers['accept-language'], 'fr');
    assert.equal(options.agent, false);
    assert.equal(options.rejectUnauthorized, true);
  }
});

test('rejects invalid URLs and mixed DNS responses before connecting', async (context) => {
  const { resolved, requests } = fixture(context, {
    records: () => [publicAddress, { address: '::ffff:192.168.1.1', family: 6 }],
  });
  for (const url of ['http://origin.example/', 'https://origin.example:8443/',
    'https://user:secret@origin.example/', 'https://127.0.0.1/', 'https://[::1]/']) {
    await assert.rejects(getPage(url));
  }
  assert.deepEqual(resolved, []);
  await assert.rejects(getPage(origin));
  assert.deepEqual(resolved, ['origin.example']);
  assert.deepEqual(requests, []);
});

test('rejects unsafe redirects without connecting to their destinations', async (context) => {
  const { requests } = fixture(context, {
    replies: [{ status: 302, headers: { location: 'https://[::1]/' } }],
  });
  await assert.rejects(getPage(origin));
  assert.equal(requests.length, 1);
});

test('does not read non-success bodies or cache them', async (context) => {
  fixture(context, { replies: [{ status: 404, headers: { 'cache-control': 'max-age=60' }, chunks: [Buffer.from('private')] }] });
  assert.deepEqual(await getPage(origin), { url: origin, status: 404, body: '', contentType: '', ttlMs: 0 });
});

test('uses explicit freshness only and declines unsafe cache headers', async (context) => {
  context.mock.method(Date, 'now', () => 1_800_000_000_000);
  const cases = [
    [{ 'cache-control': 'public, max-age=60', age: '10' }, 50_000],
    [{ 'cache-control': 'max-age=60, private="foo"' }, 0],
    [{ 'cache-control': 'max-age=60, no-cache' }, 0],
    [{ 'cache-control': 'max-age=60, no-store' }, 0],
    [{ 'cache-control': 'max-age=60', 'set-cookie': ['key=value'] }, 0],
    [{ 'cache-control': 'max-age=60', vary: 'Accept-Language, Cookie' }, 0],
    [{ 'cache-control': 'max-age=60', vary: '*' }, 0],
    [{ 'cache-control': 'extension="value, max-age=60, other"' }, 0],
    [{}, 0],
  ];
  fixture(context, { replies: cases.map(([headers]) => ({ headers })) });
  for (const [, expected] of cases) assert.equal((await getPage(origin)).ttlMs, expected);
});

test('bounds redirects', async (context) => {
  const { requests } = fixture(context, { replies: [
    ...Array.from({ length: 10 }, () => ({ status: 302, headers: { location: '/again' } })),
  ] });
  await assert.rejects(getPage(origin), /redirect/i);
  assert.ok(requests.length < 10);
});

test('an uncacheable redirect prevents caching the result under the requested URL', async (context) => {
  fixture(context, { replies: [
    { status: 302, headers: { location: '/result', 'cache-control': 'no-store' } },
    { headers: { 'cache-control': 'max-age=60' } },
  ] });
  assert.equal((await getPage(origin)).ttlMs, 0);
});

test('rejects an oversized response without relying on Content-Length', async (context) => {
  fixture(context, { replies: [{ chunks: [Buffer.alloc(1024 * 1024), Buffer.alloc(1024 * 1024), Buffer.from('!')] }] });
  await assert.rejects(getPage(origin), /too large/i);
});

test('cancels while DNS is pending without leaking the abort reason', async (context) => {
  const { requests } = fixture(context, { records: () => new Promise(() => {}) });
  const controller = new AbortController();
  const pending = getPage(origin, { signal: controller.signal });
  controller.abort(new Error('private reason'));
  await assert.rejects(pending, { message: 'Request aborted' });
  assert.deepEqual(requests, []);
});

test('applies the request deadline while DNS is pending', async (context) => {
  const { requests } = fixture(context, { records: () => new Promise(() => {}) });
  const timer = new AbortController();
  context.mock.method(AbortSignal, 'timeout', (milliseconds) => {
    assert.equal(milliseconds, 10_000);
    return timer.signal;
  });
  const pending = getPage(origin);
  timer.abort();
  await assert.rejects(pending, { message: 'Request timed out' });
  assert.deepEqual(requests, []);
});

test('does not expose underlying network errors', async (context) => {
  fixture(context, { replies: [new Error('private socket detail')] });
  await assert.rejects(getPage(origin), { message: 'HTTPS request failed' });
});
