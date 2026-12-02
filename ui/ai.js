// AI race engineer: builds the prompt from the two laps and calls Claude or OpenAI
// from the browser with the user's own API key. The SDKs load only when used.

export const DEFAULT_MODEL = 'claude-opus-5-5';
const STORE = 'brakelab.ai';

// Models that support server-side refusal fallbacks (beta). Other models run without them.
const FALLBACK_MODELS = ['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5'];

export function settings() {
  const s = JSON.parse(localStorage.getItem(STORE) || '{}');
  return { provider: s.provider || 'anthropic', model: s.model || DEFAULT_MODEL, key: { anthropic: '', openai: '', ...s.key } };
}
export function saveSettings(s) { localStorage.setItem(STORE, JSON.stringify(s)); }

export const SYSTEM_PROMPT = `You are a race engineer for an F1 25 sim racer.
The driver uses a Moza R9 wheel base with a load cell brake pedal, brakes manually and drives with no ABS, so lockups are possible and brake modulation matters.
You get two laps of the same session as a table sampled every 10 m of lap distance: the lap under review and a reference lap.
Focus on braking zones: brake point (the distance where brake first rises), peak brake pressure, how fast and how smoothly the brake is released (trail braking), minimum corner speed, and throttle pickup / exit speed.
Use the delta column (lap time minus reference time at that distance; positive means the lap is slower) to find where time is lost or gained.
Name corners by lap distance in metres, because the track name may not be known.
Base every statement on the numbers in the table. If the data cannot show something, say so. Be concise and concrete; the driver reads this between runs.`;

const fmtTime = ms => `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`;

// One row every 10 m with both laps side by side.
export function buildPrompt({ lap, ref }, question) {
  if (!lap || !ref) return '';
  const at = (L, key, x) => {
    let lo = 0, hi = L.n - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (L.d[m] <= x) lo = m; else hi = m - 1; }
    return L[key][lo];
  };
  const end = Math.min(lap.d[lap.n - 1], ref.d[ref.n - 1]);
  const rows = ['d_m,speed_lap,speed_ref,thr_lap,thr_ref,brk_lap,brk_ref,steer_lap,steer_ref,gear_lap,gear_ref,delta_s'];
  for (let x = 0; x <= end; x += 10) {
    const p = k => Math.round(at(lap, k, x) * 100), q = k => Math.round(at(ref, k, x) * 100);
    rows.push([x, Math.round(at(lap, 'speed', x)), Math.round(at(ref, 'speed', x)), p('throttle'), q('throttle'), p('brake'), q('brake'),
      p('steer'), q('steer'), at(lap, 'gear', x), at(ref, 'gear', x), at(lap, 'delta', x).toFixed(3)].join(','));
  }
  const e = lap.entry, r = ref.entry;
  return `Lap under review: lap ${e.lap}, ${fmtTime(e.ms)}${e.invalid ? ' (invalid lap)' : ''}.
Reference: lap ${r.lap}, ${fmtTime(r.ms)}${r.best ? ' (best valid lap)' : ''}.
Gap: ${((e.ms - r.ms) / 1000).toFixed(3)} s. Lap length about ${Math.round(end)} m.
Throttle, brake and steer are in percent (steer: negative = left).

${rows.join('\n')}

Question: ${question}`;
}

async function anthropic(key) {
  const { default: Anthropic } = await import('https://esm.sh/@anthropic-ai/sdk');
  return new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
}
async function openai(key) {
  const { default: OpenAI } = await import('https://esm.sh/openai');
  return new OpenAI({ apiKey: key, dangerouslyAllowBrowser: true });
}

export async function listModels(provider, key) {
  const client = provider === 'anthropic' ? await anthropic(key) : await openai(key);
  const ids = [];
  for await (const m of client.models.list()) ids.push(m.id);
  return ids.sort();
}

export async function ask({ provider, model, key, system, prompt, onText }) {
  if (provider === 'openai') {
    const client = await openai(key);
    const stream = await client.chat.completions.create({
      model, stream: true, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
    });
    for await (const chunk of stream) onText(chunk.choices[0]?.delta?.content || '');
    return;
  }
  const client = await anthropic(key);
  const params = { model, max_tokens: 16000, system, messages: [{ role: 'user', content: prompt }] };
  const stream = FALLBACK_MODELS.includes(model)
    ? client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
    : client.messages.stream(params);
  stream.on('text', onText);
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('The model declined this request.');
  if (msg.stop_reason === 'max_tokens') onText('\n\n[The answer stopped at the token limit.]');
}
