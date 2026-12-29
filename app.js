'use strict';
/* Fucci track viewer: the page. Reads a movie, a Fucci_Tools results table and (optionally) the analysis page's phase calls,
   checks that they belong together, and shows each cell in its movie beside its trace. Helpers are in plot.js, the TIFF reader
   in tiff.js, and everything to do with drawing a cell from a movie in viewer.js. */

const LEN = 9;            // channel number for the cilia Length column, as on the analysis page
const PAD = 3;            // frames shown before and after each track
const ROLES = [
  { k: 'cyan', name: 'Cyan', def: 1 }, { k: 'green', name: 'Green', def: 2 }, { k: 'red', name: 'Red', def: 3 },
  { k: 'fred', name: 'Far-red', def: 0 }, { k: 'bright', name: 'Bright', def: 4 },
];
// the reporters, as on the analysis page, and what the blue channel is in each: a constant nuclear marker finds the nucleus by
// itself; cilia are not the nucleus, so they are never used to find it nor hidden with the background
const BLUE = { sa: null, ca: null, h2bsa: { name: 'H2B', nucleus: true }, h1ca: { name: 'H1.0', nucleus: true }, qucci: { name: 'p27K⁻' }, arl: { name: 'Arl13b', cilia: true } };
const blue = () => BLUE[$('reporter').value] || {};
const CALL_COL = { R: 'red', Y: 'yellow', G: 'green', B: 'blue', W: 'white' };
const PW = 1000, PM = { l: 46, r: 10 };   // the trace's width and margins: the film strip lines up with them

const V = { on: { green: true, red: true }, grey: false, split: false };   // the image, as in the simulator: channels shown, Colour or Grey, Split
let T = null, ranges = null;              // the movie
let table = null;                         // { name, tracks, chans, images }
let calls = null;                         // { name, map: "image|track|frame" → call, names: call → phase }
let sent = null, want = null;             // from the analysis page: { csv, dt, cal, ch }, and the cell to show
let match = null;
let cell = null, C = null, k = 0;         // the cell shown, its crops, and the position in them
let job = 0, timer = 0;                   // job: goes up when another cell is chosen, so an unfinished read stops

/* ---------------- reading tables ---------------- */
const stem = s => String(s).replace(/\.(ome\.)?(tiff?|nd2|czi|lif|csv|xls|txt)$/i, '').trim().toLowerCase();
const tch = r => sent ? sent.ch[r.k] || 0 : r.def;   // the table's channel for a colour
const callOf = (t, f) => calls && calls.map.get(t.key + '|' + (f - t.off));
function readTable(name, text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) throw new Error('no data rows');
  const delim = lines[0].includes('\t') ? '\t' : ',', split = l => l.split(delim).map(s => s.trim().replace(/^"(.*)"$/, '$1'));
  const hdr = split(lines[0]), ix = (...n) => hdr.findIndex(h => n.some(q => q.toLowerCase() === h.toLowerCase()));
  const iT = ix('Track'), iF = ix('Frame', 'Slice'), iX = ix('X'), iY = ix('Y'), iI = ix('Image_ID'), iC = ix('Call'), iP = ix('Phase');
  if (iT < 0 || iF < 0 || iX < 0 || iY < 0) throw new Error('needs Track, Frame (or Slice), X and Y columns');
  const rows = lines.slice(1).map(split);
  if (iC >= 0 && iP >= 0) {
    const map = new Map(), names = new Map();
    for (const v of rows) { map.set([iI >= 0 ? v[iI] : '', v[iT], +v[iF]].join('|'), v[iC]); names.set(v[iC], v[iP]); }
    calls = { name, map, names };
    return;
  }
  const cols = hdr.map((h, j) => [/^Ch(\d+)_Mean$/i.exec(h), j]).filter(q => q[0]).map(([m, j]) => [+m[1], j]), iL = ix('Length');
  if (iL >= 0) cols.push([LEN, iL]);
  const by = new Map();
  for (const v of rows) {
    const f = +v[iF], x = +v[iX], y = +v[iY];
    if (!v[iT] || ![f, x, y].every(Number.isFinite)) continue;
    const image = iI >= 0 ? v[iI] : '', key = image + '|' + v[iT];
    if (!by.has(key)) by.set(key, { key, image, name: v[iT], rows: new Map() });
    const r = by.get(key).rows;
    if (!r.has(f)) r.set(f, [x, y, ...cols.map(([, j]) => parseFloat(v[j]))]);   // a frame recorded twice keeps its first row
  }
  const tracks = [...by.values()].map(t => {
    const fr = [...t.rows.keys()].sort((a, b) => a - b), q = fr.map(f => t.rows.get(f));
    return { key: t.key, image: t.image, name: t.name, frames: fr, x: q.map(r => r[0]), y: q.map(r => r[1]), ch: Object.fromEntries(cols.map(([c], i) => [c, q.map(r => r[i + 2])])) };
  });
  if (!tracks.length) throw new Error('no tracks');
  for (const t of tracks) t.off = tracks.some(q => q.image === t.image && q.frames[0] === 0) ? 1 : 0;   // TrackMate counts frames from 0
  for (const t of tracks) if (t.off) t.frames = t.frames.map(f => f + 1);
  const used = cols.map(c => c[0]).filter(c => tracks.some(t => t.ch[c].some(v => v > 0)));
  table = { name, tracks, chans: used, images: [...new Set(tracks.map(t => t.image))] };
}
// the reporter, where the table says: a simulator table names it, cilia lengths mean Arl13b, and file names often say
function guessReporter() {
  const s = table.images.join(' ') + ' ' + table.name, sim = /FucciSim_([a-z0-9]+)_/i.exec(s);
  const g = sent && sent.preset in BLUE ? sent.preset : sim && sim[1].toLowerCase() in BLUE ? sim[1].toLowerCase() : table.chans.includes(LEN) || /arl13b/i.test(s) ? 'arl' : /h2b/i.test(s) ? 'h2bsa' : /h1\.0/i.test(s) ? 'h1ca' : /qucci/i.test(s) ? 'qucci' : '';
  if (g) $('reporter').value = g;
}
const nameOrder = (a, b) => parseInt(a.name, 10) - parseInt(b.name, 10) || (a.name < b.name ? -1 : 1);
const imageTracks = () => table ? table.tracks.filter(t => t.image === $('image').value).sort(nameOrder) : [];

/* ---------------- loading ---------------- */
let warns = [];
async function addFiles(files) {
  warns = []; $('example').value = '';
  let newMovie = false, newTable = false;
  for (const f of files) {
    try {
      if (/\.tiff?$/i.test(f.name)) {
        status(`Reading ${f.name}…`);
        const t = await tiffInfo(f);
        ranges = await displayRanges(t); T = t; newMovie = true;
      } else {
        const before = table;
        readTable(f.name, await f.text());
        if (table !== before) { newTable = true; sent = want = null; }
      }
    } catch (e) { warns.push(`${f.name}: ${e.message}`); }
  }
  if (newMovie) calibrate();
  if (newTable || newMovie) await loaded(newTable);
  else { summary(); draw(); }
}
// the movie's own calibration, or else the analysis page's
function calibrate() {
  if (!T) { if (sent) { $('cal').value = sent.cal; $('dt').value = sent.dt; } return; }
  const cal = T.cal > 0 ? +T.cal.toFixed(4) : 0, dt = T.finterval > 0 ? +(T.finterval / 60).toFixed(2) : 0, off = (a, b) => Math.abs(a / b - 1) > 0.02;
  if (cal || sent) $('cal').value = cal || sent.cal; else { $('cal').value = 1; warns.push('The movie does not give its pixel size: enter it under Calibration.'); }
  if (dt || sent) $('dt').value = dt || sent.dt; else warns.push('The movie does not give its time step: enter it under Calibration.');
  if (sent && cal && off(sent.cal, cal)) warns.push(`The analysis page has ${sent.cal} µm/px, but the movie says ${cal}.`);
  if (sent && dt && off(sent.dt, dt)) warns.push(`The analysis page has a time step of ${sent.dt} min, but the movie says ${dt}.`);
}
async function loaded(newTable) {
  if (newTable) guessReporter();
    const imgs = table ? table.images : [], same = want && newTable && imgs.includes(want.image) ? want.image : T && imgs.find(i => stem(i) === stem(T.name));
    if (newTable) $('image').innerHTML = imgs.map(i => `<option value="${esc(i)}">${esc(i || table.name)}</option>`).join('');
    if (same) $('image').value = same;
    $('imageCtl').hidden = imgs.length < 2;
    await newPair();
}
// the example's crops, for its own table or for the same tracks sent by the analysis page
async function loadExample() {
  try {
    warns = []; status('Loading the example…');
    const t = await EXAMPLE.open(), keep = sent && table && table.images.includes(t.image);
    T = t; ranges = t.ranges;
    if (!keep) { sent = want = null; readTable('example', t.csv); readTable('example', t.calls); }
    calibrate(); await loaded(!keep);
  } catch (e) { warns = [e.message]; summary(); }
}
// crops only cover their own movie's tracks
const wrongCrops = () => !!T && !!T.crops && !!table && $('image').value !== T.image;
async function newPair() {
  cell = C = match = null; job++; stop();
  if (T && table && !T.crops) {
    status('Checking the tracks against the movie…');
    match = await matchMovie(T, imageTracks(), table.chans.filter(c => c !== LEN));
  }
  buildChannels(); summary(); draw();
  const first = imageTracks();
  if (T && first.length && !wrongCrops()) await show(want && first.find(t => t.image === want.image && t.name === want.name) || first.find(t => /[a-z]$/i.test(t.name)) || first[0]);
}
const status = s => { $('dataSummary').textContent = s; };
const good = () => match && match.score >= 0.9;
function verdict() {
  if (wrongCrops()) return `<div class="warn">These tracks are from <b>${esc($('image').value)}</b>: choose that movie.</div>`;
  if (T && T.crops) return '<div>Example: crops around each cell, compressed. For looking at, not measuring.</div>';
  if (!match) return '';
  const m = match, lost = m.out > 0.01 ? ` ${Math.round(100 * m.out)}% of the points are outside the movie.` : '';
  if (!Number.isFinite(m.score)) return `<div class="warn">Not enough intensities to check that the tracks match this movie.${lost}</div>`;
  if (m.shift) return `<div class="warn">The tracks fit better one frame ${m.shift < 0 ? 'earlier' : 'later'} (r = ${fx(m.score, 3)} as they are).${lost}</div>`;
  if (good()) return `<div><span class="good">✓</span> Tracks match the movie (r = ${fx(m.score, 3)})${lost ? `<span class="warn">.${lost}</span>` : ''}</div>`;
  const img = $('image').value;
  if (img && stem(img) !== stem(T.name)) return `<div class="warn">These tracks are from <b>${esc(img)}</b>: choose that movie.</div>`;
  return `<div class="warn"><b>The tracks do not match this movie</b> (r = ${fx(m.score, 3)}). It may be another movie, or cropped, resized or drift-corrected after tracking.${lost}</div>`;
}
function summary() {
  const row = (ok, what, name) => `<div class="inrow"><span class="${ok ? 'ok' : 'todo'}">${ok ? '✓' : '○'}</span> ${what}${name ? `: <span class="fname">${esc(name)}</span>` : ''}</div>`;
  $('inputs').innerHTML = row(T, 'Movie (TIFF)', T && (T.crops ? 'example' : T.name)) + row(table, 'Results table', table && table.name) + row(calls, 'Phase calls (optional)', calls && calls.name);
  const n = imageTracks().length;
  $('dataSummary').innerHTML = (T ? `<b>${T.W} × ${T.H}</b> px · ${T.channels} channel${T.channels === 1 ? '' : 's'} · ${T.frames} frames${T.slices > 1 ? ` · ${T.slices} slices, maximum projection` : ''}` : '') +
    (n ? `<div><b>${n}</b> tracks</div>` : '') + verdict() + warns.map(w => `<div class="warn">${esc(w)}</div>`).join('') +
    (n && !$('reporter').value ? '<div class="warn">Choose the reporter under Calibration, so the nucleus is found from the right channels.</div>' : '') +
    (calls && n && !imageTracks().some(t => t.frames.some(f => callOf(t, f) !== undefined)) ? '<div class="warn">None of the phase calls are for these tracks.</div>' : '');
}

/* ---------------- channels ---------------- */
// colours as in the Fucci_Tools profile, unless the check found the table's channels in another order in the movie
function buildChannels() {
  const n = T ? T.channels : 4, at = c => { const b = good() && match.best.find(q => q.ch === c && q.r > 0.9); return b ? b.c + 1 : c <= n ? c : 0; };
  $('chmap').innerHTML = '<span></span><span class="h">colour</span><span class="h">channel</span><span class="h" title="Set once for the whole movie, so dim nuclei look dim">brightness</span>' + ROLES.map(r => {
    const v = r.k === 'cyan' && /^(sa|ca)$/.test($('reporter').value) ? 0 : at(tch(r));   // two-colour reporters have no blue
    return `<span class="dot" style="background:${col(r.k)}"></span><span>${r.name}</span><select id="ch-${r.k}" aria-label="${r.name} channel">${Array.from({ length: n + 1 }, (_, c) => `<option value="${c}"${c === v ? ' selected' : ''}>${c ? 'Ch' + c : '–'}</option>`).join('')}</select><input type="range" id="br-${r.k}" aria-label="${r.name} brightness" min="-3" max="3" step="0.25" value="0">`;
  }).join('');
}
const channels = all => ROLES.filter(r => +$('ch-' + r.k).value && (all || V.on[r.k]))
  .map((r, i, a) => ({ role: r.k, name: r.k === 'cyan' && blue().name || r.name, c: +$('ch-' + r.k).value - 1, gain: 2 ** +$('br-' + r.k).value, dim: !all && r.k === 'bright' && a.length > 1 ? 0.35 : 1, free: r.k === 'cyan' && !!blue().cilia })).sort((a, b) => a.c - b.c);   // brightfield under fluorescence is dimmed
// the simulator's channel bar and keys
function channelBar() {
  const bar = $('channelbar'); if (!bar) return;
  const seg = (k, on, nm, tip) => `<button type="button" data-view="${k}" aria-pressed="${on}" title="${tip}">${nm}</button>`;
  bar.innerHTML = channels(true).map(c => `<button type="button" class="chbtn" data-role="${c.role}" aria-pressed="${!!V.on[c.role]}" title="Show or hide (key ${c.c + 1})"><span class="sw" style="--c:${roleCss(c.role)}"></span>C${c.c + 1} <span class="fl">${c.name}</span></button>`).join('') +
    `<span class="seg">${seg('colour', !V.grey, 'Colour', 'Each channel in its colour')}${seg('grey', V.grey, 'Grey', 'Channels in grey')}${seg('split', V.split, 'Split', 'Each channel on its own (key S)')}</span>`;
}
const roleCss = k => `rgb(${(V.grey ? IMG_RGB.bright : IMG_RGB[k]).join()})`;
function montageBar() {
  const el = $('mchan'); if (!el) return;
  el.innerHTML = channels(true).map(c => `<button type="button" class="chbtn" data-mrole="${c.role}" aria-pressed="${!!M.on[c.role]}" title="Show or hide in the montage"><span class="sw" style="--c:rgb(${IMG_RGB[c.role].join()})"></span>C${c.c + 1} <span class="fl">${c.name}</span></button>`).join('');
}
function setView(k, role) {
  if (role) V.on[role] = !V.on[role]; else if (k === 'split') V.split = !V.split; else V.grey = k === 'grey';
  channelBar(); frame();
}

/* ---------------- one cell ---------------- */
const num = (id, d) => { const v = parseFloat($(id).value); return v > 0 ? v : d; };
const px = um => Math.min(400, Math.max(16, 2 * Math.round(um / num('cal', 1) / 2)));
const viewSize = () => px(num('crop', 30)), cropSize = () => Math.max(px(60), viewSize());   // at least 60 µm is read, to find the nucleus against its background
// the montage's settings; every: show every nth frame, 0 = as many as make about 14 pictures
const M = { on: { green: true, red: true }, grey: false, every: 0, rows: 'merge', only: true, outline: true, labels: true, phase: true, bar: true, white: false };
const montageAt = () => { const at = C.path.map((p, i) => i).filter(i => C.path[i].i >= 0), n = M.every || Math.max(1, Math.ceil(at.length / 14)); return { n, at: at.filter((_, i) => i % n === 0) }; };
// the channels that mark the nucleus: not brightfield, nor cyan when it is the cilia
const outline = () => {
  if (!C || !C.px.every(Boolean)) return;
  const all = channels(true), cy = all.find(c => c.role === 'cyan'), use = all.filter(c => c.role !== 'bright' && (c !== cy || (blue().name && !c.free)));
  C.seg = segmentTrack(C, use.map(c => c.c), ranges, num('cal', 1), cy && blue().nucleus ? cy.c : -1);
};
async function show(t) {
  const me = ++job, live = () => me === job;
  stop(); cell = t; C = null; k = 0;
  if (!t || !T || wrongCrops()) { cell = null; draw(); return; }
  const path = trackPath(t, PAD, T.frames);
  if (!path.length) { draw(); return; }
  k = Math.max(0, path.findIndex(p => p.i >= 0));
  C = { size: cropSize(), view: viewSize(), path, px: path.map(() => null) };
  draw();
  try {
    let from = T;
    if (T.crops) { const s = await EXAMPLE.sheets(t.name); if (!live()) return; from = { ...T, region: (...a) => EXAMPLE.region(a[0], s, ...a.slice(1)) }; }
    await loadCrops(from, path, cropSize(), [k], (crops, done, total) => {
      C = crops; C.view = viewSize();
      if (done === 1) frame();
      $('reading').textContent = done < total ? `reading ${Math.round(100 * done / total)}%` : '';
      if (done === total) { outline(); frame(); strip(); }
    }, live);
  } catch (e) { if (live()) { warns = [`The movie could not be read (${e.message}). If it was moved or changed, choose it again.`]; summary(); } }
}
const family = t => {
  const all = imageTracks();
  return [all.find(q => /[a-z]$/i.test(t.name) && q.name === t.name.slice(0, -1)), all.filter(q => q.name.length === t.name.length + 1 && q.name.startsWith(t.name) && /[a-z]$/i.test(q.name))];
};
const link = t => `<button type="button" class="mini" data-cell="${esc(t.key)}">${esc(t.name)}</button>`;

function draw() {
  const el = $('v-cell'), list = imageTracks();
  if (!T || !table || wrongCrops()) { el.innerHTML = `<div class="panel empty">${table ? `Now choose the movie${want || table.images.length === 1 ? `: ${esc(stem(want ? want.image : $('image').value) || '')}` : ''} (TIFF).${table.images.includes('280316_weekend_xy10.nd2') && !(T && T.crops) ? '<br><button type="button" class="mini" id="useEx">or use the example\'s crops of xy10</button>' : ''}` : 'Load a movie and its results table, or the example.'}</div>`; $('v-cells').innerHTML = $('v-trace').innerHTML = ''; if ($('useEx')) $('useEx').onclick = loadExample; return; }
  if (cell && C) {
    const [mum, kids] = family(cell), dt = num('dt', 20) / 60, last = cell.frames[cell.frames.length - 1], i = list.indexOf(cell);
    const key = calls ? `<span class="callkey">${[...calls.names].filter(q => CALL_COL[q[0]]).sort((a, b) => 'BRYGW'.indexOf(a[0]) - 'BRYGW'.indexOf(b[0])).map(([c, nm]) => `<span><i style="background:${col(CALL_COL[c])}"></i>${esc(nm)}</span>`).join('')}</span>` : '';
    el.innerHTML = `<div class="viewhead"><b>Cell ${esc(cell.name)}</b><span class="sub">frames ${cell.frames[0]}–${last} · ${fx((last - cell.frames[0]) * dt, 1)} h</span>${mum ? `<span class="sub">mother ${link(mum)}</span>` : ''}${kids.length ? `<span class="sub">daughter${kids.length > 1 ? 's' : ''} ${kids.map(link).join(' ')}</span>` : ''}<span class="sub" id="reading"></span>
        <span class="tools"><button type="button" class="mini" id="prev"${i > 0 ? '' : ' disabled'}>‹ Prev</button> <button type="button" class="mini" id="next"${i < list.length - 1 ? '' : ' disabled'}>Next ›</button></span></div>
      <div id="viewwrap"><canvas id="main" aria-label="The cell in its movie"></canvas></div>
      <div class="panel player"><button type="button" class="mini primary" id="play" title="Play or pause (space bar)">▶ Play</button><button type="button" class="mini" id="back" aria-label="Back one frame" title="Left arrow">‹</button><button type="button" class="mini" id="fwd" aria-label="Forward one frame" title="Right arrow">›</button>
        <input type="range" id="pos" aria-label="Frame" min="0" max="${C.path.length - 1}" value="${k}"></div>
      <div class="panel channelbar" id="channelbar" aria-label="Image channels"></div>`;
    $('v-trace').innerHTML = card('Trace', 'each channel scaled 0–1 · click or drag to move', figTools('pTrace', 'Trace_' + cell.name),
      `${key ? `<div class="ctlrow">${key}</div>` : ''}<div class="lined" id="lined"><div id="trace">${trace()}</div><div id="cursor"></div></div>`) +
      card('Montage', '<span id="mnote"></span>', `<button type="button" class="mini" id="stripPng" title="As shown, at 240 pixels per picture">Export PNG</button>`,
        `<div class="ctlrow" id="mchan"></div><div class="ctlrow" id="mset"><label>Every <input type="number" data-m="every" min="1" step="1"> frames</label>
          <label>Rows <select data-m="rows">${[['merge', 'Merge'], ['each', 'Each channel'], ['both', 'Each channel + merge']].map(([v, t]) => `<option value="${v}"${M.rows === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
          ${[['only', 'Nucleus only', 'Hides the green and red outside the nucleus. Cilia and brightfield are left whole'], ['grey', 'Grey', 'Channels in grey. A merge row stays in colour'], ['outline', 'Outline', 'Grey: found in that frame. Brown: estimated from the frames around it'], ['phase', 'Phases', ''], ['labels', 'Labels', 'Times and channel names'], ['bar', 'Scale bar', ''], ['white', 'White background', '']].filter(q => q[0] !== 'phase' || calls).map(([v, t, tip]) => `<label title="${tip}"><input type="checkbox" data-m="${v}"${M[v] ? ' checked' : ''}> ${t}</label>`).join('')}</div>
        <div class="lined" id="mbox"><canvas id="strip"></canvas><div id="here"></div></div>`);
    const go = d => { const n = list[list.indexOf(cell) + d]; if (n) show(n); };
    $('prev').onclick = () => go(-1); $('next').onclick = () => go(1);
    $('play').onclick = play; $('back').onclick = () => { stop(); step(-1); }; $('fwd').onclick = () => { stop(); step(1); };
    $('pos').oninput = e => { stop(); k = +e.target.value; frame(); };
    $('stripPng').onclick = () => { const cv = document.createElement('canvas'); montage(cv, 240); cv.toBlob(b => download(`Montage_${cell.name}.png`, b)); };
    $('mset').onchange = e => { const q = e.target, m = q.dataset.m; M[m] = q.type === 'checkbox' ? q.checked : m === 'every' ? Math.max(1, Math.round(+q.value) || 1) : q.value; strip(); };
    $('mchan').onclick = e => { const b = e.target.closest('[data-mrole]'); if (b) { M.on[b.dataset.mrole] = !M.on[b.dataset.mrole]; montageBar(); strip(); } };
    $('mbox').onclick = e => { const { at, left } = mLayout(), b = $('strip').getBoundingClientRect(), q = at[Math.floor((e.clientX - b.left) / b.width * (at.length + left) - left)]; if (q !== undefined) { stop(); k = q; frame(); } };
    const seek = e => { const b = $('lined').getBoundingClientRect(), u = ((e.clientX - b.left) / b.width * PW - PM.l) / (PW - PM.l - PM.r); stop(); k = Math.max(0, Math.min(C.path.length - 1, Math.floor(u * C.path.length))); frame(); };
    $('lined').onpointerdown = e => { $('lined').setPointerCapture(e.pointerId); seek(e); };
    $('lined').onpointermove = e => { if (e.buttons) seek(e); };
    channelBar(); montageBar(); frame(); strip();
  } else { el.innerHTML = '<div class="panel empty">Choose a cell.</div>'; $('v-trace').innerHTML = ''; }
  const dt = num('dt', 20) / 60, at = $('cellTbl') ? $('cellTbl').parentElement.scrollTop : 0;
  $('v-cells').innerHTML = card('Cells', 'click a row', '', `<div class="tblwrap"><table class="tbl" id="cellTbl"><thead><tr><th>Cell</th><th>frames</th><th>hours</th></tr></thead><tbody>` +
    list.map(t => { const a = t.frames[0], b = t.frames[t.frames.length - 1]; return `<tr data-cell="${esc(t.key)}"${t === cell ? ' class="on"' : ''}><td>${esc(t.name)}</td><td>${a}–${b}</td><td>${fx((b - a) * dt, 1)}</td></tr>`; }).join('') + '</tbody></table></div>');
  $('cellTbl').parentElement.scrollTop = at;
}

// each position in the path has an equal share of the width, so the trace, the film strip and the cursor line up
function trace() {
  const dt = num('dt', 20) / 60, f0 = cell.frames[0], X = cell.frames.map(f => (f - f0) * dt), a = (C.path[0].f - f0 - 0.5) * dt, b = (C.path[C.path.length - 1].f - f0 + 0.5) * dt;
  const layers = [], legend = [], cil = table.chans.includes(LEN);
  const line = (v, c, nm, dash, lo0) => {
    const ok = v.filter(Number.isFinite), lo = lo0 ?? Math.min(...ok), hi = Math.max(...ok);
    if (!(hi > lo)) return;
    layers.push({ line: true, x: X, y: v.map(q => (q - lo) / (hi - lo)), c, w: 1.6, dash }); legend.push([c, nm]);
  };
  for (const r of ROLES) if (r.k !== 'bright' && tch(r) && table.chans.includes(tch(r)) && !(r.k === 'cyan' && cil)) line(cell.ch[tch(r)], col(r.k), r.k === 'cyan' && blue().name || r.name);
  if (cil) line(cell.ch[LEN].map(v => v > 0 ? v : NaN), col('cyan'), 'Cilia length', '5 3', 0);
  let y0 = -0.03;
  if (calls) {
    const rects = cell.frames.map((f, i) => [X[i] - dt / 2, X[i] + dt / 2, -0.15, -0.05, CALL_COL[callOf(cell, f)]]).filter(r => r[4]).map(r => [...r.slice(0, 4), col(r[4])]);
    if (rects.length) { layers.push({ rects }); y0 = -0.18; }
  }
  return svgPlot({ id: 'pTrace', w: PW, h: 250, m: { ...PM, t: 8, b: 38 }, x: { min: a, max: b, label: 'Time (h)' }, y: { min: y0, max: 1.18, ticks: [0, 0.5, 1], label: 'Scaled intensity' }, layers, legend });
}
/* The montage: the cell at regular intervals in one row, or one row per channel, with the phase and time underneath. It has
   its own channel buttons. Sizes are in units of one picture's width. */
function mLayout() {
  const on = channels(true).filter(c => M.on[c.role]).map(c => ({ ...c, free: c.free || c.role === 'bright' })), rows = [], fluo = on.filter(c => c.role !== 'bright');
  if (M.rows !== 'merge') for (const c of on) rows.push({ name: c.name, chans: [c], grey: M.grey });
  if (M.rows === 'both' && fluo.length) rows.push({ name: 'Merge', chans: fluo, grey: false });   // brightfield keeps to its own row
  if (M.rows === 'merge' && on.length) rows.push({ name: '', chans: on.map(c => c.role === 'bright' && on.length > 1 ? { ...c, dim: 0.35 } : c), grey: M.grey });
  const { n, at } = montageAt(), phase = M.phase && calls;
  return { n, at, rows, left: M.labels && rows.length > 1 ? 0.85 : 0, phase, foot: (phase ? 0.1 : 0) + (M.labels ? 0.26 : 0) };
}
const barUm = () => num('crop', 30) >= 40 ? 10 : 5;
function montage(cv, w) {
  const { at, rows, left, phase, foot } = mLayout(), g = cv.getContext('2d'), gap = Math.max(1, Math.round(w / 40)), s = w - gap, x0 = Math.round(left * w), ink = M.white ? '#000000' : '#d9d9d9';
  cv.width = x0 + at.length * w - gap; cv.height = Math.max(1, rows.length * w - gap + Math.round(foot * w));
  g.fillStyle = M.white ? '#ffffff' : '#161616'; g.fillRect(0, 0, cv.width, cv.height);
  g.font = `${w * 0.19}px Roboto, Helvetica, Arial, sans-serif`;
  rows.forEach((row, j) => {
    const y = j * w;
    at.forEach((q, i) => {
      const x = x0 + i * w, seg = C.seg && C.seg[q];
      g.fillStyle = '#000'; g.fillRect(x, y, s, s);
      if (C.px[q]) paintCrop(g, C, q, row.chans, ranges, x, y, s, row.grey, M.only && seg ? seg.m : null);
      if (M.outline && seg) { g.save(); g.beginPath(); g.rect(x, y, s, s); g.clip(); g.strokeStyle = seg.est ? '#a5814d' : '#9a9a9a'; g.lineWidth = w / 80; traceMask(g, C, seg.m, x, y, s); g.restore(); }
    });
    if (left) { g.fillStyle = ink; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText(row.name, x0 - w * 0.08, y + s / 2); }
  });
  const base = rows.length * w;
  g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  at.forEach((q, i) => {
    const x = x0 + i * w, f = C.path[q].f, call = phase && CALL_COL[callOf(cell, f)];
    if (call) { g.fillStyle = col(call); g.fillRect(x, base, s, w * 0.07); }
    if (M.labels) { g.fillStyle = ink; g.fillText(fx((f - cell.frames[0]) * num('dt', 20) / 60, 1) + ' h', x + s / 2, base + w * (phase ? 0.3 : 0.2)); }
  });
  if (M.bar && rows.length) {   // on the last picture
    const L = barUm() / num('cal', 1) * s / Math.min(C.view, C.size), h = Math.max(2, w * 0.035);
    g.fillStyle = '#ffffff'; g.fillRect(x0 + at.length * w - gap - w * 0.07 - L, (rows.length - 1) * w + s - w * 0.07 - h, L, h);
  }
}
function strip() {
  const cv = $('strip'); if (!cv || !C || !C.x0 || !C.px.every(Boolean)) return;
  const { n, at, left, rows } = mLayout(), dpr = window.devicePixelRatio || 1, w = Math.min(130, $('mbox').clientWidth / (at.length + left));
  montage(cv, Math.max(8, Math.round(w * dpr)));
  cv.style.width = Math.min($('mbox').clientWidth, cv.width / dpr) + 'px';
  $('mset').querySelector('[data-m=every]').value = n;
  const est = C.seg ? at.filter(q => C.seg[q] && C.seg[q].est).length : 0;
  $('mnote').textContent = !rows.length ? 'no channels are switched on' : `${at.length} pictures${M.bar ? ` · bar ${barUm()} µm` : ''}${(M.only || M.outline) && est ? ` · nucleus estimated in ${est}` : ''} · click to go to a frame`;
  here();
}
function here() {
  const el = $('here'); if (!el || !C || !C.x0) return;
  const { n, at, left, rows } = mLayout(); let i = -1; at.forEach((q, j) => { if (q <= k && k < q + n) i = j; });
  el.hidden = i < 0 || !rows.length; if (el.hidden) return;
  const w = $('strip').clientWidth / (at.length + left); Object.assign(el.style, { left: `${(left + i) * w}px`, top: '0', width: `${w}px`, height: `${rows.length * w}px` });
}
// Split: every channel in its own panel, 2 × 2 for four
function panels() {
  if (!V.split) return [{ chans: channels(), grey: V.grey, bar: true }];
  const all = channels(true);
  return all.map((c, i) => ({ chans: [c], grey: V.grey, label: `C${c.c + 1}  ${c.name}`, col: roleCss(c.role), bar: i === all.length - 1 }));
}
function frame() {
  const cv = $('main'); if (!cv || !C) return;
  const dpr = window.devicePixelRatio || 1, W = Math.round(cv.clientWidth * dpr), g = cv.getContext('2d'), p = C.path[k], font = (n, b = '') => { g.font = `${b} ${n * dpr}px Roboto, system-ui, sans-serif`; };
  if (cv.width !== W) cv.width = cv.height = W;
  const ps = panels(), nc = Math.ceil(Math.sqrt(ps.length)), nr = Math.ceil(ps.length / nc), gap = nc > 1 ? 2 * dpr : 0, size = (W - gap * (nc - 1)) / nc, top = (W - nr * size - gap * (nr - 1)) / 2;
  g.fillStyle = nc > 1 ? '#161616' : '#000'; g.fillRect(0, 0, W, W);
  ps.forEach((pn, q) => {
    const ox = q % nc * (size + gap), oy = top + Math.floor(q / nc) * (size + gap), z = size / Math.min(C.view, C.size), so = (C.size - Math.min(C.view, C.size)) >> 1;
    g.save(); g.beginPath(); g.rect(ox, oy, size, size); g.clip();
    g.fillStyle = '#000'; g.fillRect(ox, oy, size, size);
    if (C.px[k]) paintCrop(g, C, k, pn.chans, ranges, ox, oy, size, pn.grey);
    const seg = C.seg && C.seg[k];
    if (seg && $('outl').checked) { g.strokeStyle = seg.est ? '#ffb35c' : '#ffffff'; g.globalAlpha = 0.7; g.lineWidth = dpr; traceMask(g, C, seg.m, ox, oy, size); g.globalAlpha = 1; }
    if ($('marks').checked && C.x0) {
      font(12); g.lineWidth = 1.2 * dpr; g.shadowColor = '#000'; g.shadowBlur = 3 * dpr;   // readable on brightfield too
      for (const t of imageTracks()) {
        const i = t === cell ? p.i : t.frames.indexOf(p.f);
        if (t !== cell && i < 0) continue;
        const x = ((t === cell ? p.x : t.x[i]) - C.x0[k] - so + 0.5) * z, y = ((t === cell ? p.y : t.y[i]) - C.y0[k] - so + 0.5) * z;
        if (x < 0 || y < 0 || x > size || y > size) continue;
        g.strokeStyle = g.fillStyle = t === cell ? '#ffffff' : '#ffdc32';
        if (t === cell && i < 0) g.setLineDash([4 * dpr, 4 * dpr]);   // no point in this frame: before, after or in a gap of the track
        g.beginPath(); g.arc(ox + x, oy + y, 6 * dpr, 0, 7); g.stroke(); g.setLineDash([]);
        g.fillText(t.name, ox + x + 9 * dpr, oy + y - 6 * dpr);
      }
    }
    g.shadowBlur = 0;
    if (pn.label) {
      font(11, '600'); const tw = g.measureText(pn.label).width, lx = ox + 6 * dpr, ly = oy + size - 6 * dpr;
      g.fillStyle = 'rgba(0,0,0,0.7)'; g.fillRect(lx, ly - 15 * dpr, tw + 8 * dpr, 15 * dpr);
      g.fillStyle = pn.col; g.fillText(pn.label, lx + 4 * dpr, ly - 4 * dpr);
    }
    if (pn.bar) {
      const um = num('crop', 30) >= 40 ? 10 : 5, L = um / num('cal', 1) * z, pad = 10 * dpr;
      g.shadowColor = '#000'; g.shadowBlur = 3 * dpr; g.fillStyle = '#f0f0f0'; g.fillRect(ox + size - pad - L, oy + size - pad - 3 * dpr, L, 3 * dpr);
      font(11); g.textAlign = 'center'; g.fillText(um + ' µm', ox + size - pad - L / 2, oy + size - pad - 8 * dpr); g.textAlign = 'start';
    }
    g.restore();
  });
  const call = calls && calls.names.get(callOf(cell, p.f)), f0 = cell.frames[0], f1 = cell.frames[cell.frames.length - 1];
  const now = `t = ${fx((p.f - f0) * num('dt', 20) / 60, 1)} h   frame ${p.f}${p.f < f0 ? '   before the track' : p.f > f1 ? '   after the track' : p.i < 0 ? '   gap in the track' : call ? '   ' + call : ''}`;
  font(12); g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(8 * dpr, 8 * dpr, g.measureText(now).width + 8 * dpr, 18 * dpr);
  g.fillStyle = '#f0f0f0'; g.fillText(now, 12 * dpr, 22 * dpr);
  $('pos').value = k; $('pos').setAttribute('aria-valuetext', now);
  here();
  $('cursor').style.left = `${100 * (PM.l + (k + 0.5) / C.path.length * (PW - PM.l - PM.r)) / PW}%`;
}

/* ---------------- playing ---------------- */
const step = d => { if (C) { k = (k + d + C.path.length) % C.path.length; frame(); } };
function stop() { clearInterval(timer); timer = 0; if ($('play')) $('play').textContent = '▶ Play'; }
function play() {
  if (timer) { stop(); return; }
  if (!C) return;
  $('play').textContent = '❚❚ Pause';
  timer = setInterval(() => { if (C.px[(k + 1) % C.path.length]) step(1); }, 1000 / num('fps', 8));   // waits for frames still being read
}

/* ---------------- wiring ---------------- */
$('example').addEventListener('change', e => { if (e.target.value) loadExample(); });
$('drop').addEventListener('click', () => $('file').click());
$('drop').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } });
$('file').addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) addFiles(f); });
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
for (const ev of ['dragenter', 'dragover']) window.addEventListener(ev, e => { if (hasFiles(e)) { e.preventDefault(); $('drop').classList.add('over'); } });
window.addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
window.addEventListener('drop', e => { if (!hasFiles(e)) return; e.preventDefault(); $('drop').classList.remove('over'); if (e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]); });
$('controls').addEventListener('input', e => { if (/^br-|^marks$|^outl$/.test(e.target.id)) { frame(); strip(); } });
$('controls').addEventListener('change', e => {
  const id = e.target.id;
  if (id === 'image') newPair();
  else if (id === 'reporter') { buildChannels(); outline(); summary(); const at = k; stop(); draw(); k = at; frame(); }
  else if (/^ch-/.test(id)) { channelBar(); montageBar(); outline(); frame(); strip(); }
  else if (id === 'fps' && timer) { stop(); play(); }
  else if (id === 'dt') { const at = k; draw(); k = at; frame(); }
  else if ((id === 'crop' || id === 'cal') && cell) { const f = C ? C.path[k].f : 0; show(cell); if (C && f) { k = Math.max(0, C.path.findIndex(p => p.f === f)); frame(); } }
});
document.addEventListener('click', e => {
  const v = e.target.closest('[data-view], [data-role].chbtn');
  if (v) { setView(v.dataset.view, v.dataset.role); return; }
  const b = e.target.closest('[data-cell]'), t = b && table && table.tracks.find(q => q.key === b.dataset.cell);
  if (t) show(t);
});
document.addEventListener('keydown', e => {
  if (!C || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT)$/.test(e.target.tagName)) return;
  const c = /^[1-9]$/.test(e.key) && channels(true).find(q => q.c === e.key - 1);
  if (c) setView('', c.role);
  else if (e.key === 's' || e.key === 'S') setView('split');
  else if (e.key === ' ' && !/^(BUTTON|SUMMARY)$/.test(e.target.tagName) && e.target.id !== 'drop') { e.preventDefault(); play(); }
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); stop(); step(e.key === 'ArrowLeft' ? -1 : 1); }
});
for (const e of document.querySelectorAll('#controls select, #controls input')) {   // some browsers keep old settings on a reload
  if (e.type === 'checkbox') e.checked = e.defaultChecked; else if (e.type !== 'file') e.value = e.tagName === 'SELECT' ? '' : e.defaultValue;
}
buildChannels(); summary(); draw();
window.addEventListener('resize', () => { frame(); strip(); });

/* ---------------- from the analysis page ----------------
   Its 'Open in the track viewer' button opens this page, which asks for the tracks; they and the phase calls are then passed
   from tab to tab. New calls follow when a setting changes there. Only the page that opened this one is listened to. */
if (window.opener) {
  const reply = type => { try { window.opener.postMessage({ type }, '*'); } catch (e) { /* the analysis page has gone */ } };
  window.addEventListener('message', async e => {
    const d = e.data;
    if (e.source !== window.opener || !d || !/^fucci-(tracks|calls)$/.test(d.type) || (d.type === 'fucci-calls' && !sent)) return;
    reply('fucci-viewer-got');
    const isNew = d.type === 'fucci-tracks' && (!sent || sent.csv !== d.csv), ch0 = sent && JSON.stringify([sent.ch, sent.preset]);
    warns = [];
    try { if (isNew) readTable('from the analysis page', String(d.csv)); } catch (err) { warns = [`Tracks from the analysis page: ${err.message}`]; summary(); return; }
    sent = { csv: isNew ? d.csv : sent.csv, dt: +d.dt || 20, cal: +d.cal || 1, ch: d.ch || {}, preset: d.preset };
    calls = null;
    if (d.calls) readTable('from the analysis page', String(d.calls));
    calibrate();
    if (d.type === 'fucci-tracks') want = d.cell || null;
    if (isNew) { await loaded(true); return; }
    const other = want && d.type === 'fucci-tracks' && table.tracks.find(t => t.image === want.image && t.name === want.name);
    if (other && other.image !== $('image').value) { $('image').value = other.image; await newPair(); return; }
    if (JSON.stringify([sent.ch, sent.preset]) !== ch0) { guessReporter(); buildChannels(); outline(); }
    summary();
    if (T && other && other !== cell) { show(other); return; }
    const playing = !!timer; stop(); draw(); if (playing) play();
  });
  const nav = performance.getEntriesByType('navigation')[0];
  if (!nav || nav.type !== 'reload') reply('fucci-viewer-ready');   // reloading clears the page; the button there sends the tracks again
}
if (new URLSearchParams(location.search).get('example')) { $('example').value = 'xy10'; loadExample(); }
