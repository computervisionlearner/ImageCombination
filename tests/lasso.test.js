import test from 'node:test';
import assert from 'node:assert/strict';
import { isClosed } from '../web/lasso.js';
import { masks, normalize } from '../web/core.js';

const loop = (id, points) => ({ id, points, kind: 'lasso', size: 1, erase: false });
const step = loop(1, [
  [1, 1],
  [5, 1],
  [5, 3],
  [3, 3],
  [3, 5],
  [1, 5],
  [1, 1],
]);

test('an open contour or retraced line cannot commit, snap tolerance is screen-relative', () => {
  assert.equal(isClosed(step.points, 1), true);
  assert.equal(
    isClosed(
      [
        [1, 1],
        [10, 1],
        [1, 1],
      ],
      1,
    ),
    false,
  );
  assert.equal(
    isClosed(
      [
        [1, 1],
        [10, 1],
        [10, 30],
        [1, 30],
      ],
      1,
    ),
    false,
  );
  const near = [
    [1, 1],
    [20, 1],
    [20, 20],
    [1, 20],
    [1, 5],
  ];
  assert.equal(isClosed(near, 2), true);
  assert.equal(isClosed(near, 3), false);
});
test('concave loop fills just its interior, independent of direction and zoom', () => {
  const expected = ['000000', '011110', '011110', '011000', '011000', '000000'].join('');
  for (const points of [step.points, step.points.slice().reverse()]) {
    const layer = masks(2, [loop(1, points)], false, 6, 6)[1];
    assert.equal(layer.join(''), expected);
    assert.equal(
      masks(
        2,
        [
          loop(
            1,
            points.map(([x, y]) => [x * 2, y * 2]),
          ),
        ],
        false,
        6,
        6,
        0.5,
      )[1].join(''),
      expected,
    );
  }
});
test('lasso respects brush order, overlap, source eraser and base fallback', () => {
  const brush = { id: 2, size: 1, points: [[2.5, 2.5]], erase: false };
  const hit = (strokes, overlap = false) => masks(3, strokes, overlap, 6, 6).map((l) => l[14]);
  assert.deepEqual(hit([brush, step]), [0, 1, 0]);
  assert.deepEqual(hit([step, brush]), [0, 0, 1]);
  assert.deepEqual(hit([brush, step], true), [0, 1, 1]);
  const erase = { ...brush, id: 1, erase: true };
  assert.deepEqual(hit([brush, step, erase], true), [0, 0, 1]);
  assert.deepEqual(
    normalize(masks(3, [brush, step, erase], false, 6, 6), [1, 1, 1]).map((l) => l[14]),
    [1, 0, 0],
  );
});
test('a tile entirely enclosed or intersected by a diagonal matches full-resolution selection', () => {
  const poly = loop(1, [
    [-9, -11],
    [1900, 5],
    [1778, 99],
    [-2, 98],
  ]);
  const full = masks(2, [poly], false, 1800, 100)[1];
  for (const [x, y] of [
    [0, 0],
    [768, 22],
    [1536, 8],
  ]) {
    const tile = masks(2, [poly], false, 250, 70, 1, -x, -y)[1];
    for (let j = 0; j < 70; j++) {
      const k = (y + j) * 1800 + x;
      assert.deepEqual(tile.slice(250 * j, 250 * (j + 1)), full.slice(k, k + 250));
    }
    if (x === 768) assert.ok(tile.every(Boolean));
  }
});
