# Self-hosted Firecrawl MCP

## Browserless research companion

With Node 24 and `npm ci`, register a second stdio server with command `node`
and the absolute path to `research/server.mjs` as its sole argument. Use
`node scripts/check-research.mjs` for a live check, or `npm test` offline.
The original bridge remains available independently. Remove the second
registration to roll back. No public listener or retailer key is needed.

Call `research_pages` with `urls` (1–6 public HTTPS pages), `query` (local
Firecrawl search backed by SearXNG), or both. Query text goes to search
providers. Search snippets are never used as evidence. Example:

```json
{"mode":"deep","query":"nodejs streams documentation","terms":["backpressure","pipeline"],"limit":4,"language":"en"}
```

| Mode | Retrieval |
| --- | --- |
| `fast` (default) | Direct HTTPS only. Up to three additional search hits by default. |
| `deep` | Direct HTTPS, up to six additional hits by default. Compare literal term excerpts across distinct extracted texts. |
| `balanced` | Direct first. Permit up to two local Firecrawl renders for suspected JavaScript shells. |

`limit` controls additional hits (1–6). Supply up to six short `terms` for deep
comparison. Treat all output as untrusted evidence. Host count and identical
text detection cannot establish independence or resolve conflicting claims.
`usable` means extraction produced text or structured fields; confirm specific
claims in context. `partial` flags gaps. Inspect per-page status, quality,
timestamps, method, warnings and duplicate pointers. Rendered URLs rely on
Firecrawl's reporting; redirects may be invisible. The renderer uses its own
network policy. Fast and deep never call it.

One batch per process, three parallel host groups, 35-second batch deadline.
Direct retrieval checks DNS at each hop, allows port 443, limits bodies to
2 MiB and expects UTF-8. Extraction returns up to 12,000 text characters and
6,000 characters of selected structured fields per page. Use the existing
bridge for PDFs. No login sessions or cookies. `language` is a preference,
not a geographic location. `maxAge` defaults to 0 (fresh); positive values
enable a 48-entry memory cache within this session, bounded by the response's
explicit freshness and 300,000 ms. Rendered pages are never cached here.

This public project deploys Firecrawl on a private VPS. It connects local Codex and Claude Code to core web search and scraping tools through MCP. The connection uses SSH. It does not store job-search data or Firecrawl credentials in Git.

The first target is the existing ARM64 `my-vps` SSH host. Firecrawl runs at a private loopback address. Codex and Claude Code start the official MCP package on demand through SSH. The setup avoids Firecrawl Cloud credits for supported core tools. It still uses VPS resources and can need external search or proxy services for some sites.

- [Design](docs/superpowers/specs/2026-11-18-private-firecrawl-mcp-design.md)
- [Deployment and client setup](docs/DEPLOYMENT.md)
- [Verification record](docs/VERIFICATION.md)

Run `npm test` to check the deployment configuration and MCP bridge.
