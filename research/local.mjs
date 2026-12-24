async function post(route, payload, signal, timeout) {
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetch(`http://127.0.0.1:3002/v2/${route}`, {
    method: 'POST', headers: {'Content-Type':'application/json'}, redirect:'error',
    body: JSON.stringify(payload), signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('Local Firecrawl unavailable');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 3 * 1024 * 1024) throw Error('Response too large');
    chunks.push(chunk);
  }
  const result = JSON.parse(Buffer.concat(chunks).toString());
  if (!result.success) throw Error('Local Firecrawl failed');
  return result.data;
}

export async function search(query, {language, limit, signal}) {
  const data = await post('search', {query, lang:language.split('-')[0], limit}, signal, 8000);
  return data.web.map(item => item.url).filter(url => typeof url === 'string');
}

export async function render(url, {language, signal}) {
  const data = await post('scrape', {url, formats:['html'], waitFor:1200, timeout:12000,
    headers:{'Accept-Language':language}, proxy:'basic', maxAge:0, storeInCache:false,
    onlyMainContent:false}, signal, 14000);
  if (data.metadata?.statusCode !== 200 || !data.html) throw Error('Rendering failed');
  return {url:data.metadata.url || url, status:200, body:data.html, contentType:'text/html',
    destinationReported:Boolean(data.metadata.url)};
}
