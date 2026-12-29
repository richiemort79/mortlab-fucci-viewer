#!/usr/bin/env python3
"""Cut the viewer's built-in example from a movie: a 96 px square around each tracked cell in every frame and channel.

  python3 tools/make_example.py movie.tif results.csv calls.csv IMAGE_ID examples/xy10 [quality]

The movie is an uncompressed 16-bit big-endian ImageJ hyperstack (channels, then frames). Each cell becomes one script holding a
JPEG per channel, loaded when the cell is chosen; index.js holds the table, the phase calls and the movie's details. Scripts,
because a page opened from disk may not read pixels from image files. Grey levels are stored as 255 * sqrt(v / 4095), which
keeps dim nuclei and evens out the noise. JPEG is lossy: the example is for looking at, not for measuring. Needs ffmpeg."""
import array, base64, csv, io, json, math, os, re, subprocess, sys

SIZE, PAD, COLS, TOP = 96, 3, 12, 4095
movie, results, calls, image, out = sys.argv[1:6]
quality = sys.argv[6] if len(sys.argv) > 6 else '5'

f = open(movie, 'rb')
head = f.read(16)
assert head[:4] == b'MM\0*', 'needs a big-endian TIFF'
f.seek(int.from_bytes(head[4:8], 'big'))
tags = {}
for _ in range(int.from_bytes(f.read(2), 'big')):
    e = f.read(12); tag, typ, n = int.from_bytes(e[:2], 'big'), int.from_bytes(e[2:4], 'big'), int.from_bytes(e[4:8], 'big')
    tags[tag] = (typ, n, int.from_bytes(e[8:10], 'big') if typ == 3 and n == 1 else int.from_bytes(e[8:12], 'big'))
W, H, first = tags[256][2], tags[257][2], tags[273][2]
f.seek(tags[270][2]); desc = f.read(tags[270][1]).decode('latin1')
f.seek(tags[282][2]); r = f.read(8); cal = int.from_bytes(r[4:], 'big') / int.from_bytes(r[:4], 'big')
kv = lambda k: float(re.search(rf'^{k}=(\S+)', desc, re.M).group(1))
nch, nfr = int(kv('channels')), int(kv('frames'))
assert tags[258][2] == 16 and int(kv('images')) == nch * nfr

def crop(frame, ch, x0, y0):
    a = array.array('H', bytes(2 * SIZE * SIZE)); inside = range(max(0, y0), min(H, y0 + SIZE)); xa, xb = max(0, x0), min(W, x0 + SIZE)
    f.seek(first + (frame * nch + ch) * W * H * 2 + inside[0] * W * 2); block = f.read(len(inside) * W * 2)
    for j, y in enumerate(inside):
        row = array.array('H', block[(j * W + xa) * 2:(j * W + xb) * 2]); row.byteswap()
        a[(y - y0) * SIZE + xa - x0:(y - y0) * SIZE + xb - x0] = row
    return a

level = bytes(min(255, round(255 * math.sqrt(min(v, TOP) / TOP))) for v in range(65536))
rows = list(csv.DictReader(open(results)))
mine = [r for r in rows if r['Image_ID'] == image]
cells = {}
for r in mine: cells.setdefault(r['Track'], {}).setdefault(int(float(r['Frame'])), (float(r['X']), float(r['Y'])))
os.makedirs(out, exist_ok=True)
total = 0
for name, pts in cells.items():
    fs = sorted(pts); assert fs == list(range(fs[0], fs[-1] + 1)), name + ' has gaps'
    at = []
    for fr in range(max(1, fs[0] - PAD), min(nfr, fs[-1] + PAD) + 1):
        x, y = pts[min(max(fr, fs[0]), fs[-1])]
        at.append((fr, math.floor(x + 0.5) - SIZE // 2, math.floor(y + 0.5) - SIZE // 2))
    nr = math.ceil(len(at) / COLS); jpg = []
    for c in range(nch):
        sheet = bytearray(COLS * SIZE * nr * SIZE)
        for i, (fr, x0, y0) in enumerate(at):
            px = bytes(level[v] for v in crop(fr - 1, c, x0, y0)); ox, oy = i % COLS * SIZE, i // COLS * SIZE
            for y in range(SIZE): sheet[(oy + y) * COLS * SIZE + ox:(oy + y) * COLS * SIZE + ox + SIZE] = px[y * SIZE:(y + 1) * SIZE]
        pgm = b'P5 %d %d 255\n' % (COLS * SIZE, nr * SIZE) + sheet
        jpg.append(subprocess.run(['ffmpeg', '-loglevel', 'error', '-f', 'pgm_pipe', '-i', '-', '-pix_fmt', 'yuvj420p', '-q:v', quality, '-f', 'mjpeg', '-'], input=pgm, stdout=subprocess.PIPE, check=True).stdout)
    s = 'EXAMPLE.cell(' + json.dumps({'name': name, 'at': at, 'jpg': [base64.b64encode(j).decode() for j in jpg]}, separators=(',', ':')) + ');\n'
    open(f'{out}/{name}.js', 'w').write(s); total += len(s)
    print(name, len(at), 'frames', len(s) // 1024, 'kB')

def text(path):
    rd = [r for r in csv.reader(open(path))]; k = rd[0].index('Image_ID'); b = io.StringIO(); w = csv.writer(b, lineterminator='\n')
    w.writerows([rd[0]] + [r for r in rd[1:] if r[k] == image]); return b.getvalue()
info = {'image': image, 'W': W, 'H': H, 'channels': nch, 'frames': nfr, 'cal': cal, 'finterval': kv('finterval'), 'size': SIZE, 'cols': COLS, 'top': TOP,
        'ranges': json.loads(os.environ['RANGES']), 'csv': text(results), 'calls': text(calls)}
open(f'{out}/index.js', 'w').write('EXAMPLE.index(' + json.dumps(info, separators=(',', ':')) + ');\n')
print('total', round(total / 1e6, 1), 'MB')
