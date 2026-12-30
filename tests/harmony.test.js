import test from 'node:test';
import assert from 'node:assert/strict';
import { fuse, masks } from '../web/core.js';
import { combine, fusionPadding, preset, validHarmony } from '../web/harmony.js';

const W = 128,
  H = 64;
const gray = (fn, w = W, h = H) =>
  Uint8ClampedArray.from({ length: 4 * w * h }, (_, p) =>
    p % 4 === 3 ? 255 : fn((p >> 2) % w, Math.floor((p >> 2) / w)),
  );
const layer = (value) => new Uint8Array(W * H).fill(value);
const draw = (a, b, mode = 'smart', rest = [], options = {}) =>
  combine(
    a.slice(),
    (id) => [a, b, ...rest][id],
    [layer(0), layer(1), ...rest.map(() => layer(0))],
    [1, 1, ...rest.map(() => 1)],
    W,
    H,
    8,
    { ...preset(mode), ...options },
  );
const at = (out, x) => out[4 * (W * 32 + x)];
const rms = (out, a) =>
  Math.sqrt(out.reduce((sum, v, i) => sum + (v - a[i]) ** 2, 0) / (W * H * 3));
const flat = gray(() => 120);
const stripes = (n) => gray((x) => 120 + (x % 2 ? n : -n));

test('classic delegates to the original fusion; no effects also reproduces it', () => {
  const a = stripes(22),
    b = gray((x, y) => 40 + ((x * y) % 175));
  const original = fuse(a.slice(), () => b, [layer(0), layer(1)], [1, 1], W, H, 8);
  assert.deepEqual(draw(a, b, 'classic'), original);
  assert.deepEqual(draw(a, b, 'classic', [], { mode: 'smart' }), original);
  for (const mode of ['classic', 'detail', 'smart', 'natural'])
    assert.ok(validHarmony(preset(mode)));
  for (const bad of [
    { mode: 'bad' },
    { contrast: 101 },
    { sharpness: 0.3 },
    { noise: 1 },
    { mode: 'classic' },
  ])
    assert.ok(!validHarmony({ ...preset('smart'), ...bad }));
});

test('all adaptive modes preserve base chroma, alpha, flat tints and translated gaps', () => {
  const a = Uint8ClampedArray.from(flat, (_, i) => [125, 110, 100, 176][i % 4]);
  const b = Uint8ClampedArray.from(flat, (_, i) =>
    (i >> 2) % W < 13 ? 0 : [75, 160, 210, 255][i % 4],
  );
  for (const mode of ['smart', 'detail', 'natural']) {
    assert.deepEqual(draw(a, b, mode), a);
    const out = draw(a, stripes(64), mode);
    for (let i = 0; i < out.length; i += 4) {
      assert.equal(out[i] - out[i + 1], 15);
      assert.equal(out[i + 1] - out[i + 2], 10);
      assert.equal(out[i + 3], 176);
    }
  }
});

test('normal enhancement passes, a new one-pixel line stays in place and retains its advantage', () => {
  const a = stripes(10),
    b = stripes(16);
  assert.deepEqual(draw(a, b), draw(a, b, 'classic'));
  const line = gray((x) => (x === 64 ? 200 : 120));
  const gain = (mode) => at(draw(flat, line, mode), 64) - 120;
  assert.ok(gain('smart') >= 0.9 * gain('classic'));
  assert.ok(gain('detail') >= 0.95 * gain('classic'));
  assert.equal(
    draw(flat, line)
      .slice(0, W * 4)
      .indexOf(at(draw(flat, line), 64)),
    64 * 4,
  );
});

test('other models inform limits but do not supply unselected pixels', () => {
  const b = stripes(30);
  const base = draw(flat, b);
  const supported = draw(flat, b, 'smart', [stripes(30), stripes(30)]);
  assert.ok(at(supported, 65) > at(base, 65));
  assert.equal(at(supported, 65), at(draw(flat, b, 'classic'), 65));
  assert.deepEqual(draw(flat, flat, 'smart', [b]), flat);
  const both = combine(
    flat.slice(),
    () => b,
    [layer(1), layer(1)],
    [3, 1],
    W,
    H,
    8,
    preset('smart'),
  );
  assert.ok(Math.abs((at(both, 65) - 120) * 4 - (at(base, 65) - 120)) <= 2);
  assert.deepEqual(
    combine(flat.slice(), () => b, [layer(0), layer(1)], [0, 0], W, H, 8, preset('smart')),
    flat,
  );
});

test('flat noise is reduced more than repeated texture; no blur on moderate detail', () => {
  let seed = 12;
  const noise = gray(
    () => 120 + ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % 2001) / 50 - 20,
  );
  const ratio = (b) =>
    rms(draw(flat, b), flat) / rms(draw(flat, b, 'smart', [], { noise: false }), flat);
  assert.ok(ratio(noise) < 0.9);
  assert.ok(ratio(stripes(30)) > 0.99);
  const mid = gray((x) => 120 + 50 * Math.sin(x * 0.28));
  assert.ok(rms(draw(flat, mid, 'natural'), flat) < rms(draw(flat, mid, 'detail'), flat));
});

test('paired sharpening halos are reduced on an existing edge', () => {
  const a = gray((x) => (x < 64 ? 65 : 175));
  const b = gray((x) => (x < 64 ? (x === 63 ? 15 : 65) : x === 64 ? 225 : 175));
  const on = draw(a, b),
    off = draw(a, b, 'smart', [], { ringing: false });
  assert.ok(at(on, 63) > at(off, 63) && at(on, 63) < 65);
  assert.ok(at(on, 64) < at(off, 64) && at(on, 64) > 175);
  assert.equal(at(on, 44), 65);
  assert.equal(at(on, 84), 175);
});

test('smart seams narrow the transition at an edge and respect zero feather', () => {
  const a = gray((x) => (x < 64 ? 65 : 175));
  const b = gray((x) => (x < 64 ? 65 : 175) + (x % 2 ? 18 : -18));
  const layers = [layer(0), layer(0).map((_, i) => Number(i % W >= 64))];
  const merge = (f, seams) =>
    combine(a.slice(), () => b, layers, [1, 1], W, H, f, { ...preset('smart'), seams });
  assert.deepEqual(merge(0, true), merge(0, false));
  assert.ok(Math.abs(at(merge(8, true), 63) - 65) < Math.abs(at(merge(8, false), 63) - 65));
  assert.equal(at(merge(8, true), 20), 65);
});

test('adaptive multi-source overlap is identical across tile boundaries', () => {
  for (const feather of [0, 8, 32]) {
    const opts = preset('smart'),
      pad = fusionPadding(feather, opts),
      cut = 101;
    const run = (start, w) => {
      const layers = masks(
        3,
        [
          { id: 1, size: 120, points: [[103, 32]] },
          { id: 2, size: 64, points: [[89, 30]] },
        ],
        true,
        w,
        H,
        1,
        -start,
        0,
      );
      const src = [3, 27, 45].map((n, id) =>
        gray(
          (x, y) => 125 + n * Math.sin((x + start) * 1.3 + y * 0.31 + id) + (((x + start) * y) % 9),
          w,
        ),
      );
      return combine(src[0], (i) => src[i], layers, [1, 2, 3], w, H, feather, opts);
    };
    const full = run(0, 220),
      tile = run(cut - pad, 119 + pad);
    for (let y = 0; y < H; y++)
      assert.deepEqual(
        full.slice((y * 220 + cut) * 4, (y + 1) * 220 * 4),
        tile.slice((y * (119 + pad) + pad) * 4, (y + 1) * (119 + pad) * 4),
      );
  }
});
