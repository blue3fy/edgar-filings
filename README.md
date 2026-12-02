# edgar-filings

Agent Plugin that looks up a SEC filer, lists official EDGAR filings, and fetches filing full text from official `data.sec.gov` and `www.sec.gov/Archives/edgar/` endpoints only.

Domain type: `Filing = { cik, ticker, name, accession_number, form, filed_at, document_type, url, full_text }`

This is a data-entry plugin. It is not published to a marketplace.

## Operator setup

The SEC fair-access policy requires a descriptive `User-Agent` header that includes a contact email. Set the plugin variable `SEC_EDGAR_USER_AGENT` (for example `Your Name or Firm you@example.com`). Use your own contact email. Do not commit that value.

For local stdio runs, copy `.env.example` to `.env` (gitignored) and fill the same variable.

`mcp.json` contains only the `${SEC_EDGAR_USER_AGENT}` placeholder. Cursor IDE must substitute the plugin variable when launching the server. If a launch leaves the placeholder unsubstituted, the tools will refuse to call SEC endpoints.

The MCP command is `node ./server.mjs`, so Node.js must be on the client's `PATH`.

## Local check

```bash
# from the plugin root, with .env filled
node scripts/prove-local.mjs
```

This box can prove stdio MCP and live official fetches. Grok Bot does not load local plugins from `~/.cursor/plugins/local`; install and enable the folder as a local Agent Plugin in Cursor IDE to use the tools there.

## Official sources

Documented in `DESIGN.md`. Rate limit: stay below the SEC documented maximum of 10 requests/second.
