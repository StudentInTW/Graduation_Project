// Regression check for the configured provider and model:  npm run eval
// Run it before and after switching LLM_PROVIDER / LLM_MODEL and compare the tables.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLLM } from '../llm/providers.js';
import { runTask } from '../tasks.js';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const samples = JSON.parse(readFileSync(new URL('./samples.json', import.meta.url), 'utf8'));
const llm = createLLM(process.env);
console.log(`Provider: ${llm.provider} · model: ${llm.model}\n`);
if (!llm.ready) {
  console.error(`✗ ${llm.problem}. Edit server/.env first.`);
  process.exit(1);
}

const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => !x));

function check(sample, out) {
  const fails = [];
  if (out._degraded) fails.push('reply was not valid JSON');
  for (const [key, want] of Object.entries(sample.expect || {})) {
    if (key === 'nonEmpty') want.filter((f) => isEmpty(out[f])).forEach((f) => fails.push(`${f} is empty`));
    else if (out[key] !== want) fails.push(`${key}=${JSON.stringify(out[key])}, expected ${JSON.stringify(want)}`);
  }
  return fails;
}

const rows = [];
const times = [];
for (const sample of samples) {
  const t0 = performance.now();
  let fails;
  try {
    fails = check(sample, await runTask(llm, sample.task, sample.input));
  } catch (e) {
    fails = [`${e.code || 'error'}: ${e.message}`];
  }
  const ms = Math.round(performance.now() - t0);
  times.push(ms);
  rows.push({ sample: sample.id, task: sample.task, ms, result: fails.length ? `FAIL — ${fails.join('; ')}` : 'ok' });
}

console.table(rows);
times.sort((a, b) => a - b);
const pct = (q) => times[Math.min(times.length - 1, Math.floor(q * times.length))];
const failed = rows.filter((r) => r.result !== 'ok').length;
console.log(`\n${rows.length - failed}/${rows.length} passed · latency p50 ${pct(0.5)} ms · p90 ${pct(0.9)} ms`);
process.exit(failed ? 1 : 0);
