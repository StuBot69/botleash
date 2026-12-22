// Every environment read for the playground, in one place.
import { existsSync, globSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const found = ['Library/Caches/camoufox/browsers/official/*/Camoufox.app/Contents/MacOS/camoufox', '.cache/camoufox/browsers/official/*/camoufox', '.cache/camoufox/camoufox-bin']
  .flatMap((p) => globSync(`${homedir()}/${p}`)).find((p) => existsSync(p));
const keep = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'DISPLAY', 'PLAYWRIGHT_BROWSERS_PATH', 'CAMOUFOX_EXECUTABLE', 'CAMOUFOX_CACHE_DIR'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
if (!keep.CAMOUFOX_EXECUTABLE && found) keep.CAMOUFOX_EXECUTABLE = found;
// playground/.env holds the AI keys. Read here and handed only to the meter: it never joins the real environment.
const own = fileURLToPath(new URL('./.env', import.meta.url));
const E = { ...(existsSync(own) ? parseEnv(readFileSync(own, 'utf8')) : {}), ...process.env };
const usd = (name, normal) => { if (!E[name]) return normal; const v = Number(E[name]); if (!(v >= 0)) throw new Error(`${name} must be a number of dollars`); return v; };
const OSS = { reasoning_effort: 'low' };
const providers = [
  // Groq's free tier takes about 8,000 tokens a minute, so bigger pages skip it. Counted at its paid price, to be safe.
  E.PLAYGROUND_GROQ_KEY && { name: 'groq', url: 'https://api.groq.com/openai/v1/chat/completions', key: E.PLAYGROUND_GROQ_KEY, model: 'openai/gpt-oss-120b', price: [0.15, 0.75], largest: Number(E.PLAYGROUND_GROQ_LARGEST || 7500), extra: OSS },
  // max_price is a hard ceiling at OpenRouter's end, and the price we count until it reports the real cost.
  E.PLAYGROUND_OPENROUTER_KEY && { name: 'openrouter', url: 'https://openrouter.ai/api/v1/chat/completions', key: E.PLAYGROUND_OPENROUTER_KEY, model: 'openai/gpt-oss-120b', price: [0.15, 0.75], extra: { ...OSS, provider: { sort: 'price', max_price: { prompt: 0.15, completion: 0.75 } } } },
  // Any other OpenAI-style server, such as one on your own network. For testing.
  E.PLAYGROUND_AI_URL && { name: 'own', url: E.PLAYGROUND_AI_URL, key: E.PLAYGROUND_AI_KEY, model: E.PLAYGROUND_AI_MODEL || 'default', price: [0, 0], extra: JSON.parse(E.PLAYGROUND_AI_EXTRA || '{}') },
].filter(Boolean);
const fastbrowse = E.PLAYGROUND_FASTBROWSE || `${homedir()}/Projects/fastbrowse`;
const python = E.PLAYGROUND_PYTHON || `${fastbrowse}/.venv/bin/python`;
const dataDir = E.PLAYGROUND_DATA_DIR || fileURLToPath(new URL('./data', import.meta.url));
const here = (f) => join(dataDir, f);
const n = Number(process.env.PLAYGROUND_BROWSER_PORT || 9411);
export const settings = {
  port: Number(process.env.PLAYGROUND_PORT || 8300),
  host: process.env.PLAYGROUND_HOST || '127.0.0.1',
  browserPorts: [n, n + 1],
  trustProxy: process.env.PLAYGROUND_TRUST_PROXY === '1', // only behind a proxy that sets X-Real-IP itself
  dataFile: here('book.json'),
  env: keep,
  race: existsSync(`${fastbrowse}/page_memory.py`) && existsSync(python) ? {
    fastbrowse, python, providers, file: here('race.json'), spendFile: here('spending.json'), offFile: here('ai-off'), off: E.PLAYGROUND_AI === 'off',
    caps: { dayUsd: usd('PLAYGROUND_AI_DAY_USD', 0.5), totalUsd: usd('PLAYGROUND_AI_TOTAL_USD', 8) },
  } : null,
};
