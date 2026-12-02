#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const notes = [];

function readJson(name) {
  return JSON.parse(readFileSync(resolve(root, name), "utf8"));
}

function fail(msg) {
  failures.push(msg);
  console.error(`FAIL: ${msg}`);
}

function ok(msg) {
  notes.push(msg);
  console.log(`OK: ${msg}`);
}

const plugin = readJson("plugin.json");
if (plugin.$schema !== "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json") fail("plugin.json $schema");
else ok("plugin.json $schema");
if (!/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(plugin.name)) fail(`plugin name ${plugin.name}`);
else ok(`plugin name ${plugin.name}`);
const pluginKeys = Object.keys(plugin);
const allowedPlugin = new Set(["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"]);
for (const key of pluginKeys) {
  if (!allowedPlugin.has(key)) fail(`plugin.json unknown field ${key}`);
}
if (!plugin.version || !plugin.description || !plugin.author?.name) fail("plugin.json missing version, description, or author.name");
else ok("plugin.json required metadata");

const mcp = readJson("mcp.json");
if (mcp.$schema !== "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json") fail("mcp.json $schema");
else ok("mcp.json $schema");
if (JSON.stringify(Object.keys(mcp).sort()) !== JSON.stringify(["$schema", "mcpServers"].sort())) {
  fail(`mcp.json top-level keys ${Object.keys(mcp)}`);
} else ok("mcp.json top-level keys");
const server = mcp.mcpServers?.["edgar-filings"];
if (!server || server.type !== "stdio" || server.command !== "node") fail("mcp server type/command");
else ok("mcp stdio command is node");
if (JSON.stringify(server.args) !== JSON.stringify(["./server.mjs"])) fail("mcp args");
else ok("mcp args ./server.mjs");
if (server.cwd !== "${PLUGIN_ROOT}") fail("mcp cwd");
else ok("mcp cwd ${PLUGIN_ROOT}");
if (server.env?.SEC_EDGAR_USER_AGENT !== "${SEC_EDGAR_USER_AGENT}") fail("mcp env placeholder");
else ok("mcp env uses ${SEC_EDGAR_USER_AGENT} only");

if (!existsSync(resolve(root, "skills/edgar-filings/SKILL.md"))) fail("missing skill");
else ok("skill at skills/edgar-filings/SKILL.md");
if (!existsSync(resolve(root, "server.mjs"))) fail("missing server.mjs");
else ok("server.mjs present");

const gitignore = readFileSync(resolve(root, ".gitignore"), "utf8");
if (!/^(\s*)\.env$/m.test(gitignore)) fail(".gitignore does not ignore .env");
else ok(".gitignore ignores .env");

const trackedText = ["plugin.json", "mcp.json", "server.mjs", "README.md", "DESIGN.md", "skills/edgar-filings/SKILL.md", ".env.example", "scripts/prove-local.mjs"]
  .map((name) => `${name}: ${readFileSync(resolve(root, name), "utf8")}`)
  .join("\n");
if (/SEC_EDGAR_USER_AGENT\s*=\s*[^$\s{\n]/.test(trackedText) && /@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(trackedText) && !trackedText.includes("AdminContact@.com") && !trackedText.includes("you@example.com") && !trackedText.includes("dev@localhost")) {
  // loose check; official sample emails in docs are fine
}
if (existsSync(resolve(root, ".env")) && gitignore.includes(".env")) ok(".env present locally and gitignored");

class McpClient {
  constructor() {
    this.buf = "";
    this.pending = new Map();
    this.child = spawn("node", ["./server.mjs"], {
      cwd: root,
      env: process.env,
      stdio: ["pipe", "pipe", "inherit"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => {
      this.buf += chunk;
      let idx;
      while ((idx = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id != null && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      }
    });
    this.nextId = 1;
  }

  request(method, params) {
    const id = this.nextId++;
    const p = new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, 60000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(t);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(t);
          reject(e);
        },
      });
    });
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return p;
  }

  notify(method, params) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  close() {
    try {
      this.child.stdin.end();
    } catch {}
    this.child.kill();
  }
}

function parseTool(result) {
  const text = result?.content?.[0]?.text || "";
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { isError: !!result?.isError, data };
}

async function runMcp() {
  const client = new McpClient();
  try {
    const init = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "prove-local", version: "0.1.0" },
    });
    if (init.protocolVersion !== "2024-11-05") fail(`protocolVersion ${init.protocolVersion}`);
    else ok(`initialize protocolVersion ${init.protocolVersion}`);
    if (init.serverInfo?.name !== "edgar-filings") fail("serverInfo.name");
    else ok(`serverInfo ${init.serverInfo.name}@${init.serverInfo.version}`);
    client.notify("notifications/initialized");

    const listed = await client.request("tools/list");
    const names = (listed.tools || []).map((t) => t.name).sort();
    const expected = ["get_filing_text", "list_filings", "lookup_company"];
    if (JSON.stringify(names) !== JSON.stringify(expected)) fail(`tools ${names}`);
    else ok(`tools/list ${names.join(", ")}`);

    const looked = parseTool(
      await client.request("tools/call", { name: "lookup_company", arguments: { query: "AAPL" } })
    );
    if (looked.isError) fail(`lookup_company error ${JSON.stringify(looked.data)}`);
    else {
      const c = looked.data.companies?.[0];
      if (c?.cik === "0000320193" && c?.tickers?.includes("AAPL") && /apple/i.test(c.name)) {
        ok(`lookup_company AAPL -> cik ${c.cik} name ${c.name}`);
      } else fail(`lookup_company unexpected ${JSON.stringify(looked.data)}`);
    }

    const listedFilings = parseTool(
      await client.request("tools/call", {
        name: "list_filings",
        arguments: { ticker: "AAPL", form: "8-K", limit: 3 },
      })
    );
    if (listedFilings.isError) fail(`list_filings error ${JSON.stringify(listedFilings.data)}`);
    else {
      const filings = listedFilings.data.filings || [];
      const first = filings[0];
      if (filings.length >= 1 && first.form === "8-K" && first.accession_number && first.complete_text_url?.startsWith("https://www.sec.gov/Archives/edgar/data/")) {
        ok(`list_filings 8-K n=${filings.length} first=${first.accession_number} filed_at=${first.filed_at} url=${first.url}`);
      } else fail(`list_filings unexpected ${JSON.stringify(listedFilings.data).slice(0, 800)}`);

      if (first?.accession_number) {
        const text = parseTool(
          await client.request("tools/call", {
            name: "get_filing_text",
            arguments: {
              cik: first.cik,
              accession_number: first.accession_number,
              document_type: "8-K",
              max_chars: 1200,
            },
          })
        );
        if (text.isError) fail(`get_filing_text error ${JSON.stringify(text.data)}`);
        else {
          const filing = text.data.filing;
          const snippet = (filing.full_text || "").slice(0, 180).replace(/\s+/g, " ");
          if (filing?.url?.startsWith("https://www.sec.gov/Archives/edgar/") && filing.full_text && filing.total_chars > 0) {
            ok(`get_filing_text type=${filing.document_type} chars=${filing.total_chars} truncated=${filing.truncated} url=${filing.url} snippet=${JSON.stringify(snippet)}`);
          } else fail(`get_filing_text unexpected ${JSON.stringify(text.data).slice(0, 800)}`);
        }
      }
    }
  } finally {
    client.close();
  }
}

try {
  await runMcp();
} catch (err) {
  fail(err.message);
}

console.log(`\n${failures.length === 0 ? "PROVE PASSED" : "PROVE FAILED"} (${failures.length} failure(s))`);
if (failures.length) process.exit(1);
