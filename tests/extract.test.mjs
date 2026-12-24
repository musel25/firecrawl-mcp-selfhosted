import assert from 'node:assert/strict';
import test from 'node:test';
import { extract } from '../research/extract.mjs';

const html = body => extract({ url: 'https://museum.example/events', contentType: 'text/html; charset=UTF-8', body });

test('JSON arrays starting with primitive values stay filtered', () => {
  assert.equal(html('[null,{"token":"private"}]').text, '');
});

test('preserves readable inline, line and table boundaries without chrome', () => {
  const result = html(`<title>Arts &amp; Science</title><meta name="description" content="Opening times">
    <header>Menu</header><nav>Links</nav><main><h1>Week<b>end</b></h1>
    <p>East wing<br>Hall 3</p><table><tr><th>Day<th>Hours<tr><td>Sat<td>10–6</table>
    <div hidden>Hidden</div><div aria-hidden="true">Decor</div><style>body{}</style>
    <script>alert(1)</script></main><footer>Copyright</footer>`);
  assert.equal(result.title, 'Arts & Science');
  assert.equal(result.metadata.description, 'Opening times');
  assert.equal(result.text, 'Weekend\nEast wing\nHall 3\nDay | Hours\nSat | 10–6');
});

test('reads nested graph, offers and public app data, not private or executable state', () => {
  const result = html(`<script type="application/ld+json">invalid secret</script>
    <script type="application/ld+json">{"@graph":[{"@type":"Event","name":"Jazz","offers":{"price":0,"priceCurrency":"EUR"}}]}</script>
    <script type="application/json">{"props":{"pageProps":{"items":[{"title":"Evening","startDate":"2027-04-04","token":"secret"}],"user":{"name":"secret"},"session":{"title":"secret"},"other":{"title":"secret"}}}}</script>`);
  assert.ok(result.records.some(row => row.name === 'Jazz'));
  assert.ok(result.records.some(row => row.price === 0 && row.priceCurrency === 'EUR'));
  assert.ok(result.records.some(row => row.title === 'Evening' && row.startDate === '2027-04-04'));
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.ok(result.warnings.length);
  assert.equal(result.quality, 'usable');
});

test('standalone JSON exposes only public fields', () => {
  const result = extract({ url: 'https://library.example/api', contentType: 'application/json', body: '{"results":[{"name":"Poems","password":"secret"}]}' });
  assert.equal(result.records[0].name, 'Poems');
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});

test('mislabeled JSON never falls back to a raw state dump', () => {
  for (const contentType of ['text/plain', 'text/html', '']) {
    const result = extract({ contentType, body: '{"name":"Catalog","token":"secret"}' });
    assert.doesNotMatch(JSON.stringify(result), /secret/);
    assert.equal(result.records[0].name, 'Catalog');
  }
});

test('plain text retains literal markup and line breaks', () => {
  const body = 'a < b\n' + 'Ice core measurements and observations. '.repeat(8).trim();
  const result = extract({ url: 'https://climate.example/report', body, contentType: 'text/plain' });
  assert.equal(result.text, body);
  assert.equal(result.quality, 'usable');
});

test('distinguishes challenges, missing pages, shells, short text and unsupported media', () => {
  for (const [body, expected] of [
    ['<title>Just a moment...</title><p>Please wait</p>', 'blocked'],
    ['<h1>Verify you are human</h1>', 'blocked'],
    ['<title>Page not found | Archives</title>' + 'suggestion '.repeat(80), 'missing'],
    ['<h1>404 Not Found</h1>', 'missing'],
    ['<main>Loading...</main><script src="app.js"></script>', 'shell'],
    ['<p>Closed Sundays</p>', 'thin'],
    ['<h1>Quotes</h1><script src="main.js"></script><script>document.body.append(data)</script>', 'shell'],
    ['<title>Sign in</title><form><input type="password"></form>', 'blocked'],
    ['<article>' + 'Technical reference. '.repeat(15) + ' Handling 404 not found and captcha pages.</article>', 'usable'],
  ]) assert.equal(html(body).quality, expected, body);
  assert.equal(extract({ body: 'binary', contentType: 'application/pdf' }).quality, 'unsupported');
});

test('caps text and serialized structured output even with escaping', () => {
  const items = Array.from({ length: 100 }, (_, index) => ({ name: index + '"'.repeat(300) }));
  const result = html(`<meta property="og:title" content="Museum"><p>${'x'.repeat(20000)}</p><script type="application/json">${JSON.stringify(items)}</script>`);
  assert.equal(result.text.length, 12000);
  assert.ok(result.records.length);
  assert.ok(JSON.stringify({ records: result.records, metadata: result.metadata }).length <= 6000);
  assert.ok(result.warnings.length);
});
