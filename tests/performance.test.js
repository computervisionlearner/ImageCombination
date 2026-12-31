import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blur, normalize, masks } from '../web/core.js';
import { combine, preset } from '../web/harmony.js';
import { combineRegion, fusionRegion } from '../web/fusion-region.js';

// Check numerical equivalence with the strided v0.10.0 filter even when the
// support is larger than one dimension of a border tile.
function reference(input, w, h, r) {
  if (!r) return input;
  function pass(src, n, lines, stride, next) {
    const dst = new Float32Array(input.length);
    for (let l = 0; l < lines; l++) {
      const start = l * next;
      const at = (i) => src[start + Math.max(0, Math.min(n - 1, i)) * stride];
      let sum = at(0) * (r + 1);
      for (let k = 1; k <= r; k++) sum += at(k);
      for (let i = 0; i < n; i++) {
        dst[start + i * stride] = sum / (2 * r + 1);
        sum += at(i + r + 1) - at(i - r);
      }
    }
    return dst;
  }
  for (let k = 0; k < 2; k++) input = pass(pass(input, w, h, 1, w), h, w, w, 1, h);
  return input;
}

test('row-major blur matches legacy Float32 samples for thin and non-square tiles', () => {
  for (const [w, h] of [
    [1, 1],
    [17, 1],
    [1, 19],
    [23, 51],
    [217, 193],
  ]) {
    const a = Float32Array.from({ length: w * h }, (_, i) => 255 * Math.sin(i * 0.9));
    for (const r of [0, 1, 2, 3, 5, 9, 32])
      assert.deepEqual(blur(a, w, h, r), reference(a, w, h, r));
  }
});
test('normalization preserves fractional weights and zero fallback', () => {
  const layers = Array.from({ length: 5 }, (_, id) =>
    Uint8Array.from({ length: 32 }, (_, i) => (i >> id) & 1),
  );
  const weights = [0, 0.1, 2.5, 0, 888.8];
  const sum = new Float32Array(32);
  layers.forEach((a, id) => a.forEach((v, i) => (sum[i] += v * weights[id])));
  assert.deepEqual(
    normalize(layers, weights),
    layers.map((a, id) =>
      Float32Array.from(a, (v, i) => (sum[i] ? (v * weights[id]) / sum[i] : +(id === 0))),
    ),
  );
});
test('sparse crop keeps full-tile result for border, overlap, transparency, erase and feather', () => {
  const w = 351,
    h = 302;
  const images = Array.from({ length: 4 }, (_, id) =>
    Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) =>
      i % 4 === 3 ? (id === 2 && i % 11 === 0 ? 63 : 255) : (i * 43 + id * 103 + (i >> 6)) % 256,
    ),
  );
  function read(id, { x, y, width, height }) {
    const patch = new Uint8ClampedArray(width * height * 4);
    for (let j = 0; j < height; j++) {
      const p = ((j + y) * w + x) * 4;
      patch.set(images[id].subarray(p, p + width * 4), j * width * 4);
    }
    return patch;
  }
  const weights = [0.3, 2, 1, 0];
  for (const [x, y, f, mode, overlap] of [
    [0, 2, 32, 'smart', true],
    [168, 91, 8, 'classic', true],
    [350, 301, 3, 'natural', false],
    [107, 146, 0, 'detail', true],
    [142, 117, 11, 'smart', false],
  ]) {
    const options = preset(mode);
    const layers = masks(
      4,
      [
        { id: 0, size: 74, points: [[x, y]] },
        {
          id: 1,
          size: 25,
          points: [
            [x - 5, y],
            [x + 16, y + 11],
          ],
        },
        { id: 2, size: 31, points: [[x + 10, y + 5]] },
        { id: 2, size: 6, points: [[x, y]], erase: true },
        { id: 3, size: 4, points: [[w - 1, 0]] },
      ],
      overlap,
      w,
      h,
    );
    const crop = fusionRegion(layers, weights, w, h, f, options);
    assert.ok(crop.width * crop.height < w * h);
    const expected = combine(
      images[0].slice(),
      (id) => images[id],
      layers,
      weights,
      w,
      h,
      f,
      options,
    );
    const actual = combineRegion(images[0].slice(), read, layers, weights, w, h, f, options);
    assert.equal(
      actual.findIndex((v, i) => v !== expected[i]),
      -1,
      mode,
    );
  }
});
test('empty and zero-weight choices skip work, full selections stay full size', () => {
  const a = new Uint8Array(80 * 90),
    b = a.slice().fill(1);
  const region = (weights) => fusionRegion([a, b], weights, 80, 90, 12, preset('smart'));
  assert.equal(region([1, 0]), null);
  assert.deepEqual(region([1, 1]), { x: 0, y: 0, width: 80, height: 90 });
});
