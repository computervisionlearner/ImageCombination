import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createKernels } from '../web/kernels.js';
import { blur } from '../web/core.js';
import { combine, preset } from '../web/harmony.js';
import { combineRegion } from '../web/fusion-region.js';

const bytes = await readFile(
  process.env.IC_WASM || new URL('../web/filters.wasm', import.meta.url),
);
const kernels = await createKernels(bytes);

test('self-contained C++ filter matches the JS kernel exactly, including clamped borders', () => {
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(bytes)), []);
  assert.equal(kernels.tile(897, 100), null);
  for (const [w, h] of [
    [1, 1],
    [3, 11],
    [13, 1],
    [31, 72],
    [896, 896],
  ]) {
    const input = Float32Array.from({ length: w * h }, (_, i) => Math.sin(i * 10.3) * 240);
    const f = kernels.tile(w, h);
    for (const r of w > 500 ? [32] : [0, 1, 3, 5, 9, 32]) {
      const [first, second] = f.pair(input, r, 2, 0);
      assert.deepEqual(first, blur(input, w, h, r));
      assert.deepEqual(second, blur(input, w, h, 2));
    }
  }
});

test('C++ / JS parity for weighted sources, uncovered pixels, transparency and slot reuse', () => {
  let seed = 43;
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed >>> 24;
  };
  for (const [w, h] of [
    [1, 7],
    [7, 1],
    [59, 73],
    [152, 129],
  ]) {
    const sources = Array.from({ length: 5 }, (_, i) =>
      Uint8ClampedArray.from({ length: w * h * 4 }, (_, p) =>
        p % 4 === 3 && (i === 1 || random() > 45) ? 255 : random(),
      ),
    );
    const layers = sources.map(() => Uint8Array.from({ length: w * h }, () => +(random() > 160)));
    layers[3].fill(0); // used only as an adaptive reference
    layers[1][0] = 1;
    const weights = [1.3, 1, 2.7, 0.4, 0];
    for (const mode of ['classic', 'detail', 'natural', 'smart', 'custom']) {
      const options =
        mode === 'custom'
          ? {
              ...preset('smart'),
              noise: false,
              seams: false,
              ringing: false,
              sharpness: 1,
              contrast: 99,
            }
          : preset(mode);
      for (const f of [0, 1, 8, 32]) {
        const run = (engine) =>
          combine(sources[0].slice(), (i) => sources[i], layers, weights, w, h, f, options, engine);
        const expected = run(null);
        const previous = kernels.calls;
        const result = run(kernels);
        assert.ok(kernels.calls > previous);
        assert.equal(
          result.findIndex((v, i) => v !== expected[i]),
          -1,
          mode + ' feather ' + f,
        );
      }
    }
  }
});

test('sparse C++ work area retains full-tile JS results at all four edges', () => {
  const w = 360,
    h = 281;
  const sources = Array.from({ length: 3 }, (_, id) =>
    Uint8ClampedArray.from({ length: 4 * w * h }, (_, i) =>
      i % 4 === 3 ? 255 : ((i * 7 + id * 39) ^ (i >> 4)) & 255,
    ),
  );
  for (const [x, y] of [
    [0, 0],
    [w - 1, h - 1],
    [0, 170],
    [150, h - 1],
    [211, 105],
  ]) {
    const layers = sources.map(() => new Uint8Array(w * h));
    layers[2][y * w + x] = 1;
    const options = preset('smart'),
      weights = [1, 1, 2];
    const expected = combine(
      sources[0].slice(),
      (i) => sources[i],
      layers,
      weights,
      w,
      h,
      8,
      options,
    );
    const actual = combineRegion(
      sources[0].slice(),
      (i, r) => {
        const buf = new Uint8ClampedArray(r.width * r.height * 4);
        for (let j = 0; j < r.height; j++) {
          const p = ((r.y + j) * w + r.x) * 4;
          buf.set(sources[i].subarray(p, p + r.width * 4), j * r.width * 4);
        }
        return buf;
      },
      layers,
      weights,
      w,
      h,
      8,
      options,
      kernels,
    );
    assert.deepEqual(actual, expected);
  }
});
