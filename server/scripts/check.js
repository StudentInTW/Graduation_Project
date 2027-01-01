// Check the provider in server/.env before spending credits:  npm run check
// 1. settings  2. the models this key can use (free, no tokens)  3. one small real call (a few hundred tokens).
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLLM } from '../llm/providers.js';
import { runTask } from '../tasks.js';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);
const llm = createLLM(process.env);
const SET_KEY = 'powershell -ExecutionPolicy Bypass -File scripts\\set-key.ps1';

const HINTS = {
  llm_config: `In the server folder run ${SET_KEY}, or edit server/.env.`,
  llm_auth: `The key was refused: mistyped, revoked, or from another account. Make a new key, then run ${SET_KEY}.`,
  llm_model: 'This key cannot use that model. Pick one from the list in step 2 and put it in LLM_MODEL in server/.env.',
  llm_quota: 'No credit left, or a spend limit was reached. Check the billing page of your provider account.',
  llm_rate_limit: 'Too many requests right now. Wait a minute, then run the check again.',
  llm_unavailable: 'The provider is having trouble. Try again in a few minutes.',
  llm_unreachable: 'Could not reach the provider. Check the internet connection (or proxy / VPN).',
  llm_timeout: 'The model took too long. Try again, or raise LLM_TIMEOUT_MS in server/.env.',
  llm_truncated: 'The answer hit the token limit. Set LLM_EFFORT=low (or lower) in server/.env.',
  llm_bad_request: 'The provider refused the request (message above). If it names a setting, try LLM_JSON_MODE=0 or LLM_EFFORT=off in server/.env.',
};

// Sets the exit code instead of calling process.exit(): on Windows, exiting while a fetch socket
// is still open can trip a libuv assertion (seen with Node 24).
function stop(e) {
  console.log(`   ✗ ${e.message}`);
  if (HINTS[e.code]) console.log(`   → ${HINTS[e.code]}`);
  process.exitCode = 1;
}

// Model lists also hold embedding, speech and image models, and dated snapshots of everything.
const NOT_TEXT = /embed|tts|whisper|transcri|audio|realtime|image|dall-e|moderation|search|sora|davinci|babbage|computer-use|codex|deep-research|aqa/i;
const DATED = /-(\d{4}-\d{2}-\d{2}|\d{8}|\d{4})$/;
const bare = (id) => id.replace(/^models\//, '');
function columns(ids) {
  const lines = [''];
  for (const id of ids) {
    if (lines.at(-1).length + id.length > 84) lines.push('');
    lines[lines.length - 1] += `${id}   `;
  }
  return lines.map((l) => `     ${l.trimEnd()}`).join('\n');
}

async function main() {
  console.log(`Provider: ${llm.provider} · model: ${llm.model}`);
  if (llm.provider === 'mock') {
    console.log(`Mock mode: canned answers, no key, nothing to check.\nTo use a real model, in the server folder run: ${SET_KEY}`);
    return;
  }

  console.log('\n1/3 Settings in server/.env');
  console.log(llm.ready ? '   ✓ provider, model and key are filled in (the key is not shown)' : `   ! ${llm.problem}`);

  console.log('\n2/3 Models this key can use (free, no tokens)');
  let models = null;
  try {
    models = await llm.listModels();
  } catch (e) {
    if (['llm_config', 'llm_auth', 'llm_unreachable'].includes(e.code)) return stop(e);
    console.log(`   ! Could not list models (${e.message}). Going on.`);
  }
  if (models) {
    const want = llm.ready ? bare(llm.model) : '';
    if (want && models.some((id) => bare(id) === want)) console.log(`   ✓ ${want} is available to this key`);
    else {
      const text = models.map(bare).filter((id) => !NOT_TEXT.test(id)).sort();
      const undated = text.filter((id) => !DATED.test(id));
      const shown = undated.length ? undated : text;
      console.log(`   ✗ ${want ? `"${want}" is not in this key's list.` : 'No model chosen yet.'} Text models this key can use:`);
      console.log(columns(shown.slice(0, 40)) + (shown.length > 40 ? `\n     … and ${shown.length - 40} more` : ''));
      console.log('   Names with "mini" are cheap and good enough here; "nano" is cheaper but weaker.');
      console.log('   → Put one in server/.env as LLM_MODEL=<id> (open it with: notepad .env), then run npm run check again.');
      if (llm.provider !== 'openai-compatible' || !want) return void (process.exitCode = 1);
      console.log('   (Compatible services do not always list every model, so trying it anyway.)');
    }
  }
  if (!llm.ready) return stop({ code: 'llm_config', message: llm.problem });

  console.log('\n3/3 One small real call (a few hundred tokens)');
  const t0 = performance.now();
  let used = null;
  try {
    const input = { text: 'serendipity', context: 'Finding that old letter in a used book was pure serendipity.', language: 'en' };
    const out = await runTask(llm, 'explain', input, { onUsage: (u) => (used = u) });
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    console.log(`   ✓ answered in ${secs} s · ${used ? `${used.input} input + ${used.output} output tokens` : 'no token count reported'}`);
    console.log(`   "serendipity" → ${out.headline || out.body.slice(0, 120)}`);
    if (out._degraded) console.log('   ! The reply was not JSON, so the panel will show plain text. Try LLM_JSON_MODE=1 in server/.env.');
  } catch (e) {
    return stop(e);
  }
  console.log('\nReady. Next: npm run eval (12 calls; prints the tokens it used), then npm start.');
}

await main();
