import test from 'node:test';
import assert from 'node:assert/strict';
import { createResearch } from '../research/engine.mjs';

const urls = ['https://a.example/', 'https://b.example/', 'https://c.example/'];
const page = (url, body = 'Evidence') => ({url, body, status: 200, ttlMs: 10000});
const extract = ({body}) => ({text: body, quality: body === 'Loading' ? 'shell' : 'usable'});

test('duplicate seed fragments cannot expand discovery budget', async () => {
  const run = createResearch({extract, search:async () => urls.slice(1), getPage:async url => page(url)});
  const result = await run({urls:[urls[0],urls[0]+'#two'], query:'test',limit:1});
  assert.equal(result.pages.length, 2);
});

test('rendered content uses the reported destination', async () => {
  const run = createResearch({extract, getPage:async url => page(url,'Loading'),render:async () => page(urls[1])});
  const result = await run({urls:[urls[0]],mode:'balanced'});
  assert.equal(result.pages[0].url, urls[1]);
});

test('one host and missing terms are reported as gaps even with distinct text', async () => {
  const run = createResearch({extract, getPage: async url => page(url,url)});
  const result = await run({urls:[urls[0],urls[0]+'second'], mode:'deep', terms:['absent']});
  assert.equal(result.partial, true);
  assert.equal(result.distinctHosts, 1);
  assert.deepEqual(result.evidence[0].matches, []);
});

test('default never renders, even after an explicit balanced run', async () => {
  let renders = 0;
  const run = createResearch({extract, getPage: async url => page(url, 'Loading'),
    render: async url => { renders++; return page(url); }});
  const input = {urls: [urls[0]], maxAge: 5000};
  assert.equal((await run({...input, mode: 'balanced'})).pages[0].method, 'firecrawl');
  assert.equal((await run(input)).pages[0].quality, 'shell');
  assert.equal(renders, 1);
});

test('cache respects language, freshness, bypass and server lifetime', async () => {
  let calls = 0;
  let now = 500;
  const run = createResearch({extract, now: () => now, getPage: async url => page(url, String(++calls))});
  const input = {urls: [urls[0], urls[0] + '#section'], maxAge: 30000};
  await run(input);
  assert.equal((await run(input)).pages[0].cached, true);
  await run({...input,language:'fr'});
  now += 10001;
  await run(input);
  await run({...input,maxAge:0});
  assert.equal(calls, 4);
});

test('deep mode separates duplicates, failed pages and attributable quotes', async () => {
  const run = createResearch({extract, search: async () => urls, getPage: async url =>
    url === urls[2] ? {...page(url), status:403} : page(url, 'The estimate is 27.')});
  const result = await run({query:'estimate', mode:'deep', terms:['estimate']});
  assert.equal(result.pages[1].duplicateOf, urls[0]);
  assert.equal(result.pages[2].status, 403);
  assert.deepEqual(result.evidence[0].matches, [{url:urls[0],excerpt:'The estimate is 27.'}]);
  assert.equal(result.partial, true);
});

test('search outage preserves explicit sources and never renders denials', async () => {
  let renders = 0;
  const run = createResearch({extract, search: async () => { throw Error('offline'); },
    getPage: async url => ({...page(url),status:429}), render: async () => { renders++; }});
  const result = await run({urls,query:'research',mode:'balanced'});
  assert.equal(result.pages.length, 3);
  assert.equal(result.partial, true);
  assert.equal(renders, 0);
});
