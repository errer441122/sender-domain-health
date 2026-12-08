// Executes the workflow's exact DNS Lookups, Rules, Compare With Last Run,
// and Build Digest and Alert nodes against live public DNS (dns.google)
// and diffs the result against the 2026-11-21 baseline snapshot.
//
// Usage:
//   node scripts/check-own-domains.mjs           # live check + diff against baseline
//   node scripts/check-own-domains.mjs --write   # also writes data/own-domains-YYYY-MM-DD.json
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const WRITE = process.argv.includes("--write");

const wf = JSON.parse(readFileSync(resolve(ROOT, "workflows/sender-domain-health.n8n.json"), "utf8"));
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const node = (prefix, ...args) =>
  new AsyncFunction(...args, wf.nodes.find((n) => n.name.startsWith(prefix)).parameters.jsCode);

const lookupsFn = node("DNS Lookups", "$json");
const rulesFn = node("Rules:", "$json");
const compareFn = node("Compare With Last Run", "$input", "$getWorkflowStaticData");
const reportFn = node("Build Digest and Alert", "$input");

const baseline = JSON.parse(readFileSync(resolve(ROOT, "data/own-domains-2026-11-21.json"), "utf8"));
const targets = [
  { domain: "negozio-online.org", label: "the author's root domain (mailboxes)", dkim_selectors: [] },
  { domain: "send.negozio-online.org", label: "the author's marketing sending subdomain, delegated to the email tool", dkim_selectors: ["s1", "s2"] },
  { domain: "mionegozio.com", label: "someone else's parked domain: the trap from the field notes", dkim_selectors: [] },
];

const helpers = {
  httpRequest: async ({ url, headers = {}, timeout = 10000 }) => {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.json();
  },
};

// Seed Compare With Last Run state from the 2026-11-21 baseline
const memory = {};
await compareFn(
  { all: () => baseline.map((json) => ({ json })) },
  () => memory
);

// Run live DNS lookups + Rules
const current = [];
for (const t of targets) {
  const raw = (await lookupsFn.call({ helpers }, t)).json;
  const verdict = (await rulesFn.call({}, raw)).json;
  current.push(verdict);
}

const compared = await compareFn(
  { all: () => current.map((json) => ({ json })) },
  () => memory
);
const report = (await reportFn({ all: () => compared }))[0].json;

console.log("=== Live DNS Check vs 2026-11-21 Baseline ===");
for (let i = 0; i < compared.length; i++) {
  const prev = baseline[i];
  const cur = compared[i].json;
  const codes = cur.findings.map((f) => `${f.level}:${f.code}`).join(", ") || "none";
  console.log(
    `- ${cur.domain}\n` +
    `    before: ${prev.status} (${prev.dmarc_stage}) | dmarc="${prev.dmarc}"\n` +
    `    after : ${cur.status} (${cur.dmarc_stage}) | dmarc="${cur.dmarc}" | change=${cur.change}\n` +
    `    findings: ${codes}`
  );
}

console.log("\n=== Digest ===\n" + report.digest);
if (report.needs_alert) {
  console.log("\n=== Alert ===\n" + report.alert);
} else {
  console.log("\n=== Alert ===\n(none — no worsening or record edit requiring alert)");
}

if (WRITE) {
  const today = new Date().toISOString().slice(0, 10);
  const outPath = resolve(ROOT, `data/own-domains-${today}.json`);
  writeFileSync(outPath, JSON.stringify(current, null, 2) + "\n", "utf8");
  console.log(`\nWrote snapshot -> data/own-domains-${today}.json`);
}
