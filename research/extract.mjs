import { parse } from 'parse5';

const fields = new Set(`@type name title headline description sku brand category price priceCurrency currency
  lowPrice highPrice availability ratingValue reviewCount ratingCount datePublished dateModified startDate endDate
  author location value unitText duration inStock`.split(/\s+/));
const containers = new Set(`@graph mainEntity itemListElement item items offers aggregateRating author brand location
  props pageProps data results articles article products product events event books book listings entries`.split(/\s+/));
const metaKeys = new Set(['description', 'author', 'og:title', 'og:description', 'og:type',
  'article:published_time', 'product:price:amount', 'product:price:currency', 'product:availability']);
const skip = new Set('style template svg iframe canvas noscript nav footer aside form dialog button textarea'.split(' '));
const blocks = new Set('p br div section main article ul ol li tr h1 h2 h3 h4 h5 h6 pre blockquote hr dt dd figure figcaption'.split(' '));
const clean = value => value.replace(/\s+/g, ' ').trim();
const mime = value => value.split(';')[0].trim().toLowerCase();

function scalar(value) {
  if (typeof value !== 'string') return Number.isFinite(value) || typeof value === 'boolean' ? value : undefined;
  const text = clean(value);
  if (!text || /^[{[]/.test(text) || /(?:bearer\s+|(?:token|secret|password|api[_-]?key)\s*[:=]|[\w-]{60,})/i.test(text)) return;
  return text.slice(0, 500);
}

function classify(title, text, records, scripted) {
  const leads = [title, text.slice(0, 250)];
  if (leads.some(value => /^(?:403\b|429\b|access denied|forbidden\b|just a moment\b|too many requests|security check\b|checking your browser|(?:please )?verify (?:that )?you(?: are|'re) (?:a )?human|are you a robot|captcha\b|attention required!)/i.test(value))) return 'blocked';
  if (leads.some(value => /^(?:error\s*)?(?:404\b|410 gone|not found\b|(?:page|item|product|article) not found|this page (?:does not exist|is unavailable)|we (?:couldn't|can't) find (?:this|that|the) page)/i.test(value))) return 'missing';
  if (text.length < 160 && leads.some(value => /^(?:sign in|log in|login required|subscribe to continue)\b/i.test(value))) return 'blocked';
  if (records.some(row => Object.keys(row).some(key => key !== '@type'))) return 'usable';
  if (scripted && text.length < 80) return 'shell';
  if (!text || /^(?:loading[.…]*$|(?:please |you need to )?enable javascript)/i.test(text)) return 'shell';
  return text.length >= 160 ? 'usable' : 'thin';
}

export function extract({ body, contentType = 'text/html' }) {
  const source = String(body ?? '');
  const type = mime(contentType ?? '');
  const metadata = {};
  const records = [];
  const warnings = new Set();
  let title = '';
  let scripted = false;
  let text = '';
  let remaining = 6000 - JSON.stringify({ metadata, records }).length;

  function reserve(length) {
    if (length > remaining) {
      warnings.add('structured data truncated');
      return false;
    }
    remaining -= length;
    return true;
  }

  function collect(value, depth = 0) {
    if (!value || typeof value !== 'object') return;
    if (depth > 16 || records.length >= 50) {
      warnings.add('structured data truncated');
      return;
    }
    if (Array.isArray(value)) {
      for (const child of value) collect(child, depth + 1);
      return;
    }
    const row = {};
    for (const key of Object.keys(value)) {
      if (!fields.has(key)) continue;
      const field = scalar(value[key]);
      if (field !== undefined) row[key] = field;
    }
    if (Object.keys(row).length && reserve(JSON.stringify(row).length + Number(records.length > 0))) records.push(row);
    for (const key of Object.keys(value)) {
      if (containers.has(key)) collect(value[key], depth + 1);
    }
  }

  function readJson(raw) {
    let data;
    try { data = JSON.parse(raw); } catch {
      warnings.add('invalid structured data');
      return;
    }
    collect(data);
  }

  const looksLikeJson = /^\s*(?:\{\s*"|\[\s*(?:[{"\[\d-]|null\b|true\b|false\b))/.test(source);
  if (type === 'application/json' || type === 'application/ld+json' ||
      (looksLikeJson && (!type || type.startsWith('text/') || type === 'application/xhtml+xml'))) {
    readJson(source.trim());
  } else if (!type || type === 'text/html' || type === 'application/xhtml+xml') {
    const parts = [];
    function visit(node, depth = 0) {
      if (depth > 256) {
        warnings.add('HTML depth limit reached');
        return;
      }
      if (node.nodeName === '#text') {
        parts.push(node.value.replace(/\s+/g, ' '));
        return;
      }
      const tag = node.tagName;
      const attrs = Object.fromEntries((node.attrs ?? []).map(attr => [attr.name, attr.value]));
      const raw = node.childNodes?.[0]?.value ?? '';
      if (tag === 'script') {
        if (['application/json', 'application/ld+json'].includes(mime(attrs.type ?? ''))) readJson(raw);
        else if (attrs.src || raw.trim()) scripted = true;
        return;
      }
      if (tag === 'title') {
        title ||= clean(raw).slice(0, 300);
        return;
      }
      if (tag === 'meta') {
        const key = (attrs.property || attrs.name || '').toLowerCase();
        const value = metaKeys.has(key) && scalar(attrs.content);
        if (value && !metadata[key] && reserve(JSON.stringify({ [key]: value }).length - 1)) metadata[key] = value;
        return;
      }
      if (skip.has(tag) || (tag === 'header' && node.parentNode.tagName === 'body') ||
          attrs.hidden !== undefined || attrs['aria-hidden'] === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attrs.style) ||
          /^(navigation|banner|contentinfo|dialog)$/.test(attrs.role)) return;
      if (blocks.has(tag)) parts.push('\n');
      if (tag === 'td' || tag === 'th') parts.push(' | ');
      for (const child of node.childNodes ?? []) visit(child, depth + 1);
      if (blocks.has(tag)) parts.push('\n');
    }
    visit(parse(source));
    text = parts.join('').split('\n').map(line => clean(line).replace(/^\| /, '')).filter(Boolean).join('\n');
    title ||= metadata['og:title'] ?? '';
  } else if (['text/plain', 'text/markdown', 'text/csv'].includes(type)) {
    text = source.replace(/\r\n?/g, '\n').trim();
  } else {
    return { title, text, quality: 'unsupported', metadata, records, warnings: ['unsupported content type'] };
  }
  if (text.length > 12000) warnings.add('text truncated');
  text = text.slice(0, 12000);
  return { title, text, quality: classify(title, text, records, scripted), metadata, records, warnings: [...warnings] };
}
