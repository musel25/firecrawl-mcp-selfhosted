import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({name:'research-check',version:'1'});
const entry = fileURLToPath(new URL('../research/server.mjs', import.meta.url));
await client.connect(new StdioClientTransport({command:process.execPath,args:[entry]}));
try {
  const {tools} = await client.listTools();
  assert.ok(tools.some(tool => tool.name === 'research_pages'));
  const urls = ['https://en.wikipedia.org/wiki/Physics', 'https://nodejs.org/api/stream.html',
    'https://arxiv.org/abs/1706.03762', 'https://books.toscrape.com/'];
  for (const input of [{urls}, {mode:'deep', query:'nodejs streams documentation', limit:3, terms:['stream']},
    {mode:'balanced', urls:['https://quotes.toscrape.com/js/']}]) {
    const start = Date.now();
    const response = await client.callTool({name:'research_pages',arguments:input});
    assert.ok(!response.isError);
    const {mode,pages,warnings,evidence} = JSON.parse(response.content[0].text);
    console.log(mode, Date.now()-start, 'ms', warnings);
    for (const page of pages) console.log(new URL(page.url).hostname, page.method, page.quality, page.text?.length);
    assert.ok(pages.some(page => page.quality === 'usable'));
    if (mode === 'balanced') assert.equal(pages[0].method,'firecrawl');
    else assert.ok(pages.every(page => page.method === 'https'));
    if (mode === 'deep') assert.ok(evidence[0].matches.length);
  }
} finally {
  await client.close();
}
