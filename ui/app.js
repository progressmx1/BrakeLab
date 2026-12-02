import { buildPrompt, SYSTEM_PROMPT, settings, saveSettings, listModels, ask, DEFAULT_MODEL } from './ai.js';

const LAPS = '/data/laps/';
const C = { lap: '#338ced', ref: '#e76624', ink: '#efefef', ink2: '#9c9c9c', grid: '#303030', axis: '#474747',
  gain: '#338ced', loss: '#eb6263', mid: '#383838' };
const $ = id => document.getElementById(id);
const state = { entries: [], lap: null, ref: null, cur: null, range: null, drag: null, mapMode: 'delta' };
const cache = {};

// ---------- data ----------

// python -m http.server gives an HTML directory listing. Find the index files,
// then read each one: file,lap,time_ms,invalid.
async function listLaps() {
  const html = await (await fetch(LAPS)).text();
  const indexes = [...html.matchAll(/href="([^"]+_index\.csv)"/g)].map(m => decodeURIComponent(m[1])).sort();
  const out = [];
  for (const idx of indexes) {
    const rec = idx.replace('_index.csv', '');
    const lines = (await (await fetch(LAPS + idx)).text()).trim().split('\n').slice(1);
    const rows = lines.map(l => l.trim().split(',')).map(([file, lap, ms, inv]) => ({ rec, file, lap: +lap, ms: +ms, invalid: inv === '1' }));
    const best = Math.min(...rows.filter(r => !r.invalid).map(r => r.ms));
    rows.forEach(r => { r.best = r.ms === best; out.push(r); });
  }
  return out;
}

// Load one lap as arrays. Time per sample is not in the CSV yet, so integrate
// dt = ds / v and scale the sum to the official lap time.
async function loadLap(entry) {
  if (cache[entry.file]) return cache[entry.file];
  const [head, ...lines] = (await (await fetch(LAPS + entry.file)).text()).trim().split('\n');
  const cols = head.trim().split(',');
  const L = Object.fromEntries(cols.map(c => [c, new Float64Array(lines.length)]));
  lines.forEach((l, i) => l.split(',').forEach((v, j) => { L[cols[j]][i] = +v; }));
  const d = L.lap_distance, n = d.length, t = new Float64Array(n);
  for (let i = 1; i < n; i++) t[i] = t[i - 1] + (d[i] - d[i - 1]) / (Math.max((L.speed[i] + L.speed[i - 1]) / 2, 1) / 3.6);
  const k = entry.ms / 1000 / t[n - 1];
  for (let i = 0; i < n; i++) t[i] *= k;
  return cache[entry.file] = { ...L, d, t, n, entry };
}

// Index of the last sample with distance <= x.
function idxAt(L, x) {
  let lo = 0, hi = L.n - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (L.d[m] <= x) lo = m; else hi = m - 1; }
  return lo;
}
function valAt(L, key, x) {
  const i = idxAt(L, x), j = Math.min(i + 1, L.n - 1);
  if (i === j || key === 'gear') return L[key][i];
  const f = Math.min(Math.max((x - L.d[i]) / (L.d[j] - L.d[i]), 0), 1);
  return L[key][i] + f * (L[key][j] - L[key][i]);
}

// Delta = lap time minus reference time at the same distance. Positive = lap is slower.
function computeDelta(lap, ref) {
  const delta = new Float64Array(lap.n);
  for (let i = 0; i < lap.n; i++) delta[i] = lap.t[i] - valAt(ref, 't', lap.d[i]);
  lap.delta = delta;
}

// ---------- formatting ----------

const fmtTime = ms => `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`;
const fmtGap = s => `${s >= 0 ? '+' : '−'}${Math.abs(s).toFixed(3)}`;
const label = e => `${e.rec.slice(6, 16)} · lap ${e.lap} · ${fmtTime(e.ms)}${e.invalid ? ' · invalid' : ''}${e.best ? ' · best' : ''}`;

// ---------- tiles ----------

function share(L, test) { let s = 0; for (let i = 1; i < L.n; i++) if (test(i)) s += L.d[i] - L.d[i - 1]; return 100 * s / L.d[L.n - 1]; }
function maxOf(a) { let m = -Infinity; for (const v of a) m = Math.max(m, v); return m; }

function drawTiles() {
  const { lap, ref } = state;
  const gap = (lap.entry.ms - ref.entry.ms) / 1000;
  const thr = L => share(L, i => L.throttle[i] > 0.98), brk = L => share(L, i => L.brake[i] > 0.05);
  const tiles = [
    ['Lap time', fmtTime(lap.entry.ms), lap.entry.invalid ? 'invalid lap' : `lap ${lap.entry.lap}`],
    ['Reference', fmtTime(ref.entry.ms), `lap ${ref.entry.lap}${ref.entry.best ? ' · best' : ''}`],
    ['Gap to reference', `<span style="color:${gap > 0 ? C.loss : gap < 0 ? '#53c556' : C.ink}">${fmtGap(gap)} s</span>`, gap > 0 ? 'slower' : gap < 0 ? 'faster' : 'same lap'],
    ['Top speed', `${maxOf(lap.speed).toFixed(0)} km/h`, `ref ${maxOf(ref.speed).toFixed(0)} km/h`],
    ['Full throttle', `${thr(lap).toFixed(1)} %`, `ref ${thr(ref).toFixed(1)} % of distance`],
    ['On the brake', `${brk(lap).toFixed(1)} %`, `ref ${brk(ref).toFixed(1)} % of distance`],
  ];
  $('tiles').innerHTML = tiles.map(([k, v, s]) => `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`).join('');
}

// ---------- canvas helpers ----------

function setup(canvas) {
  const dpr = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, f) => { const A = hex(a), B = hex(b); return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * f)).join(',')})`; };
const ramp = (stops, f) => { f = Math.min(Math.max(f, 0), 1) * (stops.length - 1); const i = Math.min(Math.floor(f), stops.length - 2); return mix(stops[i], stops[i + 1], f - i); };
const SPEED_RAMP = ['#0e3d7e', '#1b64be', '#338ced', '#84b9f3', '#cce3fd'];

// ---------- map ----------

let mapXf = null;

function mapColour(lap, i, vmin, vmax) {
  if (state.mapMode === 'brake') return mix('#474747', C.loss, lap.brake[i]);
  if (state.mapMode === 'speed') return ramp(SPEED_RAMP, (lap.speed[i] - vmin) / (vmax - vmin));
  // Rate of time gain/loss over the last ~25 m, in seconds per 100 m.
  const j = idxAt(lap, lap.d[i] - 25);
  const rate = (lap.delta[i] - lap.delta[j]) / Math.max(lap.d[i] - lap.d[j], 1) * 100;
  const f = Math.min(Math.abs(rate) / 0.08, 1);
  return mix(C.mid, rate > 0 ? C.loss : C.gain, f);
}

function drawMap() {
  const { lap, ref } = state;
  const { ctx, w, h } = setup($('map'));
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < lap.n; i++) { minX = Math.min(minX, lap.x[i]); maxX = Math.max(maxX, lap.x[i]); minZ = Math.min(minZ, lap.z[i]); maxZ = Math.max(maxZ, lap.z[i]); }
  const pad = 24, s = Math.min((w - 2 * pad) / (maxX - minX), (h - 2 * pad) / (maxZ - minZ));
  const ox = (w - s * (maxX - minX)) / 2, oy = (h - s * (maxZ - minZ)) / 2;
  // X to the right, Z down. With Z up, the clockwise tracks were drawn as mirror images.
  const px = x => ox + s * (x - minX), py = z => oy + s * (z - minZ);
  mapXf = { px, py };

  // Track base.
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = '#2a2a2a'; ctx.lineWidth = 12;
  ctx.beginPath(); for (let i = 0; i < lap.n; i += 3) ctx[i ? 'lineTo' : 'moveTo'](px(lap.x[i]), py(lap.z[i])); ctx.stroke();

  const vmin = Math.min(...lap.speed), vmax = maxOf(lap.speed);
  const [r0, r1] = state.range || [-Infinity, Infinity];
  ctx.lineWidth = 5;
  for (let i = 2; i < lap.n; i += 2) {
    ctx.globalAlpha = lap.d[i] >= r0 && lap.d[i] <= r1 ? 1 : 0.2;
    ctx.strokeStyle = mapColour(lap, i, vmin, vmax);
    ctx.beginPath(); ctx.moveTo(px(lap.x[i - 2]), py(lap.z[i - 2])); ctx.lineTo(px(lap.x[i]), py(lap.z[i])); ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Start/finish line.
  ctx.fillStyle = C.ink; ctx.beginPath(); ctx.arc(px(lap.x[0]), py(lap.z[0]), 5, 0, 7); ctx.fill();
  ctx.font = '11px system-ui'; ctx.fillStyle = C.ink2; ctx.fillText('Start', px(lap.x[0]) + 8, py(lap.z[0]) + 4);

  // Cursor: both cars at the same lap distance.
  if (state.cur != null) {
    for (const [L, col] of [[ref, C.ref], [lap, C.lap]]) {
      ctx.fillStyle = col; ctx.strokeStyle = '#191919'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(px(valAt(L, 'x', state.cur)), py(valAt(L, 'z', state.cur)), 6, 0, 7); ctx.fill(); ctx.stroke();
    }
  }

  const legends = {
    delta: `<span>Gaining</span><i class="ramp" style="background:linear-gradient(90deg,${C.gain},${C.mid},${C.loss})"></i><span>Losing time vs reference</span>`,
    brake: `<span>Brake 0 %</span><i class="ramp" style="background:linear-gradient(90deg,#474747,${C.loss})"></i><span>100 %</span>`,
    speed: `<span>${vmin.toFixed(0)} km/h</span><i class="ramp" style="background:linear-gradient(90deg,${SPEED_RAMP.join(',')})"></i><span>${vmax.toFixed(0)} km/h</span>`,
  };
  $('mapLegend').innerHTML = legends[state.mapMode];
}

$('map').addEventListener('mousemove', e => {
  if (!mapXf) return;
  const r = e.target.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top, L = state.lap;
  let best = 0, bd = Infinity;
  for (let i = 0; i < L.n; i += 2) { const dd = (mapXf.px(L.x[i]) - mx) ** 2 + (mapXf.py(L.z[i]) - my) ** 2; if (dd < bd) { bd = dd; best = i; } }
  state.cur = bd < 400 ? L.d[best] : null;
  drawAll(false);
});
$('map').addEventListener('mouseleave', () => { state.cur = null; drawAll(false); });

// ---------- telemetry stack ----------

const PANELS = [
  { key: 'delta', label: 'Delta (s)', h: 1.3, lapOnly: true },
  { key: 'speed', label: 'Speed (km/h)', h: 2.2 },
  { key: 'throttle', label: 'Throttle', h: 1, min: 0, max: 1, pct: true },
  { key: 'brake', label: 'Brake', h: 1, min: 0, max: 1, pct: true },
  { key: 'steer', label: 'Steering', h: 1, min: -1, max: 1, pct: true },
  { key: 'gear', label: 'Gear', h: 0.9, min: 1, max: 8 },
];
const LEFT = 8, RIGHT = 44, AXIS = 22, GAP = 10;
let stackXf = null;

function xRange() { return state.range || [0, Math.max(state.lap.d[state.lap.n - 1], state.ref.d[state.ref.n - 1])]; }

function drawStack() {
  const { lap, ref } = state;
  const { ctx, w, h } = setup($('stack'));
  const [x0, x1] = xRange();
  const pw = w - LEFT - RIGHT, X = d => LEFT + (d - x0) / (x1 - x0) * pw;
  const total = PANELS.reduce((s, p) => s + p.h, 0), avail = h - AXIS - GAP * (PANELS.length - 1);
  stackXf = { X, x0, x1, pw };
  ctx.font = '11px system-ui'; ctx.textBaseline = 'middle';

  let top = 0;
  for (const p of PANELS) {
    const ph = avail * p.h / total;
    let lo = p.min, hi = p.max;
    if (lo == null) {
      lo = Infinity; hi = -Infinity;
      for (const L of p.lapOnly ? [lap] : [lap, ref]) {
        const i0 = idxAt(L, x0), i1 = idxAt(L, x1);
        for (let i = i0; i <= i1; i++) { lo = Math.min(lo, L[p.key][i]); hi = Math.max(hi, L[p.key][i]); }
      }
      if (p.key === 'delta') { const m = Math.max(Math.abs(lo), Math.abs(hi), 0.05); lo = -m; hi = m; }
      const padv = (hi - lo) * 0.08 || 1; lo -= padv; hi += padv;
    }
    const Y = v => top + ph - (v - lo) / (hi - lo) * ph;
    p.Y = Y; p.top = top; p.ph = ph;

    // Grid: top, middle, bottom; zero line for delta.
    ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
    for (const v of [lo, (lo + hi) / 2, hi]) { ctx.beginPath(); ctx.moveTo(LEFT, Math.round(Y(v)) + .5); ctx.lineTo(LEFT + pw, Math.round(Y(v)) + .5); ctx.stroke(); }
    if (p.key === 'delta') { ctx.strokeStyle = C.axis; ctx.beginPath(); ctx.moveTo(LEFT, Y(0)); ctx.lineTo(LEFT + pw, Y(0)); ctx.stroke(); }
    ctx.fillStyle = C.ink2; ctx.textAlign = 'left';
    const tickTxt = v => p.pct ? `${(v * 100).toFixed(0)}` : p.key === 'delta' ? v.toFixed(2) : v.toFixed(0);
    ctx.fillText(tickTxt(hi), LEFT + pw + 6, Y(hi) + 6); ctx.fillText(tickTxt(lo), LEFT + pw + 6, Y(lo) - 6);

    ctx.save(); ctx.beginPath(); ctx.rect(LEFT, top, pw, ph); ctx.clip();
    const series = p.lapOnly ? [[lap, C.ink, 1.5]] : [[ref, C.ref, 1.5], [lap, C.lap, 2]];
    for (const [L, col, lw] of series) {
      const i0 = Math.max(idxAt(L, x0) - 1, 0), i1 = Math.min(idxAt(L, x1) + 1, L.n - 1);
      const step = Math.max(1, Math.floor((i1 - i0) / (pw * 2)));
      ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.beginPath();
      for (let i = i0; i <= i1; i += step) {
        const x = X(L.d[i]), y = Y(L[p.key][i]);
        if (i === i0) ctx.moveTo(x, y);
        else if (p.key === 'gear') { ctx.lineTo(x, Y(L[p.key][i - step])); ctx.lineTo(x, y); }
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = 'rgba(25,25,25,0.85)'; ctx.fillRect(LEFT + 1, top + 1, ctx.measureText(p.label).width + 8, 16);
    ctx.fillStyle = C.ink; ctx.fillText(p.label, LEFT + 4, top + 9);
    top += ph + GAP;
  }

  // Distance axis.
  const span = x1 - x0, tick = [50, 100, 250, 500, 1000].find(t => span / t <= 10) || 1000;
  ctx.fillStyle = C.ink2; ctx.textAlign = 'center';
  for (let d = Math.ceil(x0 / tick) * tick; d <= x1; d += tick) ctx.fillText(`${d} m`, X(d), h - AXIS / 2);

  // Drag selection.
  if (state.drag) {
    const a = Math.min(state.drag.a, state.drag.b), b = Math.max(state.drag.a, state.drag.b);
    ctx.fillStyle = 'rgba(51,140,237,0.15)'; ctx.fillRect(a, 0, b - a, h - AXIS);
  }

  // Crosshair.
  const tip = $('tip');
  if (state.cur == null || state.cur < x0 || state.cur > x1) { tip.style.display = 'none'; return; }
  const cx = X(state.cur);
  ctx.strokeStyle = C.ink2; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, h - AXIS); ctx.stroke();
  const rows = [];
  for (const p of PANELS) {
    const fmt = v => p.pct ? `${(v * 100).toFixed(0)} %` : p.key === 'delta' ? `${fmtGap(v)} s` : v.toFixed(0);
    const lv = valAt(lap, p.key, state.cur);
    for (const [L, col] of p.lapOnly ? [[lap, C.ink]] : [[ref, C.ref], [lap, C.lap]]) {
      ctx.fillStyle = col; ctx.strokeStyle = '#191919'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(cx, p.Y(valAt(L, p.key, state.cur)), 4, 0, 7); ctx.fill(); ctx.stroke();
    }
    rows.push(`<tr><td>${p.label.replace(/ \(.*\)/, '')}</td><td style="color:var(--lap)">${fmt(lv)}</td><td style="color:var(--ref)">${p.lapOnly ? '' : fmt(valAt(ref, p.key, state.cur))}</td></tr>`);
  }
  tip.innerHTML = `<div style="margin-bottom:4px">${state.cur.toFixed(0)} m</div><table>${rows.join('')}</table>`;
  tip.style.display = 'block';
  const card = $('stack').getBoundingClientRect(), c = $('stack');
  const left = c.offsetLeft + cx + 14 + 190 > c.offsetLeft + card.width ? c.offsetLeft + cx - 204 : c.offsetLeft + cx + 14;
  tip.style.left = `${left}px`; tip.style.top = `${c.offsetTop + 8}px`;
}

const stack = $('stack');
const evX = e => e.clientX - stack.getBoundingClientRect().left;
const xToD = x => stackXf.x0 + (x - LEFT) / stackXf.pw * (stackXf.x1 - stackXf.x0);
stack.addEventListener('mousedown', e => { state.drag = { a: evX(e), b: evX(e) }; });
stack.addEventListener('mousemove', e => {
  if (!stackXf) return;
  if (state.drag) state.drag.b = evX(e);
  state.cur = Math.min(Math.max(xToD(evX(e)), stackXf.x0), stackXf.x1);
  drawAll(false);
});
window.addEventListener('mouseup', () => {
  const g = state.drag; state.drag = null;
  if (g && Math.abs(g.b - g.a) > 8) state.range = [xToD(Math.min(g.a, g.b)), xToD(Math.max(g.a, g.b))];
  drawAll(false);
});
stack.addEventListener('dblclick', () => { state.range = null; drawAll(false); });
stack.addEventListener('mouseleave', () => { if (!state.drag) { state.cur = null; drawAll(false); } });

// ---------- AI engineer ----------

function updateAiInfo() {
  const s = settings();
  $('aiModel').textContent = s.key[s.provider] ? `${s.provider === 'anthropic' ? 'Claude' : 'OpenAI'} · ${s.model}` : 'No API key. Open AI settings.';
  if (state.lap) $('aiSize').textContent = `about ${Math.round(buildPrompt(state, $('question').value).length / 4 / 1000)}k input tokens`;
  $('askBtn').disabled = !s.key[s.provider] || !state.lap || state.lap === state.ref;
}

// Very small markdown: headings, bold, inline code. Everything is escaped first.
function md(text) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return esc.replace(/^#{1,4} (.*)$/gm, '<h4>$1</h4>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\n/g, '<br>');
}

$('askBtn').addEventListener('click', async () => {
  const s = settings(), out = $('answer');
  let text = '';
  out.innerHTML = '<span class="muted">Waiting for the model…</span>';
  $('askBtn').disabled = true;
  try {
    await ask({ ...s, key: s.key[s.provider], system: SYSTEM_PROMPT, prompt: buildPrompt(state, $('question').value),
      onText: t => { text += t; out.innerHTML = md(text); } });
  } catch (err) {
    out.innerHTML = `<span style="color:var(--bad)">${md(String(err.message || err))}</span>`;
  }
  updateAiInfo();
});
$('question').addEventListener('input', updateAiInfo);

// ---------- settings dialog ----------

const dlg = $('settings');
function fillModels(ids, chosen) {
  $('model').innerHTML = ids.map(id => `<option ${id === chosen ? 'selected' : ''}>${id}</option>`).join('');
}
$('settingsBtn').addEventListener('click', () => {
  const s = settings();
  $('keyAnthropic').value = s.key.anthropic; $('keyOpenai').value = s.key.openai;
  $('provider').value = s.provider; fillModels([s.model], s.model); $('modelMsg').textContent = '';
  dlg.showModal();
});
async function loadModelList() {
  const provider = $('provider').value, key = provider === 'anthropic' ? $('keyAnthropic').value.trim() : $('keyOpenai').value.trim();
  if (!key) { $('modelMsg').textContent = 'Enter the API key for this provider first.'; return; }
  $('modelMsg').textContent = 'Loading models…';
  try {
    const ids = await listModels(provider, key);
    const keep = ids.includes($('model').value) ? $('model').value : provider === 'anthropic' && ids.includes(DEFAULT_MODEL) ? DEFAULT_MODEL : ids[0];
    fillModels(ids, keep); $('modelMsg').textContent = `${ids.length} models.`;
  } catch (err) { $('modelMsg').textContent = `Could not load models: ${err.message || err}`; }
}
$('loadModels').addEventListener('click', loadModelList);
$('provider').addEventListener('change', () => { fillModels([], ''); loadModelList(); });
$('saveSettings').addEventListener('click', () => {
  saveSettings({ provider: $('provider').value, model: $('model').value || DEFAULT_MODEL,
    key: { anthropic: $('keyAnthropic').value.trim(), openai: $('keyOpenai').value.trim() } });
  dlg.close(); updateAiInfo();
});

// ---------- wiring ----------

function drawAll(full = true) {
  if (!state.lap) return;
  if (full) drawTiles();
  drawMap(); drawStack();
}

function options(sel, chosen) {
  const recs = [...new Set(state.entries.map(e => e.rec))];
  sel.innerHTML = recs.map(r => `<optgroup label="${r}">${state.entries.filter(e => e.rec === r)
    .map(e => `<option value="${e.file}" ${e.file === chosen ? 'selected' : ''}>${label(e)}</option>`).join('')}</optgroup>`).join('');
}

async function select(lapFile, refFile) {
  const find = f => state.entries.find(e => e.file === f);
  [state.lap, state.ref] = await Promise.all([loadLap(find(lapFile)), loadLap(find(refFile))]);
  computeDelta(state.lap, state.ref);
  state.range = null; state.cur = null;
  drawAll(); updateAiInfo();
}

// Default reference: the best valid lap of the same recording.
const bestOf = rec => (state.entries.find(e => e.rec === rec && e.best) || state.entries.find(e => e.rec === rec)).file;

$('lapSel').addEventListener('change', () => {
  const e = state.entries.find(x => x.file === $('lapSel').value);
  const refFile = state.ref.entry.rec === e.rec ? state.ref.entry.file : bestOf(e.rec);
  options($('refSel'), refFile); select(e.file, refFile);
});
$('refSel').addEventListener('change', () => select($('lapSel').value, $('refSel').value));
$('mapMode').addEventListener('click', e => {
  const m = e.target.dataset.m; if (!m) return;
  state.mapMode = m;
  [...$('mapMode').children].forEach(b => b.classList.toggle('on', b.dataset.m === m));
  drawMap();
});
addEventListener('resize', () => drawAll(false));

state.entries = await listLaps();
if (state.entries.length) {
  // Start with the slowest valid lap of the first recording against its best lap.
  const rec = state.entries[0].rec, laps = state.entries.filter(e => e.rec === rec);
  const lap = laps.filter(e => !e.best).sort((a, b) => b.ms - a.ms)[0] || laps[0];
  options($('lapSel'), lap.file); options($('refSel'), bestOf(rec));
  await select(lap.file, bestOf(rec));
} else {
  $('tiles').innerHTML = '<div class="tile">No laps in data/laps. Run the lap splitter first.</div>';
}
updateAiInfo();
