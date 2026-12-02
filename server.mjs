#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

const SERVER_NAME = "edgar-filings";
const SERVER_VERSION = "0.1.0";
const PROTOCOL_VERSIONS = new Set(["2024-11-05", "2025-03-26"]);
const DEFAULT_PROTOCOL = "2024-11-05";
const MIN_INTERVAL_MS = 200;
const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 100;
const DEFAULT_MAX_CHARS = 200000;
const MAX_MAX_CHARS = 500000;
const TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";
const SUBMISSIONS_BASE = "https://data.sec.gov/submissions/";
const ARCHIVES_BASE = "https://www.sec.gov/Archives/edgar/data/";
const BINARY_TYPES = new Set(["GRAPHIC", "ZIP", "JSON"]);
const BINARY_EXT = /\.(jpg|jpeg|png|gif|webp|bmp|tif|tiff|wmf|emf|zip|gz|pdf|bin)$/i;

loadEnvFile(resolve(process.cwd(), ".env"));

let lastRequestAt = 0;
let tickersCache = null;

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  const text = readFileSync(path, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] == null || process.env[key] === "") {
      process.env[key] = value;
    }
  }
}

function userAgent() {
  const ua = (process.env.SEC_EDGAR_USER_AGENT || "").trim();
  if (!ua || /^\$\{[A-Za-z0-9_]+\}$/.test(ua)) {
    throw new Error(
      "Set SEC_EDGAR_USER_AGENT to a descriptive User-Agent that includes a contact email, as required by the SEC fair-access policy. Official sample format: \"Sample Company Name AdminContact@.com\". Do not leave the ${SEC_EDGAR_USER_AGENT} placeholder unsubstituted."
    );
  }
  if (!ua.includes("@")) {
    throw new Error(
      "SEC_EDGAR_USER_AGENT must include a contact email (SEC fair-access requirement)."
    );
  }
  return ua;
}

function padCik(value) {
  const digits = String(value ?? "").replace(/^CIK/i, "").replace(/\D/g, "");
  if (!digits) throw new Error("A CIK is required (1–10 digits).");
  if (digits.length > 10) throw new Error("CIK must be at most 10 digits.");
  return digits.padStart(10, "0");
}

function archiveCik(value) {
  return String(Number(padCik(value)));
}

function normalizeAccession(value) {
  const raw = String(value ?? "").trim();
  const digits = raw.replace(/-/g, "");
  if (!/^\d{18}$/.test(digits)) {
    throw new Error("accession_number must be the official 18-digit accession (with or without dashes).");
  }
  return `${digits.slice(0, 10)}-${digits.slice(10, 12)}-${digits.slice(12)}`;
}

function accessionNoDash(accession) {
  return normalizeAccession(accession).replace(/-/g, "");
}

function completeTextUrl(cik, accession) {
  const acc = normalizeAccession(accession);
  return `${ARCHIVES_BASE}${archiveCik(cik)}/${accessionNoDash(acc)}/${acc}.txt`;
}

function indexHtmlUrl(cik, accession) {
  return `${ARCHIVES_BASE}${archiveCik(cik)}/${normalizeAccession(accession)}-index.html`;
}

function documentUrl(cik, accession, filename) {
  const name = String(filename).replace(/^.*\//, "");
  return `${ARCHIVES_BASE}${archiveCik(cik)}/${accessionNoDash(accession)}/${name}`;
}

function submissionsUrl(cik) {
  return `${SUBMISSIONS_BASE}CIK${padCik(cik)}.json`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function throttle() {
  const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

async function secFetch(url) {
  await throttle();
  const res = await fetch(url, {
    headers: {
      "User-Agent": userAgent(),
      "Accept-Encoding": "gzip, deflate",
      Accept: "application/json, text/html, text/plain, */*",
    },
  });
  const body = await res.text();
  if (!res.ok) {
    const snippet = body.replace(/\s+/g, " ").trim().slice(0, 500);
    const err = new Error(`HTTP ${res.status} ${res.statusText} for ${url}${snippet ? `: ${snippet}` : ""}`);
    err.status = res.status;
    err.url = url;
    err.body = snippet;
    throw err;
  }
  return { url, status: res.status, body, contentType: res.headers.get("content-type") || "" };
}

async function secFetchJson(url) {
  const res = await secFetch(url);
  try {
    return JSON.parse(res.body);
  } catch {
    throw new Error(`Non-JSON response from ${url}: ${res.body.replace(/\s+/g, " ").trim().slice(0, 200)}`);
  }
}

function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'");
}

function stripTags(s) {
  return decodeEntities(String(s).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

function parseFilingIndex(html, cik, accession) {
  const rows = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
  const documents = [];
  for (const row of rows) {
    const cells = [...row.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((m) => m[1]);
    if (cells.length < 5) continue;
    const texts = cells.map(stripTags);
    if (texts[0] === "Seq" || texts[3] === "Type") continue;
    const hrefMatch = row.match(/href="([^"]+)"/i);
    let filename = texts[2].replace(/\s+iXBRL$/i, "").trim();
    let url = hrefMatch ? decodeEntities(hrefMatch[1]) : "";
    if (url.startsWith("/ix?doc=")) url = url.slice("/ix?doc=".length);
    if (url.startsWith("/")) url = `https://www.sec.gov${url}`;
    if (!filename && url) filename = url.split("/").pop();
    const isComplete =
      /complete submission text file/i.test(texts[1]) ||
      (filename && filename.endsWith(".txt") && filename.startsWith(normalizeAccession(accession)));
    const documentType = isComplete ? "complete-submission" : texts[3] || texts[1] || "";
    if (!filename && !url) continue;
    if (!url && filename) url = isComplete ? completeTextUrl(cik, accession) : documentUrl(cik, accession, filename);
    documents.push({
      document_type: documentType,
      filename,
      description: texts[1] || "",
      size: texts[4] || "",
      url,
    });
  }
  return documents;
}

function columnArraysToRows(columns) {
  const keys = Object.keys(columns);
  const length = keys.reduce((n, k) => Math.max(n, Array.isArray(columns[k]) ? columns[k].length : 0), 0);
  const rows = [];
  for (let i = 0; i < length; i++) {
    const row = {};
    for (const key of keys) row[key] = Array.isArray(columns[key]) ? columns[key][i] : undefined;
    rows.push(row);
  }
  return rows;
}

function filingFromSubmission(row, company) {
  const accession = row.accessionNumber;
  const primary = row.primaryDocument || "";
  return {
    cik: company.cik,
    ticker: company.tickers[0] || "",
    name: company.name,
    accession_number: accession,
    form: row.form,
    filed_at: row.filingDate,
    document_type: row.form,
    url: primary ? documentUrl(company.cik, accession, primary) : completeTextUrl(company.cik, accession),
    primary_document: primary,
    primary_document_description: row.primaryDocDescription || "",
    complete_text_url: completeTextUrl(company.cik, accession),
    index_url: indexHtmlUrl(company.cik, accession),
    report_date: row.reportDate || "",
    acceptance_at: row.acceptanceDateTime || "",
    items: row.items || "",
  };
}

function isCikQuery(query) {
  return /^(?:CIK)?\s*0*[0-9]{1,10}$/i.test(String(query).trim());
}

async function loadTickers() {
  if (tickersCache) return tickersCache;
  const data = await secFetchJson(TICKERS_URL);
  const entries = Object.values(data).map((row) => ({
    cik: padCik(row.cik_str),
    name: row.title || "",
    ticker: row.ticker || "",
  }));
  tickersCache = entries;
  return entries;
}

function companyFromSubmissions(data) {
  const tickers = Array.isArray(data.tickers) ? data.tickers : [];
  return { cik: padCik(data.cik), name: data.name || "", tickers };
}

async function lookupCompany(query) {
  const q = String(query ?? "").trim();
  if (!q) throw new Error("query is required (ticker, CIK, or company name).");
  if (isCikQuery(q)) {
    const data = await secFetchJson(submissionsUrl(q));
    return { companies: [companyFromSubmissions(data)] };
  }
  const entries = await loadTickers();
  const needle = q.toLowerCase();
  const exactTicker = entries.filter((e) => e.ticker.toLowerCase() === needle);
  if (exactTicker.length === 1) return { companies: [{ cik: exactTicker[0].cik, name: exactTicker[0].name, tickers: [exactTicker[0].ticker] }] };
  const grouped = new Map();
  function add(entry, rank) {
    const current = grouped.get(entry.cik);
    if (!current) {
      grouped.set(entry.cik, { cik: entry.cik, name: entry.name, tickers: entry.ticker ? [entry.ticker] : [], rank });
      return;
    }
    if (entry.ticker && !current.tickers.includes(entry.ticker)) current.tickers.push(entry.ticker);
    if (rank < current.rank) current.rank = rank;
  }
  for (const entry of exactTicker) add(entry, 0);
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    const ticker = entry.ticker.toLowerCase();
    if (name === needle) add(entry, 1);
    else if (ticker.startsWith(needle) || name.startsWith(needle)) add(entry, 2);
    else if (name.includes(needle)) add(entry, 3);
  }
  const companies = [...grouped.values()]
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
    .slice(0, 15)
    .map(({ cik, name, tickers }) => ({ cik, name, tickers }));
  return { companies };
}

async function resolveCompany({ cik, ticker }) {
  if (cik) {
    const data = await secFetchJson(submissionsUrl(cik));
    return { company: companyFromSubmissions(data), submissions: data };
  }
  if (ticker) {
    const { companies } = await lookupCompany(ticker);
    if (companies.length === 0) throw new Error(`No company matched ${ticker}.`);
    if (companies.length > 1) {
      throw new Error(`Multiple companies matched ${ticker}. Pass cik. Matches: ${JSON.stringify(companies)}`);
    }
    const data = await secFetchJson(submissionsUrl(companies[0].cik));
    const company = companyFromSubmissions(data);
    if (!company.tickers.length) company.tickers = companies[0].tickers;
    return { company, submissions: data };
  }
  throw new Error("Pass cik or ticker.");
}

function collectSubmissionRows(data) {
  const recent = data?.filings?.recent;
  return recent ? columnArraysToRows(recent) : [];
}

async function loadMoreSubmissionRows(data, rows, wanted) {
  const files = Array.isArray(data?.filings?.files) ? data.filings.files : [];
  for (const file of files) {
    if (rows.length >= wanted) break;
    if (!file?.name) continue;
    const extra = await secFetchJson(`${SUBMISSIONS_BASE}${file.name}`);
    rows.push(...collectSubmissionRows({ filings: { recent: extra } }));
  }
  return rows;
}

function parseFormFilter(form) {
  if (form == null || form === "") return [];
  return String(form)
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

async function listFilings({ cik, ticker, form, limit }) {
  const cap = Math.min(Math.max(Number(limit) || DEFAULT_LIST_LIMIT, 1), MAX_LIST_LIMIT);
  const forms = parseFormFilter(form).map((f) => f.toUpperCase());
  const { company, submissions } = await resolveCompany({ cik, ticker });
  let rows = collectSubmissionRows(submissions);
  const wanted = forms.length ? cap * 4 : cap;
  if (rows.length < wanted) rows = await loadMoreSubmissionRows(submissions, rows, wanted);
  let selected = rows;
  if (forms.length) {
    selected = rows.filter((row) => forms.includes(String(row.form || "").toUpperCase()));
  }
  const filings = selected.slice(0, cap).map((row) => filingFromSubmission(row, company));
  return { company, count: filings.length, filings };
}

function isBinaryDocument(doc) {
  const type = (doc.document_type || "").toUpperCase();
  const name = doc.filename || doc.url || "";
  return BINARY_TYPES.has(type) || BINARY_EXT.test(name);
}

function applyWindow(text, offset, maxChars) {
  const total_chars = text.length;
  const start = Math.min(Math.max(Number(offset) || 0, 0), total_chars);
  const size = Math.min(Math.max(Number(maxChars) || DEFAULT_MAX_CHARS, 1), MAX_MAX_CHARS);
  const full_text = text.slice(start, start + size);
  return {
    total_chars,
    offset: start,
    max_chars: size,
    truncated: start + full_text.length < total_chars,
    full_text,
  };
}

async function getFilingText({ cik, ticker, accession_number, document_type, filename, offset, max_chars }) {
  const accession = normalizeAccession(accession_number);
  const { company } = await resolveCompany({ cik, ticker });
  const indexRes = await secFetch(indexHtmlUrl(company.cik, accession));
  const documents = parseFilingIndex(indexRes.body, company.cik, accession);
  if (documents.length === 0) {
    documents.push({
      document_type: "complete-submission",
      filename: `${accession}.txt`,
      description: "Complete submission text file",
      size: "",
      url: completeTextUrl(company.cik, accession),
    });
  }

  let chosen = null;
  if (filename) {
    const want = String(filename).split("/").pop().toLowerCase();
    chosen = documents.find((d) => (d.filename || "").toLowerCase() === want);
    if (!chosen) throw new Error(`No document named ${filename} in ${accession}. Official documents: ${documents.map((d) => d.filename).join(", ")}`);
  } else if (document_type) {
    const want = String(document_type).trim().toUpperCase();
    const typ = (d) => (d.document_type || "").toUpperCase();
    if (want === "COMPLETE-SUBMISSION" || want === "COMPLETE SUBMISSION" || want === "TEXT") {
      chosen = documents.find((d) => typ(d) === "COMPLETE-SUBMISSION");
    } else {
      chosen = documents.find((d) => typ(d) === want);
    }
    if (!chosen) {
      throw new Error(
        `No document of type ${document_type} in ${accession}. Official document types: ${documents.map((d) => `${d.document_type} (${d.filename})`).join(", ")}`
      );
    }
  } else {
    chosen = documents.find((d) => (d.document_type || "").toUpperCase() === "COMPLETE-SUBMISSION") || documents[0];
  }

  const filingBase = {
    cik: company.cik,
    ticker: company.tickers[0] || "",
    name: company.name,
    accession_number: accession,
    form: "",
    filed_at: "",
    document_type: chosen.document_type,
    url: chosen.url,
    documents,
  };

  if (isBinaryDocument(chosen)) {
    return {
      filing: {
        ...filingBase,
        full_text: "",
        binary: true,
        note: "Binary official document; full_text is not extracted. Use url.",
      },
    };
  }

  const res = await secFetch(chosen.url);
  const windowed = applyWindow(res.body, offset, max_chars);
  return {
    filing: {
      ...filingBase,
      ...windowed,
    },
  };
}

const TOOLS = [
  {
    name: "lookup_company",
    description:
      "Resolve a ticker, CIK, or company name to official SEC company identity (cik, name, tickers) using the SEC company_tickers.json file and, for a CIK, the data.sec.gov submissions API. Call this before listing filings when you have a ticker or name instead of a CIK.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Ticker, CIK (with or without leading zeros), or company name." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "list_filings",
    description:
      "List recent official EDGAR filings for a company from the data.sec.gov submissions API. Filter by form type (for example 10-K, 10-Q, 8-K). Returns Filing records with official document and complete-text URLs, without full_text. Use get_filing_text to read a filing or exhibit.",
    inputSchema: {
      type: "object",
      properties: {
        cik: { type: "string", description: "10-digit or unpadded CIK. Pass cik or ticker." },
        ticker: { type: "string", description: "Ticker symbol. Pass cik or ticker." },
        form: { type: "string", description: "Official form type, or comma-separated types (exact match, case-insensitive)." },
        limit: { type: "integer", description: `Maximum filings to return (default ${DEFAULT_LIST_LIMIT}, max ${MAX_LIST_LIMIT}).` },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_filing_text",
    description:
      "Fetch official full text of one EDGAR filing or a single document/exhibit. Uses the official filing index and Archives document or complete submission .txt URL. Pass document_type (for example EX-99.1) or filename to select an exhibit; otherwise returns the complete submission text. Large documents may be truncated; use offset and the official url to read more.",
    inputSchema: {
      type: "object",
      properties: {
        cik: { type: "string", description: "CIK. Pass cik or ticker." },
        ticker: { type: "string", description: "Ticker. Pass cik or ticker." },
        accession_number: { type: "string", description: "Official accession number, with or without dashes." },
        document_type: { type: "string", description: "Official document type such as 10-K, 8-K, EX-99.1, or complete-submission." },
        filename: { type: "string", description: "Official document filename from the filing index." },
        offset: { type: "integer", description: "Character offset into the official text (default 0)." },
        max_chars: { type: "integer", description: `Maximum characters to return (default ${DEFAULT_MAX_CHARS}, max ${MAX_MAX_CHARS}).` },
      },
      required: ["accession_number"],
      additionalProperties: false,
    },
  },
];

async function callTool(name, args = {}) {
  switch (name) {
    case "lookup_company":
      return lookupCompany(args.query);
    case "list_filings":
      if (!args.cik && !args.ticker) throw new Error("list_filings requires cik or ticker.");
      return listFilings(args);
    case "get_filing_text":
      if (!args.cik && !args.ticker) throw new Error("get_filing_text requires cik or ticker.");
      if (!args.accession_number) throw new Error("get_filing_text requires accession_number.");
      return getFilingText(args);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function result(id, payload) {
  send({ jsonrpc: "2.0", id, result: payload });
}

function rpcError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function toolResult(id, data, isError = false) {
  result(id, {
    content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
    isError,
  });
}

async function handle(message) {
  if (message.jsonrpc !== "2.0" || !message.method) return;
  const { id, method, params } = message;
  const isNotification = id === undefined;
  try {
    if (method === "initialize") {
      const requested = params?.protocolVersion;
      const protocolVersion = PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL;
      result(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      });
      return;
    }
    if (method === "notifications/initialized" || method === "notifications/cancelled") return;
    if (isNotification) return;
    if (method === "ping") {
      result(id, {});
      return;
    }
    if (method === "tools/list") {
      result(id, { tools: TOOLS });
      return;
    }
    if (method === "tools/call") {
      const name = params?.name;
      const args = params?.arguments ?? {};
      try {
        const data = await callTool(name, args);
        toolResult(id, data, false);
      } catch (err) {
        toolResult(id, { error: err.message, status: err.status, url: err.url }, true);
      }
      return;
    }
    rpcError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    if (!isNotification) rpcError(id, -32603, err.message);
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    return;
  }
  handle(message);
});
rl.on("close", () => process.exit(0));
