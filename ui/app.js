import { buildPrompt, SYSTEM_PROMPT, settings, saveSettings, listModels, ask, cost, DEFAULT_MODEL } from './ai.js';

const LAPS = '/data/laps/';
const C = { lap: '#338ced', ref: '#e76624', ink: '#efefef', ink2: '#9c9c9c', grid: '#303030', axis: '#474747',
  gain: '#338ced', loss: '#eb6263', mid: '#383838' };
const $ = id => document.getElementById(id);
const state = { entries: [], zoneFiles: new Set(), lap: null, ref: null, cur: null, range: null, drag: null, mapMode: 'delta', pairs: [], zone: null };
const cache = {};
const FONT = '11px Inter, system-ui, sans-serif';
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

// Session names are typed by the user and kept in this browser, until packet 1 gives the track.
const NAMES = 'brakelab.names';
const names = JSON.parse(localStorage.getItem(NAMES) || '{}');
const recDate = rec => new Date(parseFloat(rec.split('_').pop()) * 1000);
const recWhen = rec => recDate(rec).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const recName = rec => names[rec] || recWhen(rec);

// ---------- data ----------

// python -m http.server gives an HTML directory listing. Find the index files,
// then read each one: file,lap,time_ms,invalid.
async function listLaps() {
  const html = await (await fetch(LAPS)).text();
  const indexes = [...html.matchAll(/href="([^"]+_index\.csv)"/g)].map(m => decodeURIComponent(m[1])).sort();
  for (const m of html.matchAll(/href="([^"]+_zones\.csv)"/g)) state.zoneFiles.add(decodeURIComponent(m[1]));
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
const label = e => `Lap ${e.lap} · ${fmtTime(e.ms)}${e.invalid ? ' · invalid' : ''}${e.best ? ' · best' : ''}`;

// ---------- tiles ----------

function maxOf(a) { let m = -Infinity; for (const v of a) m = Math.max(m, v); return m; }

// ---------- zone pairs ----------

// Pair the zones of both laps: the same corner has brake points (start_m) within 50 m.
// Time lost = change of delta from 50 m before the first brake point to 100 m after the last apex.
function pairZones(lap, ref) {
  const used = new Set(), pairs = [];
  for (const z of lap.zones) {
    const r = ref.zones.filter(r => !used.has(r)).sort((a, b) => Math.abs(a.start_m - z.start_m) - Math.abs(b.start_m - z.start_m))[0];
    // Same corner: brake points within 50 m, or the two zones overlap in distance
    // (a much earlier brake point is still the same corner).
    const ok = r && (Math.abs(r.start_m - z.start_m) <= 50 || (r.start_m <= z.end_m && z.start_m <= r.end_m));
    if (ok) used.add(r);
    pairs.push({ lap: z, ref: ok ? r : null });
  }
  for (const r of ref.zones) if (!used.has(r)) pairs.push({ lap: null, ref: r });
  const end = lap.d[lap.n - 1];
  for (const p of pairs) {
    const zs = [p.lap, p.ref].filter(Boolean);
    p.a = Math.max(Math.min(...zs.map(z => z.start_m)) - 50, 0);
    p.b = Math.min(Math.max(...zs.map(z => z.apex_m)) + 100, end);
    p.loss = valAt(lap, 'delta', p.b) - valAt(lap, 'delta', p.a);
    p.why = zoneWhy(p);
    if (p.lap) p.lap.loss = p.loss;
  }
  return pairs.sort((x, y) => y.loss - x.loss);
}

const pct = v => `${Math.round(v * 100)} %`;
const zoneNo = p => p.lap ? p.lap.zone : `R${p.ref.zone}`;

// Short reasons in words, from the largest differences between the two laps.
function zoneWhy({ lap: z, ref: r }) {
  if (!r) return ['Extra brake application (none on the reference)'];
  if (!z) return ['The reference brakes here; you do not'];
  const out = [], db = z.start_m - r.start_m, dv = z.min_speed - r.min_speed;
  if (Math.abs(db) >= 8) out.push(`Braked ${Math.abs(db).toFixed(0)} m ${db < 0 ? 'earlier' : 'later'}`);
  if (Math.abs(z.peak_brake - r.peak_brake) >= 0.1) out.push(`${z.peak_brake > r.peak_brake ? 'More' : 'Less'} pressure (${pct(z.peak_brake)} vs ${pct(r.peak_brake)})`);
  if (z.release_m < r.release_m / 2 && r.release_m > 4) out.push(`Abrupt release (${z.release_m.toFixed(1)} vs ${r.release_m.toFixed(0)} m)`);
  else if (z.release_m > r.release_m * 2 && z.release_m > 4) out.push(`Longer release (${z.release_m.toFixed(0)} vs ${r.release_m.toFixed(0)} m)`);
  if (Math.abs(dv) >= 3) out.push(`${dv > 0 ? '+' : '−'}${Math.abs(dv).toFixed(0)} km/h at the apex`);
  const dx = z.exit_speed - r.exit_speed;
  if (Math.abs(dx) >= 3) out.push(`${dx > 0 ? '+' : '−'}${Math.abs(dx).toFixed(0)} km/h on exit`);
  return out.length ? out : ['Same as the reference'];
}

function zoomToZone(p) {
  if (!p) return;
  state.zone = p; state.range = [Math.max(p.a - 50, 0), p.b + 50];
  drawZones(); drawAll(false);
}
const worstZone = () => state.pairs[0] && state.pairs[0].loss > 0.005 ? state.pairs[0] : null;

// Numbers count from the old value to the new one.
const shown = {};
function tween(el, key, to, fmt) {
  const from = shown[key]; shown[key] = to;
  el.innerHTML = fmt(from ?? to);
  if (calm || from == null) return;
  const t0 = performance.now();
  const step = now => {
    const f = Math.min((now - t0) / 500, 1), e = 1 - (1 - f) ** 3;
    el.innerHTML = fmt(from + (to - from) * e);
    if (f < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function chip(diff, unit, higherIsGood, digits = 1) {
  if (Math.abs(diff) < 10 ** -digits / 2) return `<span class="chip">±0${unit}</span>`;
  const good = diff > 0 === higherIsGood;
  return `<span class="chip ${good ? 'up' : 'down'}">${diff > 0 ? '+' : '−'}${Math.abs(diff).toFixed(digits)}${unit}</span>`;
}

const avg = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;

// The tiles are about braking: how much time the braking zones cost, where you brake
// compared with the reference, and how you release the brake.
function drawTiles() {
  const { lap, ref } = state;
  const gap = (lap.entry.ms - ref.entry.ms) / 1000;
  const worst = worstZone(), noZones = !lap.zones.length;
  const gapCol = gap > 0 ? C.loss : gap < 0 ? '#53c556' : C.ink;
  // Zones that both laps have. The windows of near zones can overlap, so the sum is approximate.
  const both = state.pairs.filter(p => p.lap && p.ref), losing = state.pairs.filter(p => p.loss > 0.005);
  const lost = losing.reduce((s, p) => s + p.loss, 0);
  const bp = both.map(p => p.lap.start_m - p.ref.start_m), later = bp.filter(v => v >= 2).length, earlier = bp.filter(v => v <= -2).length;
  const relLap = avg(both.map(p => p.lap.release_m)), relRef = avg(both.map(p => p.ref.release_m));
  const abrupt = both.filter(p => p.lap.release_m < p.ref.release_m / 2 && p.ref.release_m > 4).length;
  const dash = v => noZones ? '—' : v;
  // [key, value, formatter, sub line, extra class/style]
  const tiles = [
    ['Lap time', lap.entry.ms, v => fmtTime(v), lap.entry.invalid ? '<span class="tag inv">INVALID</span>' : `Lap ${lap.entry.lap}`],
    ['Gap to reference', gap, v => `<span style="color:${gapCol}">${fmtGap(v)}</span><small>s</small>`, `vs ${fmtTime(ref.entry.ms)} · lap ${ref.entry.lap}`, `accent" style="--c:${gapCol}`],
    ['Lost under braking', lost, v => dash(`+${v.toFixed(3)}<small>s</small>`),
      noZones ? 'no zone data' : `in ${losing.length} of ${state.pairs.length} zones`, `accent" style="--c:${C.loss}`],
    ['Largest loss', worst ? worst.loss : 0, v => worst ? `+${v.toFixed(3)}<small>s</small>` : '—',
      worst ? `Zone ${zoneNo(worst)} · ${(worst.lap || worst.ref).start_m.toFixed(0)} m · click for 3D`
        : noZones ? 'no zone data' : 'no zone loses time', worst ? 'click" id="lossTile' : ''],
    ['Brake point', avg(bp), v => dash(`${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}<small>m</small>`),
      noZones ? 'no zone data' : `average vs ref · ${later} later, ${earlier} earlier`],
    ['Brake release', relLap, v => dash(`${v.toFixed(1)}<small>m</small>`),
      noZones ? 'no zone data' : `ref ${relRef.toFixed(1)} m · ${abrupt ? `<span class="chip down">${abrupt} abrupt</span>` : '<span class="chip up">none abrupt</span>'}`],
  ];
  $('tiles').innerHTML = tiles.map(([k, , , s, cls = '']) => `<div class="tile ${cls}"><div class="k">${k}</div><div class="v"></div><div class="s">${s}</div></div>`).join('');
  [...$('tiles').children].forEach((el, i) => tween(el.querySelector('.v'), tiles[i][0], tiles[i][1], tiles[i][2]));
  if (worst) $('lossTile').onclick = () => openZone(worst);
}

// ---------- session, lap list, zones ----------

function drawSession() {
  const rec = state.lap.entry.rec;
  $('track').value = names[rec] || '';
  const laps = state.entries.filter(e => e.rec === rec);
  $('when').textContent = `${recWhen(rec)} · ${laps.length} timed laps · ${(state.lap.d[state.lap.n - 1] / 1000).toFixed(2)} km`;
}
$('track').addEventListener('change', () => {
  const rec = state.lap.entry.rec, v = $('track').value.trim();
  if (v) names[rec] = v; else delete names[rec];
  localStorage.setItem(NAMES, JSON.stringify(names));
  options($('lapSel'), state.lap.entry.file); options($('refSel'), state.ref.entry.file); drawSession();
});

function drawLaps() {
  const rec = state.lap.entry.rec, laps = state.entries.filter(e => e.rec === rec);
  const best = Math.min(...laps.map(e => e.ms)), worst = Math.max(...laps.map(e => e.ms));
  $('laps').innerHTML = laps.map(e => {
    const g = (e.ms - best) / 1000, cls = e === state.lap.entry ? 'is-lap' : e === state.ref.entry ? 'is-ref' : '';
    const tag = e.best ? '<span class="tag best">BEST</span>' : e.invalid ? '<span class="tag inv">INVALID</span>' : '';
    return `<div class="lrow ${cls}" data-f="${e.file}"><span class="n">Lap ${e.lap}</span><span class="t">${fmtTime(e.ms)}</span>
      <span class="g">${g ? '+' + g.toFixed(3) : '—'}</span><span class="b"><i style="width:${worst > best ? 100 * (e.ms - best) / (worst - best) : 0}%"></i></span>${tag}</div>`;
  }).join('');
}
$('laps').addEventListener('click', e => {
  const row = e.target.closest('.lrow'); if (!row) return;
  if (e.shiftKey) { $('refSel').value = row.dataset.f; select(state.lap.entry.file, row.dataset.f); }
  else { $('lapSel').value = row.dataset.f; select(row.dataset.f, state.ref.entry.file); }
});

// Zones of one lap from <recording>_zones.csv (written by brakelab/zones.py), or [] if there is no file.
const zoneCache = {};
async function loadZones(entry) {
  const file = `${entry.rec}_zones.csv`;
  if (!state.zoneFiles.has(file)) return [];
  if (!zoneCache[file]) {
    const [head, ...lines] = (await (await fetch(LAPS + file)).text()).trim().split('\n');
    const cols = head.trim().split(',');
    zoneCache[file] = { cols, rows: lines.map(l => Object.fromEntries(l.trim().split(',').map((v, i) => [cols[i], +v]))) };
  }
  return zoneCache[file].rows.filter(z => z.lap === entry.lap);
}

// One row per corner: your lap against the reference, sorted by time lost.
function drawZones() {
  if (!state.zoneFiles.has(`${state.lap.entry.rec}_zones.csv`)) {
    $('zonesHint').textContent = '';
    $('zones').innerHTML = '<div class="empty">No zone file for this recording. Run <code>python -m brakelab.zones</code>, then reload the page.</div>';
    return;
  }
  $('zonesHint').textContent = 'worst first · values: you / reference · click a row for the 3D view';
  const max = Math.max(...state.pairs.map(p => Math.abs(p.loss)), 0.05);
  const two = (a, b, f) => `${a == null ? '—' : f(a)}<span class="vs">${b == null ? '—' : f(b)}</span>`;
  // The 5 worst zones first; the rest on request. The selected zone stays visible.
  const SHOW = 5, open = state.allZones || state.pairs.length <= SHOW + 1;
  const pairs = state.pairs.map((p, i) => [p, i]).filter(([p, i]) => open || i < SHOW || p === state.zone);
  $('zonesMore').hidden = state.pairs.length <= SHOW + 1;
  $('zonesMore').textContent = open ? 'Show the 5 worst' : `Show all ${state.pairs.length} zones`;
  $('zones').innerHTML = `<table class="zones"><tr><th>Zone</th><th>At</th><th>Time</th><th></th><th>Why</th>
    <th>Peak brake</th><th>Release</th><th>Min speed</th><th>Exit speed</th></tr>${pairs.map(([p, i]) => {
    const z = p.lap || {}, r = p.ref || {}, cls = p.loss > 0.02 ? 'bad' : p.loss < -0.02 ? 'good' : '';
    const w = 50 * Math.abs(p.loss) / max;
    return `<tr class="go ${p === state.zone ? 'sel' : ''}" data-i="${i}">
      <td><span class="zno ${cls}">${zoneNo(p)}</span></td>
      <td>${(p.lap || p.ref).start_m.toFixed(0)} m</td>
      <td class="t ${cls}">${p.loss >= 0 ? '+' : '−'}${Math.abs(p.loss).toFixed(3)} s</td>
      <td><span class="lbar"><i class="${cls}" style="width:${w}%;${p.loss < 0 ? `right:50%` : `left:50%`}"></i></span></td>
      <td class="why">${p.why.join(' · ')}</td>
      <td>${two(z.peak_brake, r.peak_brake, pct)}</td>
      <td>${two(z.release_m, r.release_m, v => `${v.toFixed(1)} m`)}</td>
      <td>${two(z.min_speed, r.min_speed, v => v.toFixed(0))}</td>
      <td>${two(z.exit_speed, r.exit_speed, v => v.toFixed(0))}</td></tr>`;
  }).join('')}</table>`;
}
$('zones').addEventListener('click', e => {
  const row = e.target.closest('tr.go');
  if (row) openZone(state.pairs[+row.dataset.i]);
});
$('zonesMore').addEventListener('click', () => { state.allZones = !state.allZones; drawZones(); });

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
  // Two passes: a wide faint pass gives a soft glow, then the sharp line on top.
  for (const [lw, alpha] of [[11, 0.22], [4.5, 1]]) {
    ctx.lineWidth = lw;
    for (let i = 2; i < lap.n; i += 2) {
      ctx.globalAlpha = alpha * (lap.d[i] >= r0 && lap.d[i] <= r1 ? 1 : 0.2);
      ctx.strokeStyle = mapColour(lap, i, vmin, vmax);
      ctx.beginPath(); ctx.moveTo(px(lap.x[i - 2]), py(lap.z[i - 2])); ctx.lineTo(px(lap.x[i]), py(lap.z[i])); ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  ctx.font = FONT; ctx.textBaseline = 'middle';

  // Distance marks every kilometre.
  for (let km = 1000; km < lap.d[lap.n - 1]; km += 1000) {
    const x = px(valAt(lap, 'x', km)), y = py(valAt(lap, 'z', km));
    ctx.fillStyle = C.ink2; ctx.beginPath(); ctx.arc(x, y, 2.5, 0, 7); ctx.fill();
    ctx.fillStyle = '#6b6b6b'; ctx.fillText(`${km / 1000} km`, x + 7, y);
  }

  // Start/finish line across the track, and an arrow for the driving direction.
  const sx = px(lap.x[0]), sy = py(lap.z[0]), k = idxAt(lap, 40);
  const ang = Math.atan2(py(lap.z[k]) - sy, px(lap.x[k]) - sx);
  ctx.save(); ctx.translate(sx, sy); ctx.rotate(ang);
  ctx.strokeStyle = C.ink; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(0, 9); ctx.stroke();
  ctx.fillStyle = C.ink; ctx.beginPath(); ctx.moveTo(26, 0); ctx.lineTo(18, -5); ctx.lineTo(18, 5); ctx.fill();
  ctx.restore();
  ctx.fillStyle = C.ink2; ctx.fillText('Start', sx + 12 * Math.sin(ang) + 6, sy - 12 * Math.cos(ang));

  // Zone numbers at each brake point: red loses time, blue gains, grey about the same.
  ctx.textAlign = 'center'; ctx.font = '600 10px Inter, system-ui, sans-serif';
  for (const p of state.pairs) {
    const at = (p.lap || p.ref).start_m, x = px(valAt(lap, 'x', at)), y = py(valAt(lap, 'z', at)), sel = p === state.zone;
    ctx.fillStyle = p.loss > 0.02 ? C.loss : p.loss < -0.02 ? C.gain : '#5a5a5a';
    ctx.strokeStyle = sel ? C.ink : '#111'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, sel ? 11 : 9, 0, 7); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.fillText(zoneNo(p), x, y + 0.5);
    p.mx = x; p.my = y;
  }
  ctx.textAlign = 'left'; ctx.font = FONT;

  // Cursor: both cars at the same lap distance, with a halo.
  // In the replay each car is where it is at the same lap time.
  const R = state.replay;
  if (state.cur != null || R) {
    for (const [L, col, d] of [[ref, C.ref, R ? R.dRef : state.cur], [lap, C.lap, R ? R.dLap : state.cur]]) {
      const x = px(valAt(L, 'x', d)), y = py(valAt(L, 'z', d));
      ctx.fillStyle = col; ctx.globalAlpha = 0.25; ctx.beginPath(); ctx.arc(x, y, 12, 0, 7); ctx.fill(); ctx.globalAlpha = 1;
      ctx.strokeStyle = '#111'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fill(); ctx.stroke();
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
  if (!mapXf || state.replay) return;
  const r = e.target.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top, L = state.lap;
  let best = 0, bd = Infinity;
  for (let i = 0; i < L.n; i += 2) { const dd = (mapXf.px(L.x[i]) - mx) ** 2 + (mapXf.py(L.z[i]) - my) ** 2; if (dd < bd) { bd = dd; best = i; } }
  state.cur = bd < 400 ? L.d[best] : null;
  drawAll(false);
});
$('map').addEventListener('click', e => {
  const r = e.target.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
  const p = state.pairs.find(p => (p.mx - mx) ** 2 + (p.my - my) ** 2 < 144);
  // A zone marker opens that zone; any other point of the track opens 400 m around it.
  if (p) openZone(p);
  else if (state.cur != null && !state.replay) openSection(state.cur - 150, state.cur + 250);
});
$('map').addEventListener('mouseleave', () => { if (state.replay) return; state.cur = null; drawAll(false); });

// ---------- telemetry stack ----------

const PANELS = [
  { key: 'delta', label: 'Delta (s)', h: 1.2, lapOnly: true },
  { key: 'speed', label: 'Speed (km/h)', h: 2 },
  { key: 'brake', label: 'Brake', h: 1.7, min: 0, max: 1, pct: true, fill: true },
  { key: 'throttle', label: 'Throttle', h: 1, min: 0, max: 1, pct: true, fill: true },
  { key: 'steer', label: 'Steering', h: 0.8, min: -1, max: 1, pct: true },
  { key: 'gear', label: 'Gear', h: 0.8, min: 1, max: 8 },
];
const LEFT = 8, RIGHT = 44, AXIS = 22, GAP = 10;

function xRange() { return state.range || [0, Math.max(state.lap.d[state.lap.n - 1], state.ref.d[state.ref.n - 1])]; }

// Draws the telemetry stack into a canvas: the main chart, or the chart in the corner dialog
// (that one has no tooltip, because the dialog shows the values below the chart).
function drawStack(canvas = $('stack'), [x0, x1] = xRange(), tip = $('tip')) {
  const { lap, ref } = state;
  const { ctx, w, h } = setup(canvas);
  const pw = w - LEFT - RIGHT, X = d => LEFT + (d - x0) / (x1 - x0) * pw;
  const total = PANELS.reduce((s, p) => s + p.h, 0), avail = h - AXIS - GAP * (PANELS.length - 1);
  canvas.xf = { X, x0, x1, pw };
  ctx.font = FONT; ctx.textBaseline = 'middle';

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
      // Soft area under the lap line for pedal inputs.
      if (p.fill && L === lap) {
        ctx.lineTo(X(L.d[i1]), Y(0)); ctx.lineTo(X(L.d[i0]), Y(0)); ctx.closePath();
        ctx.fillStyle = 'rgba(51,140,237,0.14)'; ctx.fill();
      }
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
  if (state.drag && canvas === stack) {
    const a = Math.min(state.drag.a, state.drag.b), b = Math.max(state.drag.a, state.drag.b);
    ctx.fillStyle = 'rgba(51,140,237,0.15)'; ctx.fillRect(a, 0, b - a, h - AXIS);
  }

  // Crosshair.
  if (state.cur == null || state.cur < x0 || state.cur > x1) { if (tip) tip.style.display = 'none'; return; }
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
  if (!tip) return;
  tip.innerHTML = `<div class="d">${state.cur.toFixed(0)} m</div><table>${rows.join('')}</table>`;
  tip.style.display = 'block';
  const card = canvas.getBoundingClientRect(), c = canvas;
  const left = c.offsetLeft + cx + 14 + 190 > c.offsetLeft + card.width ? c.offsetLeft + cx - 204 : c.offsetLeft + cx + 14;
  tip.style.left = `${left}px`; tip.style.top = `${c.offsetTop + 8}px`;
}

const stack = $('stack');
const evX = (c, e) => e.clientX - c.getBoundingClientRect().left;
const xToD = (c, x) => Math.min(Math.max(c.xf.x0 + (x - LEFT) / c.xf.pw * (c.xf.x1 - c.xf.x0), c.xf.x0), c.xf.x1);
stack.addEventListener('mousedown', e => { state.drag = { a: evX(stack, e), b: evX(stack, e) }; });
stack.addEventListener('mousemove', e => {
  if (!stack.xf) return;
  if (state.drag) state.drag.b = evX(stack, e);
  state.cur = xToD(stack, evX(stack, e));
  drawAll(false);
});
window.addEventListener('mouseup', () => {
  const g = state.drag; state.drag = null;
  if (!g) return;
  if (Math.abs(g.b - g.a) > 8) { state.range = [xToD(stack, Math.min(g.a, g.b)), xToD(stack, Math.max(g.a, g.b))]; state.zone = null; drawZones(); }
  drawAll(false);
});
stack.addEventListener('dblclick', () => { state.range = null; drawAll(false); });
stack.addEventListener('mouseleave', () => { if (!state.drag) { state.cur = null; drawAll(false); } });

// ---------- corner dialog (3D) ----------

const cdlg = $('corner'), cstack = $('cstack');
let scene3d = null, playing = 0, openId = 0;

// Distance where lap L reaches time t (lap.t rises with the distance).
function dAtTime(L, t) {
  let lo = 0, hi = L.n - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (L.t[m] <= t) lo = m; else hi = m - 1; }
  const j = Math.min(lo + 1, L.n - 1), f = L.t[j] > L.t[lo] ? (t - L.t[lo]) / (L.t[j] - L.t[lo]) : 0;
  return L.d[lo] + Math.min(Math.max(f, 0), 1) * (L.d[j] - L.d[lo]);
}

function openZone(p) {
  if (!p) return;
  zoomToZone(p);
  const z = p.lap || p.ref, cls = p.loss > 0.02 ? 'bad' : p.loss < -0.02 ? 'good' : '';
  openCorner({
    a: Math.max(p.a - 30, 0), b: Math.min(p.b + 30, state.lap.d[state.lap.n - 1]), start: z.start_m - 30,
    head: `<span class="zno ${cls}">${zoneNo(p)}</span><h3>Braking zone · ${z.start_m.toFixed(0)} m</h3>
      <span class="t ${cls}">${p.loss >= 0 ? '+' : '−'}${Math.abs(p.loss).toFixed(3)} s</span>`,
    why: p.why.join(' · '),
  });
}

function openSection(a, b) {
  const end = state.lap.d[state.lap.n - 1];
  a = Math.max(a, 0); b = Math.min(b, end);
  openCorner({ a, b, start: a, head: `<h3>Track section · ${a.toFixed(0)}–${b.toFixed(0)} m</h3>`,
    why: 'Both cars start the section together; the gap between them shows the time difference.' });
}

async function openCorner(view) {
  const { lap, ref } = state, id = ++openId;
  if (state.replay) pauseReplay();
  state.view = view; state.cur = Math.max(view.start, view.a);
  $('cHead').innerHTML = view.head; $('cWhy').textContent = view.why;
  $('cScrub').min = view.a; $('cScrub').max = view.b; $('cScrub').step = 1;
  [...$('cMode').children].forEach(b => b.classList.toggle('on', b.dataset.k === 'brake'));
  cdlg.showModal();
  drawCorner();
  $('cLoad').textContent = 'Loading the 3D view…'; $('cLoad').hidden = false;
  scene3d?.dispose(); scene3d = null;
  // Brake points (poles) and minimum speed points (labels) of every zone in the section.
  const marks = [];
  for (const p of state.pairs) for (const [z, L, col] of [[p.lap, lap, C.lap], [p.ref, ref, C.ref]]) {
    if (!z || z.start_m < view.a || z.start_m > view.b) continue;
    marks.push({ L, d: z.start_m, h: 9, col, text: `Brake ${z.start_m.toFixed(0)} m · ${pct(z.peak_brake)}` });
    if (z.apex_m <= view.b) marks.push({ L, d: z.apex_m, h: 4, col, text: `Min ${z.min_speed.toFixed(0)} km/h` });
  }
  try {
    const { cornerScene } = await import('./corner3d.js');
    const s = await cornerScene($('c3d'), { lap, ref, a: view.a, b: view.b, at: valAt, marks });
    if (id !== openId || !cdlg.open) { s.dispose(); return; }
    scene3d = s; $('cLoad').hidden = true; drawCorner();
  } catch (err) {
    $('cLoad').textContent = `The 3D view could not load (${err.message || err}). It needs an internet connection the first time.`;
  }
}

// Chart, cars and the value readout for state.cur.
function drawCorner() {
  const { lap, ref, view } = state, d = state.cur;
  drawStack(cstack, [view.a, view.b], null);
  // The reference car is placed by time: both cars enter the section at the same moment.
  const tRef = valAt(ref, 't', view.a) + valAt(lap, 't', d) - valAt(lap, 't', view.a);
  const dRef = Math.min(dAtTime(ref, tRef), view.b);
  scene3d?.setCars(d, dRef);
  $('cScrub').value = d;
  const gapM = dRef - d;
  const cell = (L, k, f) => f(valAt(L, k, d));
  const p0 = v => `${Math.round(v * 100)} %`, v0 = v => v.toFixed(0);
  $('cRead').innerHTML = `<b class="num">${d.toFixed(0)} m</b>
    <table><tr><th></th><th>Speed</th><th>Brake</th><th>Throttle</th><th>Gear</th></tr>
    ${[[lap, 'lap', 'You'], [ref, 'ref', 'Ref']].map(([L, c, n]) => `<tr style="color:var(--${c})"><td>${n}</td>
      <td>${cell(L, 'speed', v0)} km/h</td><td>${cell(L, 'brake', p0)}</td><td>${cell(L, 'throttle', p0)}</td><td>${cell(L, 'gear', v0)}</td></tr>`).join('')}</table>
    <span class="gapm ${gapM > 0.5 ? 'bad' : gapM < -0.5 ? 'good' : ''}">${Math.abs(gapM) < 0.5 ? 'Side by side'
      : `Reference ${Math.abs(gapM).toFixed(1)} m ${gapM > 0 ? 'ahead' : 'behind'}`}<small>${fmtGap(valAt(lap, 'delta', d) - valAt(lap, 'delta', view.a))} s since the section start</small></span>`;
}

// Play: the lap car moves at its real speed; the reference car keeps its own time.
function play() {
  if (playing) { stop(); return; }
  if (state.cur >= state.view.b - 1) state.cur = state.view.a;
  const t0 = performance.now(), tStart = valAt(state.lap, 't', state.cur);
  $('cPlay').textContent = '❚❚ Pause';
  const step = now => {
    state.cur = Math.min(dAtTime(state.lap, tStart + (now - t0) / 1000), state.view.b);
    drawCorner();
    if (state.cur >= state.view.b) stop(); else playing = requestAnimationFrame(step);
  };
  playing = requestAnimationFrame(step);
}
function stop() { cancelAnimationFrame(playing); playing = 0; $('cPlay').textContent = '▶ Play'; }

$('cPlay').addEventListener('click', play);
$('cScrub').addEventListener('input', () => { stop(); state.cur = +$('cScrub').value; drawCorner(); });
cstack.addEventListener('mousemove', e => { if (!cstack.xf || playing) return; state.cur = xToD(cstack, evX(cstack, e)); drawCorner(); });
$('cMode').addEventListener('click', e => {
  const k = e.target.dataset.k; if (!k) return;
  [...$('cMode').children].forEach(b => b.classList.toggle('on', b === e.target));
  scene3d?.setChannel(k);
});
$('cClose').addEventListener('click', () => cdlg.close());
// The close event comes later as its own task: ignore it if the dialog opened again since.
cdlg.addEventListener('close', () => {
  if (cdlg.open) return;
  stop(); openId++; state.view = null; state.cur = null;
  if (state.replay) drawReplay(); else drawAll(false);
});
addEventListener('resize', () => { if (state.view) drawCorner(); });
$('view3d').addEventListener('click', () => { const [a, b] = xRange(); openSection(a, b); });

// ---------- replay ----------

// What to do differently in one zone, from the same numbers and limits as zoneWhy.
// These are rules from the numbers, not proof of the cause: the 3D view shows the detail.
function zoneTips({ lap: z, ref: r }) {
  if (!r) return ['Try this corner without the brake: the reference does not brake here.'];
  if (!z) return ['The reference brakes here and you do not. Compare the line and the exit speed in 3D.'];
  const t = [], db = z.start_m - r.start_m;
  if (db <= -8) t.push(`Brake about ${Math.round(-db)} m later, at ${r.start_m.toFixed(0)} m.`);
  else if (db >= 8) t.push(`Brake about ${Math.round(db)} m earlier, at ${r.start_m.toFixed(0)} m.`);
  if (z.peak_brake - r.peak_brake >= 0.1) t.push(`Use less peak pressure: about ${pct(r.peak_brake)}, not ${pct(z.peak_brake)}.`);
  else if (r.peak_brake - z.peak_brake >= 0.1) t.push(`Brake harder at the start: about ${pct(r.peak_brake)}, not ${pct(z.peak_brake)}.`);
  if (z.release_m < r.release_m / 2 && r.release_m > 4) t.push(`Release the brake slowly, over about ${r.release_m.toFixed(0)} m, not ${z.release_m.toFixed(1)} m.`);
  else if (z.release_m > r.release_m * 2 && z.release_m > 4) t.push(`Release the brake sooner: the reference needs ${r.release_m.toFixed(0)} m.`);
  const dv = r.min_speed - z.min_speed, dx = r.exit_speed - z.exit_speed;
  if (dv >= 3) t.push(`Carry about ${dv.toFixed(0)} km/h more to the apex (${r.min_speed.toFixed(0)} km/h).`);
  if (dx >= 3) t.push(`Get to full throttle earlier: your exit is ${dx.toFixed(0)} km/h slower.`);
  return t;
}

const zStart = p => (p.lap || p.ref).start_m;
const COACH_AHEAD = 150;   // the coach shows a zone from 150 m before its brake point

function startReplay() {
  if (state.replay) return;
  state.replay = { t: 0, raf: 0, speed: state.replaySpeed || 1, stopped: new Set(), shown: null };
  $('replayBar').hidden = false; $('coach').hidden = false; $('mapLegend').hidden = true;
  $('replayBtn').textContent = 'Exit replay';
  $('rScrub').max = state.lap.t[state.lap.n - 1];
  drawReplay();
}
function exitReplay() {
  if (!state.replay) return;
  pauseReplay(); state.replay = null;
  $('replayBar').hidden = true; $('coach').hidden = true; $('mapLegend').hidden = false;
  $('replayBtn').textContent = '▶ Replay lap';
  state.range = null; state.cur = null; drawAll(false);
}
function pauseReplay() {
  const R = state.replay; if (!R) return;
  cancelAnimationFrame(R.raf); R.raf = 0; $('rPlay').textContent = '▶';
}
function playReplay() {
  const R = state.replay, end = state.lap.t[state.lap.n - 1];
  if (R.raf) { pauseReplay(); return; }
  if (R.t >= end) { R.t = 0; R.stopped.clear(); }
  let last = performance.now();
  $('rPlay').textContent = '❚❚';
  const step = now => {
    R.t = Math.min(R.t + (now - last) / 1000 * R.speed, end); last = now;
    const p = drawReplay();
    if (R.t >= end) { pauseReplay(); return; }
    // Stop once before each zone that loses 0.05 s or more, so the hints can be read.
    if (p && p.loss >= 0.05 && $('rStop').checked && !R.stopped.has(p)) { R.stopped.add(p); pauseReplay(); return; }
    R.raf = requestAnimationFrame(step);
  };
  R.raf = requestAnimationFrame(step);
}

// Places both cars at replay time R.t, moves the chart with your car, updates the coach.
// Returns the zone the coach shows, or null.
function drawReplay() {
  const R = state.replay, { lap, ref } = state;
  R.dLap = dAtTime(lap, R.t);
  R.dRef = dAtTime(ref, Math.min(R.t, ref.t[ref.n - 1]));
  state.cur = R.dLap;
  state.range = [Math.max(R.dLap - 300, 0), Math.min(R.dLap + 500, lap.d[lap.n - 1])];
  drawMap(); drawStack();
  $('rScrub').value = R.t;
  $('rTime').textContent = `${fmtTime(R.t * 1000)} / ${fmtTime(lap.entry.ms)}`;

  const gap = valAt(lap, 'delta', R.dLap), ahead = R.dRef - R.dLap;
  $('coachLive').innerHTML = `<span>Gap <b class="${gap > 0.005 ? 'bad' : gap < -0.005 ? 'good' : ''}">${fmtGap(gap)} s</b></span>
    <span>Reference <b>${Math.abs(ahead).toFixed(0)} m</b> ${ahead >= 0 ? 'ahead' : 'behind'}</span>`;

  const p = state.pairs.find(p => R.dLap >= zStart(p) - COACH_AHEAD && R.dLap <= p.b) || null;
  const key = p ? state.pairs.indexOf(p) : `next${state.pairs.filter(q => zStart(q) - COACH_AHEAD > R.dLap).length}`;
  if (key !== R.shown) {   // rebuild only when the zone changes, so the buttons stay clickable
    R.shown = key;
    $('coachZone').innerHTML = p ? coachCard(p) : coachNext(R.dLap);
  }
  return p;
}

function coachCard(p) {
  const cls = p.loss > 0.02 ? 'bad' : p.loss < -0.02 ? 'good' : '', tips = zoneTips(p);
  const head = `<div class="ch"><span class="zno ${cls}">${zoneNo(p)}</span><b>Zone ${zoneNo(p)} · ${zStart(p).toFixed(0)} m</b>
    <span class="t ${cls}">${p.loss >= 0 ? '+' : '−'}${Math.abs(p.loss).toFixed(3)} s</span>
    <button class="small" data-open="${state.pairs.indexOf(p)}">Open in 3D</button></div>`;
  if (p.loss < -0.02) return `${head}<p>You gain time here. Do the same again.</p>`;
  if (p.loss <= 0.02) return `${head}<p>About the same as the reference.</p>`;
  return `${head}${tips.length ? `<ul>${tips.map(t => `<li>${t}</li>`).join('')}</ul>`
    : '<p>The zone numbers are close; the time is in the line or the exit. Open the 3D view.</p>'}`;
}
function coachNext(d) {
  const next = state.pairs.filter(p => zStart(p) - COACH_AHEAD > d).sort((a, b) => zStart(a) - zStart(b))[0];
  return next ? `<p class="muted">Next: zone ${zoneNo(next)} in ${Math.round(zStart(next) - d)} m
    (${next.loss >= 0 ? '+' : '−'}${Math.abs(next.loss).toFixed(3)} s)</p>` : '<p class="muted">No more braking zones on this lap.</p>';
}

$('replayBtn').addEventListener('click', () => state.replay ? exitReplay() : startReplay());
$('rPlay').addEventListener('click', playReplay);
$('rScrub').addEventListener('input', () => {
  const R = state.replay; pauseReplay();
  R.t = +$('rScrub').value;
  // Zones before the new position count as seen, so the replay does not stop at them again.
  const d = dAtTime(state.lap, R.t);
  R.stopped = new Set(state.pairs.filter(p => zStart(p) - COACH_AHEAD <= d));
  drawReplay();
});
$('rSpeed').addEventListener('click', e => {
  const s = +e.target.dataset.s; if (!s) return;
  state.replaySpeed = s; if (state.replay) state.replay.speed = s;
  [...$('rSpeed').children].forEach(b => b.classList.toggle('on', b === e.target));
});
$('coachZone').addEventListener('click', e => {
  const b = e.target.closest('[data-open]');
  if (b) openZone(state.pairs[+b.dataset.open]);
});

// ---------- AI engineer ----------

function updateAiInfo() {
  const s = settings();
  $('aiModel').textContent = s.key[s.provider] ? `${s.provider === 'anthropic' ? 'Claude' : 'OpenAI'} · ${s.model}` : 'No API key. Open AI settings.';
  if (state.lap) {
    // About 4 characters per token. The output cost is not known before the answer.
    const tokens = buildPrompt(state, $('question').value).length / 4, usd = cost(s.model, tokens);
    $('aiSize').textContent = `about ${Math.round(tokens / 1000)}k input tokens` + (usd == null ? '' : ` · input about $${usd.toFixed(2)}`);
  }
  $('askBtn').disabled = !s.key[s.provider] || !state.lap || state.lap === state.ref;
}

// Small markdown: headings, paragraphs, lists, tables, bold, inline code.
// Every text is escaped before tags are added, so model output cannot inject HTML.
function md(text) {
  const inline = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  const out = [];
  let para = [], list = null, table = false;
  const close = () => {
    if (para.length) out.push(`<p>${para.join('<br>')}</p>`), para = [];
    if (list) out.push(`</${list}>`), list = null;
    if (table) out.push('</table>'), table = false;
  };
  for (const line of text.split('\n')) {
    const t = line.trim();
    let m;
    if (/^\|.*\|$/.test(t)) {
      if (/^\|[\s:|-]+\|$/.test(t)) continue;               // the |---|---| line under the header
      const tag = table ? 'td' : 'th';
      if (!table) { close(); out.push('<table class="md">'); table = true; }
      out.push(`<tr>${t.slice(1, -1).split('|').map(c => `<${tag}>${inline(c.trim())}</${tag}>`).join('')}</tr>`);
    } else if ((m = t.match(/^(?:([-*])|(\d+)\.)\s+(.*)/))) {
      const kind = m[2] ? 'ol' : 'ul';
      if (list !== kind) { close(); out.push(m[2] ? `<ol start="${m[2]}">` : '<ul>'); list = kind; }
      out.push(`<li>${inline(m[3])}</li>`);
    } else if ((m = t.match(/^#{1,4}\s+(.*)/))) {
      close(); out.push(`<h4>${inline(m[1])}</h4>`);
    } else if (!t || /^-{3,}$/.test(t)) {
      close();
    } else {
      if (list || table) close();
      para.push(inline(t));
    }
  }
  close();
  return out.join('');
}

$('askBtn').addEventListener('click', async () => {
  const s = settings(), out = $('answer');
  let text = '';
  out.innerHTML = '<span class="muted">Waiting for the model…</span>';
  $('aiMeta').textContent = '';
  $('askBtn').disabled = true;
  const t0 = performance.now();
  try {
    const u = await ask({ ...s, key: s.key[s.provider], system: SYSTEM_PROMPT, prompt: buildPrompt(state, $('question').value),
      onText: t => { text += t; out.innerHTML = md(text); } });
    const usd = cost(u.model, u.input, u.output), n = x => x?.toLocaleString('en-US') ?? '?';
    $('aiMeta').textContent = [u.model, `${n(u.input)} in · ${n(u.output)} out tokens`,
      usd == null ? null : `$${usd.toFixed(3)}`, `${((performance.now() - t0) / 1000).toFixed(0)} s`].filter(Boolean).join(' · ');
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
  if (full) { drawTiles(); drawSession(); drawLaps(); drawZones(); }
  drawMap(); drawStack();
  // 3D needs a short range: a drag-zoom of 1.5 km or less.
  $('view3d').hidden = !state.range || state.range[1] - state.range[0] > 1500;
}

function options(sel, chosen) {
  const recs = [...new Set(state.entries.map(e => e.rec))];
  sel.innerHTML = recs.map(r => `<optgroup label="${recName(r).replace(/"/g, '&quot;')}">${state.entries.filter(e => e.rec === r)
    .map(e => `<option value="${e.file}" ${e.file === chosen ? 'selected' : ''}>${label(e)}</option>`).join('')}</optgroup>`).join('');
}

async function select(lapFile, refFile) {
  exitReplay();
  const find = f => state.entries.find(e => e.file === f);
  const canvases = [$('map'), $('stack')];
  canvases.forEach(c => c.classList.add('dim'));
  // Set state.lap and state.ref only when they are complete: a redraw (for example when the
  // fonts load) can come while the files load, and the map needs the delta.
  const [lap, ref] = await Promise.all([loadLap(find(lapFile)), loadLap(find(refFile))]);
  [lap.zones, ref.zones] = await Promise.all([loadZones(lap.entry), loadZones(ref.entry)]);
  computeDelta(lap, ref);
  state.lap = lap; state.ref = ref;
  state.pairs = pairZones(state.lap, state.ref); state.zone = null;
  state.range = null; state.cur = null;
  canvases.forEach(c => c.classList.remove('skel'));
  drawAll(); updateAiInfo();
  requestAnimationFrame(() => canvases.forEach(c => c.classList.remove('dim')));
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
  if (e.target.dataset.m) setMapMode(e.target.dataset.m);
});
function setMapMode(m) {
  state.mapMode = m;
  [...$('mapMode').children].forEach(b => b.classList.toggle('on', b.dataset.m === m));
  drawMap();
}
addEventListener('resize', () => drawAll(false));

// Keyboard shortcuts. Ignored while typing in a field.
addEventListener('keydown', e => {
  if (!state.lap || e.target.closest('input, textarea, select, dialog') || e.ctrlKey || e.metaKey || e.altKey) return;
  const laps = state.entries.filter(x => x.rec === state.lap.entry.rec), i = laps.indexOf(state.lap.entry);
  const go = j => { if (laps[j]) { $('lapSel').value = laps[j].file; select(laps[j].file, state.ref.entry.file); } };
  const keys = {
    ArrowUp: () => go(i - 1), ArrowDown: () => go(i + 1),
    1: () => setMapMode('delta'), 2: () => setMapMode('brake'), 3: () => setMapMode('speed'),
    l: () => openZone(worstZone()), L: () => openZone(worstZone()),
    0: () => { state.range = null; state.zone = null; drawZones(); drawAll(false); },
    r: () => state.replay ? exitReplay() : startReplay(), R: () => state.replay ? exitReplay() : startReplay(),
    // Space plays only in the replay, so it still scrolls the page at other times.
    ...(state.replay ? { ' ': playReplay } : {}),
  };
  if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
});

// Skeleton tiles until the first lap is loaded.
$('tiles').innerHTML = '<div class="tile"><div class="k skel">Loading</div><div class="v skel">0:00.000</div><div class="s skel">loading</div></div>'.repeat(6);
document.fonts.ready.then(() => drawAll(false));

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
