import test from 'node:test';
import assert from 'node:assert/strict';
import { retouchPixels, defaults, validEdit, mappedEdit, patchBounds } from '../web/retouch.js';

const w = 140,
  h = 80,
  center = 40;
function picture(fn) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = fn(i % w, Math.floor(i / w));
    data.set(typeof v === 'number' ? [v, v, v, 255] : v, i * 4);
  }
  return data;
}
const value = (image, x, y) => image[4 * (y * w + x)];
const make = (tool, opts = {}) => ({
  tool,
  shape: 'brush',
  canvas: [w, h],
  size: 24,
  points: [
    [15.5, 40.5],
    [124.5, 40.5],
  ],
  ...defaults(tool),
  ...opts,
});
function run(image, tool, opts = {}) {
  const out = image.slice();
  assert.equal(retouchPixels(out, w, h, make(tool, opts)), '');
  return out;
}

test('local gray ramp softens hard edges without moving or recoloring adjacent pixels', () => {
  const a = picture((x, y) => (y >= 40 && y <= 43 ? [20, 10, 5, 211] : [245, 235, 230, 211]));
  const out = run(a, 'tone', { lift: 15, sharp: -92, radius: 2 });
  assert.ok(value(out, 72, 40) > 20);
  assert.ok(value(out, 72, 39) < 245);
  assert.ok(value(out, 72, 41) < value(out, 72, 40));
  assert.equal(value(out, 0, 40), 20);
  for (let i = 0; i < out.length; i += 4) {
    assert.equal(out[i] - out[i + 1], 10);
    assert.equal(out[i + 3], 211);
  }
  assert.deepEqual(run(a, 'tone', { sharp: 0, lift: 0 }), a);
});

test('healing takes colors only from outside, reconstructs a gradient and supports closed selections', () => {
  const clean = picture((x, y) => [x + 40, y + 125, x + 30, 255]);
  const a = clean.slice();
  for (let i = 0; i < w * h; i++)
    if (i % w >= 54 && i % w < 88 && Math.abs(Math.floor(i / w) - 40) < 6)
      a.set([0, 32, 15, 255], i * 4);
  const out = run(a, 'heal', {
    shape: 'lasso',
    points: [
      [50, 30],
      [91, 30],
      [91, 51],
      [50, 51],
    ],
    sample: 1,
  });
  assert.deepEqual(out, clean);
  const solid = picture((x, y) => (x < 30 && y <= 5 ? 10 : 210));
  const border = run(solid, 'heal', {
    size: 18,
    points: [
      [0, 2],
      [31, 2],
    ],
  });
  assert.equal(value(border, 2, 2), 210);
  const full = solid.slice();
  assert.match(retouchPixels(full, w, h, make('heal', { size: 512 })), /背景/);
  assert.deepEqual(full, solid);
});

test('straighten reconstructs both dark and bright wavy lines between chosen endpoints', () => {
  for (const dark of [true, false]) {
    const paper = dark ? 225 : 15,
      ink = dark ? 15 : 225;
    const img = picture((x, y) =>
      x >= 15 &&
      x <= 124 &&
      Math.abs(y - center - Math.round(5 * Math.sin(((x - 15) * Math.PI) / 27))) <= 1
        ? ink
        : paper,
    );
    const out = run(img, 'straighten');
    for (let x = 18; x < 122; x++) {
      assert.ok(Math.abs(value(out, x, center) - ink) < 4);
      assert.ok(Math.abs(value(out, x, center + 5) - paper) < 4);
      assert.equal(value(out, x, 1), paper);
    }
    assert.deepEqual(run(img, 'straighten', { points: make('straighten').points.reverse() }), out);
  }
});

test('diagonal line follows both endpoints with antialiased coverage; empty strokes do not invent a line', () => {
  const a = picture((x, y) =>
    x >= 20 && x <= 120 && Math.abs(y - 20 - (x - 20) * 0.4 - 3 * Math.sin(x * 0.2)) < 1.6
      ? 15
      : 230,
  );
  const out = run(a, 'straighten', {
    points: [
      [20.5, 20.5],
      [120.5, 60.5],
    ],
  });
  for (let x = 21; x < 120; x++) {
    const y = 20 + Math.round((x - 20) * 0.4);
    assert.ok(value(out, x, y) < 70);
  }
  assert.ok(out.some((v) => v > 70 && v < 210));
  const blank = picture(() => 210);
  const input = blank.slice();
  for (const tool of ['straighten', 'width']) {
    assert.match(retouchPixels(input, w, h, make(tool)), /没有识别/);
    assert.deepEqual(input, blank);
  }
});

test('width segmentation keeps the center, removes end spikes, expands symmetrically and preserves outside', () => {
  const img = picture((x, y) => (x >= 15 && x <= 124 && y >= 34 && y < 46 ? 20 : 230));
  const thin = run(img, 'width', { width: 50 }),
    wide = run(img, 'width', { width: 150 });
  const count = (image) =>
    Array.from({ length: h }, (_, y) => value(image, 70, y)).filter((v) => v < 125).length;
  assert.equal(count(thin), 6);
  assert.equal(count(wide), 18);
  assert.equal(value(thin, 15, 34), 230);
  assert.equal(value(thin, 124, 45), 230);
  assert.equal(value(thin, 70, 39), 20);
  assert.equal(value(wide, 70, 22), 230);
  assert.deepEqual(run(img, 'width', { width: 100 }), img);
  const vertical = picture((x, y) => (x >= 65 && x < 75 ? 225 : 10));
  const result = run(vertical, 'width', {
    points: [
      [70, 12],
      [70, 66],
    ],
    width: 40,
  });
  assert.equal(value(result, 65, 31), 10);
  assert.ok(value(result, 69, 31) > 205);
});

test('saved edit bounds, parameters and proportional coordinate remapping', () => {
  const op = make('tone');
  assert.ok(validEdit(op));
  for (const invalid of [
    { sharp: 101 },
    { lift: '5' },
    { canvas: [0, h] },
    { size: -1 },
    { points: [[999, 40]] },
    { tool: 'unknown' },
  ])
    assert.ok(!validEdit({ ...op, ...invalid }));
  assert.ok(!validEdit(make('straighten', { points: [[2, 2]] })));
  const scaled = mappedEdit(op, 2 * w, 2 * h);
  assert.deepEqual(scaled.points[0], [31, 81]);
  assert.equal(scaled.size, 48);
  assert.deepEqual(patchBounds(scaled, w * 2, h * 2), { x: 0, y: 44, w: w * 2, h: 74 });
  assert.deepEqual(mappedEdit(op, w, h), op);
});
