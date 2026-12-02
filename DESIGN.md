# EDGAR filings plugin — domain type

Locked before any other plugin files were created, then refined only against official SEC documentation:

https://www.sec.gov/search-filings/edgar-application-programming-interfaces
https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data
https://www.sec.gov/about/webmaster-frequently-asked-questions

## Locked type

Filing = { cik, ticker, name, accession_number, form, filed_at, document_type, url, full_text }

A filer lookup returns the identity needed to locate filings: Company = { cik, name, tickers }. Tools are organized around Filing, not around raw upstream JSON dumps. List results omit `full_text`. `document_type` is the official form or exhibit type of the retrieved document (for example 10-K or EX-99.1), or the complete submission text file. `url` is always an official `data.sec.gov` or `www.sec.gov/Archives/edgar/` URL. `filed_at` is the submissions API `filingDate`. `cik` is the 10-digit Central Index Key.

## Official endpoints used

- Company ticker / CIK / name map: `https://www.sec.gov/files/company_tickers.json` (documented on Accessing EDGAR Data; `company_tickers_exchange.json` was moved to `/files/` with a redirect from `/data/`).
- Submissions history by filer: `https://data.sec.gov/submissions/CIK##########.json` (10-digit CIK, leading zeros). Additional history files named in `filings.files` are at `https://data.sec.gov/submissions/{name}`.
- Complete disseminated filing text: `https://www.sec.gov/Archives/edgar/data/{CIK}/{accession}.txt` and the post-EDGAR 7.0 path `https://www.sec.gov/Archives/edgar/data/{CIK}/{accession-without-dashes}/{accession}.txt`.
- Filing document index (HTML table of submitted documents, including exhibit types): `https://www.sec.gov/Archives/edgar/data/{CIK}/{accession}-index.html`. Directory listings `index.json` / `index.xml` exist but do not include form/exhibit types (their `type` is a file-icon name).
- Individual official documents: `https://www.sec.gov/Archives/edgar/data/{CIK}/{accession-without-dashes}/{filename}`.

Archive `{CIK}` paths in the official examples omit leading zeros.

## Fair access

SEC documented max request rate: 10 requests/second. Automated access must send a descriptive `User-Agent` that includes a contact email (`Accessing EDGAR Data` / Webmaster FAQ). This plugin does not commit an email; operators set `SEC_EDGAR_USER_AGENT`.
