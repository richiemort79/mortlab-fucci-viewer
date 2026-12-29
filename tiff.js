'use strict';
/* ---------------- TIFF reading ----------------
   Uncompressed, single-sample TIFF and BigTIFF, 8/16/32-bit, either byte order. ImageJ stacks keep their planes
   contiguous after the first IFD (so the first is enough, and the description gives channels, slices and frames);
   other writers (e.g. tifffile, which FluoroFate uses) get every IFD read. Planes are read one at a time with
   File.slice, so a large stack never has to fit in memory at once. */
async function tiffInfo(file) {
  const rd = async (o, n) => new DataView(await file.slice(o, o + n).arrayBuffer());
  const h = await rd(0, 16), bo = h.getUint16(0, false);
  if (bo !== 0x4949 && bo !== 0x4d4d) throw new Error('not a TIFF file');
  const le = bo === 0x4949, magic = h.getUint16(2, le), big = magic === 43;
  if (magic !== 42 && !big) throw new Error('not a TIFF file');
  const u64 = (d, o) => Number(d.getBigUint64(o, le));
  const SZ = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8 };
  const WANT = new Set([256, 257, 258, 259, 270, 273, 277, 279, 282, 284, 322, 339]);
  const val = (d, o, typ, i) => typ === 3 ? d.getUint16(o + 2 * i, le) : typ === 4 ? d.getUint32(o + 4 * i, le)
    : typ === 5 ? d.getUint32(o + 8 * i, le) / d.getUint32(o + 8 * i + 4, le) : typ === 16 ? u64(d, o + 8 * i) : d.getUint8(o + i);
  let off = big ? u64(h, 8) : h.getUint32(4, le);
  const ifds = [];
  while (off && ifds.length < 200000) {
    const nd = await rd(off, big ? 8 : 2), n = big ? u64(nd, 0) : nd.getUint16(0, le), es = big ? 20 : 12;
    const d = await rd(off + (big ? 8 : 2), n * es + (big ? 8 : 4)), tags = {};
    for (let k = 0; k < n; k++) {
      const o = k * es, tag = d.getUint16(o, le), typ = d.getUint16(o + 2, le);
      if (!WANT.has(tag)) continue;
      const cnt = big ? u64(d, o + 4) : d.getUint32(o + 4, le), vo = o + (big ? 12 : 8), size = (SZ[typ] || 1) * cnt;
      let vd = d, vs = vo;
      if (size > (big ? 8 : 4)) { vd = await rd(big ? u64(d, vo) : d.getUint32(vo, le), size); vs = 0; }
      if (typ === 2) tags[tag] = new TextDecoder('latin1').decode(new Uint8Array(vd.buffer, vd.byteOffset + vs, cnt));
      else { const a = []; for (let i = 0; i < cnt; i++) a.push(val(vd, vs, typ, i)); tags[tag] = a; }
    }
    ifds.push(tags);
    off = big ? u64(d, n * es) : d.getUint32(n * es, le);
    if (ifds.length === 1 && /^ImageJ=/.test(tags[270] || '')) break;
  }
  const f = ifds[0], W = f[256][0], H = f[257][0], bits = (f[258] || [1])[0], comp = (f[259] || [1])[0];
  const spp = (f[277] || [1])[0], fmt = (f[339] || [1])[0], desc = f[270] || '';
  if (comp !== 1) throw new Error('compressed TIFF: save it uncompressed (e.g. File › Save As › Tiff in ImageJ)');
  if (spp !== 1) throw new Error('RGB TIFF: save the channels as a multichannel stack instead');
  if (![8, 16, 32].includes(bits)) throw new Error(bits + '-bit images are not supported');
  if (f[322]) throw new Error('tiled TIFF: save it again from ImageJ (File › Save As › Tiff)');
  const plane = W * H * bits / 8;
  let planes, channels = 1, slices = 1, frames, finterval = NaN, ij = false, cal = NaN;
  if (/^ImageJ=/.test(desc)) {
    ij = true;
    const kv = k => { const m = new RegExp('^' + k + '=([^\\n]*)', 'm').exec(desc); return m ? parseFloat(m[1]) : NaN; };
    const n = kv('images') || 1;
    channels = kv('channels') || 1; slices = kv('slices') || 1; frames = kv('frames') || n / (channels * slices);
    finterval = kv('finterval');
    if (/^unit=(micron|microns|um|µm|\\u00B5m)\s*$/im.test(desc) && f[282] && f[282][0] > 0) cal = 1 / f[282][0];   // resolution is pixels per unit
    if (f[273][0] + n * plane > file.size) throw new Error('the file is shorter than its header says: was it copied completely?');
    planes = Array.from({ length: n }, (_, i) => [[f[273][0] + i * plane, plane]]);
  } else {
    planes = ifds.map(t => t[273].map((o, i) => [o, t[279][i]]));
    frames = planes.length;
    try { const sh = JSON.parse(desc.replace(/\0+$/, '')).shape; if (sh && sh.length === 4) { frames = sh[0]; channels = sh[1]; } } catch (e) { /* not tifffile */ }
  }
  return { file, name: file.name, W, H, bits, fmt, le, planes, channels, slices, frames, finterval, cal, ij };
}
async function readPlane(T, i) {
  const parts = T.planes[i];
  const buf = parts.length === 1 ? await T.file.slice(parts[0][0], parts[0][0] + parts[0][1]).arrayBuffer()
    : await new Blob(parts.map(([o, n]) => T.file.slice(o, o + n))).arrayBuffer();
  if (T.bits === 8) return new Uint8Array(buf);
  const n = T.W * T.H, d = new DataView(buf);
  if (T.bits === 16) {
    if (T.le) return new Uint16Array(buf, 0, n);
    const a = new Uint16Array(n); for (let k = 0; k < n; k++) a[k] = d.getUint16(2 * k, false); return a;
  }
  const A = T.fmt === 3 ? Float32Array : T.fmt === 2 ? Int32Array : Uint32Array;
  if (T.le) return new A(buf, 0, n);
  const a = new A(n), g = T.fmt === 3 ? 'getFloat32' : T.fmt === 2 ? 'getInt32' : 'getUint32';
  for (let k = 0; k < n; k++) a[k] = d[g](4 * k, false);
  return a;
}
/* Part of a plane: only the rows it covers are read, so following one cell through a large movie is quick. Pixels outside
   the image are NaN. With z-slices, the maximum projection */
async function readRegion(T, frame, ch, x0, y0, w, h) {
  const out = new Float32Array(w * h).fill(NaN), ya = Math.max(0, y0), yb = Math.min(T.H, y0 + h), xa = Math.max(0, x0), xb = Math.min(T.W, x0 + w);
  if (ya >= yb || xa >= xb || frame < 0 || frame >= T.frames || ch >= T.channels) return out;
  for (let z = 0; z < T.slices; z++) {
    const p = ch + T.channels * (z + T.slices * frame), parts = T.planes[p], row = T.W * T.bits / 8;
    if (!parts) continue;
    let px, base;
    if (parts.every((q, i) => !i || q[0] === parts[i - 1][0] + parts[i - 1][1])) {   // strips in one run
      const o = parts[0][0] + ya * row, sub = { ...T, H: yb - ya, planes: [[[o, (yb - ya) * row]]] };
      px = await readPlane(sub, 0); base = ya;
    } else { px = await readPlane(T, p); base = 0; }
    for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) {
      const v = px[(y - base) * T.W + x], k = (y - y0) * w + x - x0;
      if (!(out[k] >= v)) out[k] = v;
    }
  }
  return out;
}
