'use strict';
/* One tracked cell in its movie. Nothing here depends on the page: a movie is what tiffInfo (tiff.js) returns, and a track is
   { frames, x, y, ch: { 1: [...], … } } with frames from 1 and positions in pixels. */

const IMG_RGB = { cyan: [60, 215, 255], green: [45, 255, 70], red: [255, 45, 35], fred: [255, 0, 255], bright: [255, 255, 255] };

// run jobs a few at a time, in order, until done or cancelled
async function pool(jobs, n, live = () => true) {
  let k = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (k < jobs.length && live()) await jobs[k++](); }));
}

/* Where to look in every frame from `pad` frames before the track to `pad` after it, so a division at either end can be seen.
   Outside the track the position is held, and across a gap in it the position runs straight between its two sides. */
function trackPath(t, pad, nFrames) {
  const out = [], f0 = t.frames[0], f1 = t.frames[t.frames.length - 1];
  for (let f = Math.max(1, f0 - pad), i = 0; f <= Math.min(nFrames, f1 + pad); f++) {
    while (i < t.frames.length - 1 && t.frames[i + 1] <= f) i++;
    const on = t.frames[i] === f, j = Math.min(i + 1, t.frames.length - 1);
    const a = f <= f0 || f >= f1 || on ? 0 : (f - t.frames[i]) / (t.frames[j] - t.frames[i]);
    out.push({ f, i: on ? i : -1, x: t.x[i] + a * (t.x[j] - t.x[i]), y: t.y[i] + a * (t.y[j] - t.y[i]) });
  }
  return out;
}

/* The square around the cell in every frame and channel. `first` lists the path positions to read before the others (the film
   strip), and onProgress(done, total) is called as frames arrive. */
async function loadCrops(T, path, size, first, onProgress, live) {
  const half = size >> 1, C = { size, path, x0: path.map(p => Math.round(p.x) - half), y0: path.map(p => Math.round(p.y) - half), px: path.map(() => null) };
  const order = [...new Set([...first, ...path.keys()])];
  let done = 0;
  await pool(order.map(k => async () => {
    const chans = await Promise.all(Array.from({ length: T.channels }, (_, c) => (T.region || readRegion)(T, path[k].f - 1, c, C.x0[k], C.y0[k], size, size)));
    C.px[k] = chans;
    if (live()) onProgress(C, ++done, order.length);
  }), 6, live);
  return C;
}

/* One brightness range per channel for the whole movie, so a dim nucleus looks dim: from the median (background) to the 99.7th
   percentile of bands taken from frames spread through it; brightfield from its 0.5th to 99.5th. */
async function displayRanges(T) {
  const out = [], fr = [0.02, 0.2, 0.4, 0.6, 0.8, 0.98].map(q => Math.floor(q * (T.frames - 1))), bh = Math.min(48, T.H);
  for (let c = 0; c < T.channels; c++) {
    const v = [];
    for (const f of new Set(fr)) for (const q of [0.1, 0.35, 0.6, 0.85]) {
      const a = await readRegion(T, f, c, 0, Math.floor(q * (T.H - bh)), T.W, bh);
      for (let i = 0; i < a.length; i += 7) v.push(a[i]);
    }
    v.sort((a, b) => a - b);
    const q = p => v[Math.floor(p * (v.length - 1))];
    out.push({ lo: q(0.5), hi: Math.max(q(0.997), q(0.5) + 1), blo: q(0.005), bhi: Math.max(q(0.995), q(0.005) + 1) });
  }
  return out;
}

/* ---------------- the nucleus ----------------
   Outlines the tracked nucleus in every frame, for display only. In each frame the nuclear channels are blurred, the background
   is subtracted, and they are added together weighted by how far the tracked point stands above the noise. The nucleus is
   the region around that point brighter than half its value there, with less weight further from the point, cut from any nucleus it touches at the narrowest place
   between them. A frame where the nucleus is too dim, or its area is more than 1.5 times out of step with the 25 frames either
   side, is marked est (estimated) and takes the outline of the nearest good frame up to 3 away, or else a circle of the usual
   area. With a constant nuclear marker (H2B, H1.0) that channel is used on its own, and the others only where it is too dim; a
   nucleus may then also shrink to a quarter, as chromatin does when it condenses for division. Returns one { m: mask, est } per position, or null. */
function blur(a, n, sd) {
  const h = Math.ceil(2.5 * sd), w = Array.from({ length: 2 * h + 1 }, (_, i) => Math.exp(-((i - h) ** 2) / (2 * sd * sd)));
  const pass = (src, sx, sy) => {
    const out = new Float32Array(n * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      let s = 0, t = 0;
      for (let i = -h; i <= h; i++) {
        const X = x + i * sx, Y = y + i * sy;
        if (X < 0 || Y < 0 || X >= n || Y >= n) continue;
        const v = src[Y * n + X]; if (v === v) { s += w[i + h] * v; t += w[i + h]; }
      }
      out[y * n + x] = t ? s / t : NaN;
    }
    return out;
  };
  return pass(pass(a, 1, 0), 0, 1);
}
function segmentOne(px, n, chans, ranges, cal) {
  const mid = n >> 1, S = new Float32Array(n * n), rc = Math.max(1.5, 1.5 / cal);
  const centre = a => { let s = 0, t = 0; for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) if (x * x + y * y <= rc * rc) { s += a[(mid + y) * n + mid + x]; t++; } return s / t; };
  let any = false;
  for (const c of chans) {
    const b = blur(px[c], n, Math.max(0.8, 0.8 / cal)), q = Array.from(b).filter(v => v === v).sort((p, r) => p - r), at = p => q[Math.floor(p * (q.length - 1))];
    const sd = Math.max((at(0.2) - at(0.05)) / 0.8, 0.01 * (ranges[c].hi - ranges[c].lo)), bg = at(0.2) + 0.84 * sd, z = (centre(b) - bg) / sd;
    if (!(z > 4)) continue;
    any = true;
    for (let i = 0; i < n * n; i++) S[i] += z * (b[i] - bg) / sd;
  }
  if (!any) return null;
  // weighted by distance from the tracked point: fully to 9 µm (half the length of a nucleus), then falling off. Capped at the
  // nucleus's own brightness, so a bright neighbour cannot make up for being further away
  // The weight is applied after touching nuclei are separated, which needs to see the whole of each
  const own = centre(S), on = new Uint8Array(n * n), near = new Uint8Array(n * n);
  for (let i = 0; i < n * n; i++) {
    const d = Math.max(0, Math.hypot(i % n - mid, Math.floor(i / n) - mid) * cal - 9);
    on[i] = S[i] > own / 2 ? 1 : 0; near[i] = Math.min(S[i], own) * Math.exp(-d * d / 18) > own / 2 ? 1 : 0;
  }
  // distance to the edge, then a watershed on it: regions grow from the deepest pixels out, and two of them only join if the neck
  // between them is nearly as wide as the smaller one
  const edge = [], D = new Float32Array(n * n), R = Math.ceil(12 / cal);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!on[y * n + x] && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([p, q]) => on[(y + q) * n + x + p] && x + p >= 0 && x + p < n)) edge.push([x, y]);
  const order = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (on[y * n + x]) {
    let d = R * R; for (const [p, q] of edge) { const e = (p - x) ** 2 + (q - y) ** 2; if (e < d) d = e; }
    D[y * n + x] = Math.sqrt(d); order.push(y * n + x);
  }
  order.sort((a, b) => D[b] - D[a]);
  const lab = new Int32Array(n * n).fill(-1), up = [], peak = [], root = i => { while (up[i] !== i) i = up[i]; return i; };
  for (const i of order) {
    const x = i % n, by = new Set();
    for (const j of [x ? i - 1 : -1, x < n - 1 ? i + 1 : -1, i - n, i + n]) if (j >= 0 && j < n * n && lab[j] >= 0) by.add(root(lab[j]));
    if (!by.size) { lab[i] = up.length; up.push(up.length); peak.push(D[i]); continue; }
    const g = [...by].sort((a, b) => peak[b] - peak[a]); lab[i] = g[0];
    for (const o of g.slice(1)) if (D[i] > 0.75 * peak[o]) up[o] = g[0];
  }
  let seed = -1, best = 1e9;   // the region at the tracked point, or the nearest within 2 µm
  for (const i of order) { const d = Math.hypot(i % n - mid, Math.floor(i / n) - mid); if (d < best) { best = d; seed = root(lab[i]); } }
  if (best > 2 / cal) return null;
  const m = new Uint8Array(n * n); let area = 0, touches = false;
  for (const i of order) if (near[i] && root(lab[i]) === seed) { m[i] = 1; area++; const x = i % n; if (!x || x === n - 1 || i < n || i >= n * (n - 1)) touches = true; }
  if (touches) return null;
  const f = blur(m, n, Math.max(1, 0.9 / cal)); area = 0;   // smooth the outline and close pinholes
  for (let i = 0; i < n * n; i++) { m[i] = f[i] > 0.5 ? 1 : 0; area += m[i]; }
  return { m, area };
}
function segmentTrack(C, chans, ranges, cal, marker = -1) {
  const n = C.size, um = cal * cal, got = C.px.map(p => p && (marker >= 0 && segmentOne(p, n, [marker], ranges, cal) || segmentOne(p, n, chans, ranges, cal)));
  const med = a => a.slice().sort((p, q) => p - q)[a.length >> 1];
  const plausible = got.map(g => g && g.area * um > 20 && g.area * um < 600 ? g : null);
  const usual = plausible.map((_, k) => {
    const v = []; for (let j = Math.max(0, k - 25); j <= Math.min(got.length - 1, k + 25); j++) if (plausible[j]) v.push(plausible[j].area);
    return v.length ? med(v) : 0;
  });
  const ok = plausible.map((g, k) => !!g && g.area < 1.5 * usual[k] && g.area > usual[k] / (marker >= 0 ? 4 : 1.5));
  return plausible.map((g, k) => {
    if (ok[k]) return { m: g.m, est: false, area: g.area * um };
    for (let d = 1; d <= 3; d++) for (const j of [k - d, k + d]) if (ok[j]) return { m: plausible[j].m, est: true, area: plausible[j].area * um };
    if (!usual[k]) return null;
    const m = new Uint8Array(n * n), r2 = usual[k] / Math.PI;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if ((x - n / 2) ** 2 + (y - n / 2) ** 2 <= r2) m[y * n + x] = 1;
    return { m, est: true, area: usual[k] * um };
  });
}

/* Draw position k of the crops with its top left at (dx, dy), s screen pixels per image pixel. chans: [{ c: channel from 0, role, gain, dim, free }],
   added together; grey draws them in grey. Only the central C.view pixels are shown, and with a mask only what is inside it (except in a channel marked free). */
const scratch = document.createElement('canvas');
function paintCrop(ctx, C, k, chans, ranges, dx, dy, w, grey, mask) {
  const n = C.size, sn = Math.min(n, C.view || n), so = (n - sn) >> 1, im = ctx.createImageData(n, n), d = im.data, px = C.px[k];
  for (let i = 0; i < n * n; i++) d[4 * i + 3] = 255;
  if (px) for (const { c, role, gain, dim = 1, free } of chans) {
    const a = px[c], R = ranges[c], b = role === 'bright', lo = b ? R.blo : R.lo, hi = lo + ((b ? R.bhi : R.hi) - lo) / gain, rgb = grey ? IMG_RGB.bright : IMG_RGB[role];
    for (let i = 0; i < n * n; i++) {
      const v = (a[i] - lo) / (hi - lo);
      if (mask && !mask[i] && !free) continue;
      if (!(v > 0)) { if (Number.isNaN(a[i])) d[4 * i] = d[4 * i + 1] = d[4 * i + 2] = 34; continue; }   // outside the image: dark grey
      const u = dim * Math.min(1, v);
      d[4 * i] += u * rgb[0]; d[4 * i + 1] += u * rgb[1]; d[4 * i + 2] += u * rgb[2];
    }
  }
  scratch.width = scratch.height = n;
  scratch.getContext('2d').putImageData(im, 0, 0);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(scratch, so, so, sn, sn, dx, dy, w, w);
}
// the edge of a mask, as line segments along pixel borders
function traceMask(ctx, C, m, dx, dy, w) {
  const n = C.size, sn = Math.min(n, C.view || n), so = (n - sn) >> 1, z = w / sn, at = (x, y) => x >= 0 && y >= 0 && x < n && y < n && m[y * n + x];
  ctx.beginPath();
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) {
    const X = dx + (x - so) * z, Y = dy + (y - so) * z;
    if (!at(x, y) !== !at(x - 1, y)) { ctx.moveTo(X, Y); ctx.lineTo(X, Y + z); }
    if (!at(x, y) !== !at(x, y - 1)) { ctx.moveTo(X, Y); ctx.lineTo(X + z, Y); }
  }
  ctx.stroke();
}

/* Do these tracks belong to this movie? The mean intensity in a 5 px circle at up to `max` tracked points is compared with the
   table's own values, every table channel against every movie channel. The score is the second-best channel's correlation (of
   log intensities), so that one channel agreeing by chance is not enough; with one channel in the table, that channel's. It is
   also measured one frame earlier and later, to catch tracks that are a frame out. */
async function matchMovie(T, tracks, chans, max = 160) {
  const all = tracks.flatMap(t => t.frames.map((f, i) => [t, i])), step = Math.max(1, all.length / max), pts = [];
  for (let k = 0; k < all.length; k += step) pts.push(all[Math.floor(k)]);
  const inside = ([t, i]) => t.x[i] >= 0 && t.y[i] >= 0 && t.x[i] < T.W && t.y[i] < T.H && t.frames[i] >= 1 && t.frames[i] <= T.frames;
  const use = pts.filter(inside), out = 1 - all.filter(inside).length / all.length, R = 5;
  if (use.length < 10 || !chans.length) return { out, n: use.length, score: NaN };
  const measure = async shift => {
    const m = use.map(() => []);
    await pool(use.map(([t, i], k) => async () => {
      for (let c = 0; c < T.channels; c++) {
        const a = await readRegion(T, t.frames[i] - 1 + shift, c, Math.round(t.x[i]) - R, Math.round(t.y[i]) - R, 2 * R + 1, 2 * R + 1);
        let s = 0, n = 0;
        for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) { const v = a[(y + R) * (2 * R + 1) + x + R]; if (x * x + y * y <= R * R + 1 && v === v) { s += v; n++; } }
        m[k][c] = n ? s / n : NaN;
      }
    }), 6);
    const L = v => Math.log(Math.max(0, v) + 1);
    const best = chans.map(ch => {
      let b = { ch, r: -1, c: -1 };
      for (let c = 0; c < T.channels; c++) {
        const p = use.map(([t, i], k) => [L(t.ch[ch][i]), L(m[k][c])]).filter(q => q.every(Number.isFinite)), r = p.length > 5 ? corr(p) : NaN;
        if (r > b.r) b = { ch, r, c };
      }
      return b;
    }).sort((a, b) => b.r - a.r);
    return { best, score: best[Math.min(1, best.length - 1)].r };
  };
  const [at, before, after] = [await measure(0), await measure(-1), await measure(1)];
  const near = Math.max(before.score, after.score), shift = near >= 0.9 && near > at.score + 0.02 ? (before.score > after.score ? -1 : 1) : 0;
  return { out, n: use.length, score: at.score, best: at.best, shift };
}
function corr(p) {
  const mx = mean(p.map(q => q[0])), my = mean(p.map(q => q[1]));
  let xy = 0, xx = 0, yy = 0;
  for (const [x, y] of p) { xy += (x - mx) * (y - my); xx += (x - mx) ** 2; yy += (y - my) ** 2; }
  return xx && yy ? xy / Math.sqrt(xx * yy) : NaN;
}
