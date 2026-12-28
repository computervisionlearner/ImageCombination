import test from 'node:test';
import assert from 'node:assert/strict';
import { masks, normalize, register, refine, halo, fuse, paint } from '../web/core.js';

const stroke = (id, x, y, size = 3, erase = false) => ({ id, size, erase, points: [[x, y]] });
const list = [stroke(0, 1.5, 0.5), stroke(1, 3.5, 0.5)];
test('exclusive ownership, eraser and incremental replay', () => {
  const layers = masks(2, list, false, 5, 1);
  assert.deepEqual([...layers[0]], [1, 1, 0, 0, 0]);
  assert.deepEqual([...layers[1]], [0, 0, 1, 1, 1]);
  const erase = stroke(1, 2.5, 0.5, 1, true);
  paint(layers, [erase], false, 5, 1, 1, 0, 0);
  assert.deepEqual(layers, masks(2, [...list, erase], false, 5, 1));
  assert.equal(layers[1][2], 0);
  assert.equal(layers[0][2], 0);
});
test('weights normalized only over active sources with fallback to A', () => {
  const layers = masks(2, list, true, 6, 1);
  const alpha = normalize(layers, [1, 3]);
  assert.deepEqual([...alpha[0]], [1, 1, 0.25, 0, 0, 1]);
  assert.deepEqual([...alpha[1]], [0, 0, 0.75, 1, 1, 0]);
  assert.ok(normalize(layers, [0, 0])[0].every((v) => v === 1));
});
test('registration with brightness change, low texture and patch refinement', () => {
  const w = 512,
    h = 256;
  const f = (x, y) =>
    110 +
    33 * Math.sin((0.014 * x * y) / 12) +
    40 * Math.cos(x * 0.05 + y * 0.1) +
    31 * Math.sin(y * 0.31);
  const sample = (w, h, x, y) =>
    Float32Array.from({ length: w * h }, (_, i) => f((i % w) + x, Math.floor(i / w) + y));
  const a = sample(w, h, 0, 0),
    b = sample(w, h, -7, 5).map((v) => v * 0.9 + 9);
  assert.deepEqual(register(a, b, w, h), { dx: 7, dy: -5 });
  assert.equal(register(a.fill(0), b, w, h).uncertain, true);
  assert.deepEqual(refine([[sample(40, 40, 0, 0), sample(50, 50, -7, -4)]], 40, 5), {
    dx: 2,
    dy: -1,
  });
});
const pixels = (w, h, fn) =>
  Uint8ClampedArray.from({ length: 4 * w * h }, (_, i) => fn(i >> 2)[i % 4]);
const full = (w, h) => [new Uint8Array(w * h), new Uint8Array(w * h).fill(1)];
test('flat tint and missing translated edges introduce no color or luminance seam', () => {
  const w = 120,
    h = 44;
  const a = pixels(w, h, () => [125, 110, 100, 255]);
  const b = pixels(w, h, (i) => (i % w < 6 ? [0, 0, 0, 0] : [180, 160, 70, 255]));
  assert.deepEqual(
    fuse(a.slice(), () => b, full(w, h), [1, 1], w, h, 8),
    a,
  );
});
test('fine luminance transferred, A chroma and alpha preserved, weights scale residual', () => {
  const w = 90,
    h = 18;
  const a = pixels(w, h, () => [125, 110, 100, 175]);
  const b = pixels(w, h, (i) => [150 + (i % 2) * 60, 150 + (i % 2) * 60, 80 + (i % 2) * 60, 255]);
  const m = full(w, h);
  m[0].fill(1);
  const one = fuse(a.slice(), () => b, m, [0, 1], w, h, 8);
  const half = fuse(a.slice(), () => b, m, [1, 1], w, h, 8);
  assert.ok(one[4 * 41] > 145);
  for (let i = 0; i < a.length; i += 4) {
    assert.equal(one[i] - one[i + 1], 15);
    assert.equal(one[i + 3], 175);
    assert.ok(Math.abs(half[i] - (one[i] + a[i]) / 2) <= 1);
  }
});
test('tiled output including feathered stroke is identical to a single pass', () => {
  const w = 181,
    h = 65,
    feather = 14,
    pad = halo(feather);
  const strokes = [
    {
      ...stroke(1, 0, 0, 28),
      points: [
        [36, 10],
        [153, 59],
      ],
    },
  ];
  function run(x, n) {
    const a = pixels(n, h, () => [127, 124, 115, 255]);
    const b = pixels(n, h, (i) => [(i % n) + x, (((i % n) + x) * 31) % 127, 150, 255]);
    return fuse(a, () => b, masks(2, strokes, false, n, h, 1, -x, 0), [1, 1], n, h, feather);
  }
  const all = run(0, w),
    part = run(90 - pad, w - 90 + pad);
  for (let y = 0; y < h; y++)
    assert.deepEqual(
      all.slice((y * w + 90) * 4, (y + 1) * w * 4),
      part.slice((y * (w - 90 + pad) + pad) * 4, (y + 1) * (w - 90 + pad) * 4),
    );
});
test('only B and D painted: every untouched pixel stays exactly A, including erased holes', () => {
  const w = 120,
    h = 60;
  const a = pixels(w, h, (i) => [90 + (i % 10), 110, 120, 255]);
  const other = [
    null,
    pixels(w, h, (i) => [i % 2 ? 185 : 30, 125, 150, 255]),
    null,
    pixels(w, h, (i) => [145, i % 2 ? 16 : 200, 90, 255]),
  ];
  for (const overlap of [true, false]) {
    const strokes = [stroke(1, 32, 30, 50), stroke(3, 90, 30, 44), stroke(1, 28, 33, 5, true)];
    const layers = masks(4, strokes, overlap, w, h);
    for (const feather of [0, 8, 32]) {
      const out = fuse(a.slice(), (id) => other[id], layers, [1, 3, 1, 2], w, h, feather);
      const changed = new Set();
      for (let i = 0; i < w * h; i++) {
        if (a[4 * i] !== out[4 * i]) changed.add(layers[1][i] ? 1 : layers[3][i] ? 3 : -1);
        if (layers[1][i] || layers[3][i]) continue;
        for (let c = 0; c < 4; c++) assert.equal(out[4 * i + c], a[4 * i + c]);
      }
      assert.deepEqual(changed, new Set([1, 3]));
    }
  }
});
