'use strict';
/* The built-in example: crops around each tracked cell, made by tools/make_example.py, in place of a movie. examples/xy10/index.js
   gives the table, phase calls and movie details; each cell's own script is loaded when it is chosen. */
const EXAMPLE = {
  dir: 'examples/xy10/', cells: new Map(), got: null,
  script(name) {
    return new Promise((ok, no) => {
      const s = document.createElement('script');
      s.src = this.dir + name + '.js'; s.onload = () => { s.remove(); ok(this.got); }; s.onerror = () => { s.remove(); no(new Error('the example could not be loaded')); };
      document.head.append(s);
    });
  },
  index(d) { this.got = d; }, cell(d) { this.cells.set(d.name, d); },
  // stands in for tiffInfo: the same fields, with the crops read by `region`
  async open() {
    const d = this.info = this.info || await this.script('index');
    return { ...d, name: d.image, slices: 1, bits: 16, crops: true };
  },
  // the channels of one cell, as sheets of grey levels
  async sheets(name) {
    if (!this.cells.has(name)) await this.script(encodeURIComponent(name));
    const d = this.cells.get(name);
    if (!d.px) d.px = Promise.all(d.jpg.map(async j => {
      const im = new Image(); im.src = 'data:image/jpeg;base64,' + j; await im.decode();
      const cv = document.createElement('canvas'); cv.width = im.naturalWidth; cv.height = im.naturalHeight;
      const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0);
      const p = g.getImageData(0, 0, cv.width, cv.height).data, out = new Uint8Array(p.length / 4);
      for (let i = 0; i < out.length; i++) out[i] = p[4 * i];
      return { w: cv.width, px: out };
    }));
    return { at: new Map(d.at.map(([f, x, y], i) => [f, [i, x, y]])), px: await d.px };
  },
  // as readRegion in tiff.js; NaN outside the crop
  region(T, sheets, frame, ch, x0, y0, w, h) {
    const out = new Float32Array(w * h).fill(NaN), q = sheets.at.get(frame + 1); if (!q) return out;
    const [i, cx, cy] = q, n = T.size, s = sheets.px[ch], ox = i % T.cols * n, oy = Math.floor(i / T.cols) * n;
    for (let y = Math.max(y0, cy); y < Math.min(y0 + h, cy + n); y++) for (let x = Math.max(x0, cx); x < Math.min(x0 + w, cx + n); x++)
      out[(y - y0) * w + x - x0] = (s.px[(oy + y - cy) * s.w + ox + x - cx] / 255) ** 2 * T.top;   // stored as a square root
    return out;
  },
};
