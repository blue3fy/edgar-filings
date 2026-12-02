---
name: edgar-filings
description: Use when looking up a SEC filer by ticker, CIK, or name; listing official EDGAR filings by company and form type; or fetching the official full text of a filing or exhibit (10-K, 10-Q, 8-K, EX-99.1, and other official form types). Call the edgar-filings MCP tools. Do not invent filing data and do not use unofficial mirrors.
---

# Official EDGAR filings

Use this plugin's MCP tools when a research seat needs official SEC filing identity, a filing list, or full text.

## When to call which tool

- `lookup_company` — resolve a ticker, CIK, or company name to `Company = { cik, name, tickers }`.
- `list_filings` — list recent official filings for a company, optionally filtered by form type. Returns `Filing` records without `full_text`.
- `get_filing_text` — fetch official full text of one filing (complete submission) or one document/exhibit identified by `document_type` or `filename`.

The locked domain type is:

`Filing = { cik, ticker, name, accession_number, form, filed_at, document_type, url, full_text }`

## Rules

- Call only these tools. They use official `data.sec.gov` and `www.sec.gov/Archives/edgar/` endpoints.
- Never invent filings, accession numbers, URLs, or text. If a tool errors, report the HTTP status and message; do not substitute unofficial sources.
- `SEC_EDGAR_USER_AGENT` must be set to a descriptive User-Agent that includes a contact email (SEC fair-access policy). If the tool says the variable is missing, ask the operator to set it; do not invent an email.
- Stay well under the SEC documented maximum of 10 requests per second. Prefer one company lookup, a filtered list, then a single text fetch.
- Form types such as `10-K` and `10-K/A` are distinct. Request amendments only when they are wanted.
- Large filings may be returned in chunks (`offset`, `max_chars`) with `truncated` and the official `url`. Use the official URL and further tool calls to read more; do not pad or guess missing text.
- Binary exhibits (images, zips) have an official `url` but no extracted `full_text`.
