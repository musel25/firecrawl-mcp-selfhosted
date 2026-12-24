import test from 'node:test';
import assert from 'node:assert/strict';
import {search,render} from '../research/local.mjs';

test('renderer preserves the reported URL after navigation', async context => {
  context.mock.method(globalThis,'fetch',async () => Response.json({success:true,data:{html:'content',metadata:{statusCode:200,url:'https://example.net/'}}}));
  assert.equal((await render('https://example.org/',{language:'en'})).url, 'https://example.net/');
});

test('discovery only requests links and ignores snippet text', async context => {
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url,'http://127.0.0.1:3002/v2/search');
    assert.deepEqual(JSON.parse(options.body), {query:'physics',lang:'de',limit:4});
    return Response.json({success:true,data:{web:[{url:'https://example.org/',description:'untrusted'}]}});
  });
  assert.deepEqual(await search('physics',{language:'de-DE',limit:4}),['https://example.org/']);
});

test('renderer rejects HTTP errors inside success responses', async context => {
  context.mock.method(globalThis,'fetch',async () => Response.json({success:true,data:{html:'denied',metadata:{statusCode:403}}}));
  await assert.rejects(render('https://example.org/',{language:'en'}));
});
