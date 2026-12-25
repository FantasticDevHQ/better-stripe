import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

function pct(covered, total) {
  if (total === 0) return 100;
  return Math.round((covered / total) * 10000) / 100;
}

function summarizeFile(entry) {
  const s = entry.s ?? {};
  const f = entry.f ?? {};
  const b = entry.b ?? {};
  const statementMap = entry.statementMap ?? {};

  const lineHits = new Map();
  for (const [id, count] of Object.entries(s)) {
    const line = statementMap[id]?.start?.line;
    if (line !== undefined) {
      lineHits.set(line, (lineHits.get(line) ?? 0) + count);
    }
  }

  const sVals = Object.values(s);
  const fVals = Object.values(f);
  const bVals = Object.values(b).flat();
  const lVals = [...lineHits.values()];

  const metric = (vals) => {
    const total = vals.length;
    const covered = vals.filter((v) => v > 0).length;
    return { total, covered, skipped: 0, pct: pct(covered, total) };
  };

  return {
    lines: metric(lVals),
    functions: metric(fVals),
    statements: metric(sVals),
    branches: metric(bVals),
  };
}

function mergeEntry(target, incoming) {
  for (const [id, count] of Object.entries(incoming.s ?? {})) {
    target.s[id] = (target.s[id] ?? 0) + count;
  }
  for (const [id, count] of Object.entries(incoming.f ?? {})) {
    target.f[id] = (target.f[id] ?? 0) + count;
  }
  for (const [id, counts] of Object.entries(incoming.b ?? {})) {
    const prev = target.b[id] ?? counts.map(() => 0);
    target.b[id] = counts.map((c, idx) => (prev[idx] ?? 0) + c);
  }
}

function collectJsonFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectJsonFiles(full));
    else if (entry.name.endsWith(".json")) out.push(full);
  }
  return out.sort();
}

const [
  shardsDirArg = "coverage-shards",
  outputArg = "coverage/coverage-summary.json",
] = process.argv.slice(2);
const shardsDir = resolve(shardsDirArg);
const outputPath = resolve(outputArg);

const files = collectJsonFiles(shardsDir);
if (files.length === 0) {
  throw new Error(`No shard coverage JSON files found under ${shardsDir}`);
}

const merged = new Map();
for (const file of files) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  for (const [sourcePath, entry] of Object.entries(data)) {
    if (!merged.has(sourcePath)) {
      merged.set(sourcePath, structuredClone(entry));
    } else {
      mergeEntry(merged.get(sourcePath), entry);
    }
  }
}

const totals = {
  lines: { total: 0, covered: 0, skipped: 0, pct: 100 },
  statements: { total: 0, covered: 0, skipped: 0, pct: 100 },
  functions: { total: 0, covered: 0, skipped: 0, pct: 100 },
  branches: { total: 0, covered: 0, skipped: 0, pct: 100 },
};

const summary = { total: totals };
for (const [sourcePath, entry] of [...merged.entries()].sort(([a], [b]) =>
  a.localeCompare(b),
)) {
  const fileSummary = summarizeFile(entry);
  summary[sourcePath] = fileSummary;
  for (const key of ["lines", "statements", "functions", "branches"]) {
    totals[key].total += fileSummary[key].total;
    totals[key].covered += fileSummary[key].covered;
  }
}

for (const key of ["lines", "statements", "functions", "branches"]) {
  totals[key].pct = pct(totals[key].covered, totals[key].total);
}

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${JSON.stringify(summary, null, 2)}\n`);
console.log(
  `Merged ${files.length} coverage shards (${merged.size} files): lines=${totals.lines.pct}% functions=${totals.functions.pct}%`,
);
