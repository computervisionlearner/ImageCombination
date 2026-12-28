import test from 'node:test';
import assert from 'node:assert/strict';
import { MaskPalette } from '../web/mask.js';
import { groupOrders, reorder } from '../web/order.js';

test('empty pixels belong to A, overlapping RGB values retain all layer memberships', () => {
  const palette = new MaskPalette(['#00ff00', '#ff0000', '#0000ff']);
  const rgba = palette.tile(
    [
      [0, 0, 0, 0, 1, 1],
      [1, 0, 1, 1, 1, 0],
      [0, 0, 0, 1, 1, 0],
    ],
    6,
    1,
    0,
    5,
    1,
  );
  const values = Array.from({ length: 5 }, (_, i) => {
    assert.equal(rgba[i * 4 + 3], 255);
    const hex = '#' + Buffer.from(rgba.slice(i * 4, i * 4 + 3)).toString('hex');
    return palette.legend[hex];
  });
  assert.deepEqual(values, [[0], [1], [1, 2], [0, 1, 2], [0]]);
  assert.equal(Object.keys(new MaskPalette(Array(40).fill('#112233')).legend).length, 40);
});

test('group order and both history stacks follow folder identity across a change of base size', () => {
  const src = [1, 2, 3].map((serial) => ({
    serial,
    index: 0,
    image: { width: serial * 10, height: serial * 20 },
  }));
  const state = groupOrders(src);
  const editor = {
    strokes: [{ id: 0, size: 8, points: [[2, 4]] }],
    future: [{ id: 2, size: 4, points: [[1, 3]] }],
  };
  reorder(src, 2, 0, editor);
  state.remember();
  assert.deepEqual(editor.strokes, [{ id: 1, size: 24, points: [[6, 12]] }]);
  assert.deepEqual(editor.future, [{ id: 0, size: 12, points: [[3, 9]] }]);
  src[0].index = 1;
  state.restore();
  assert.deepEqual(
    src.map((s) => s.serial),
    [1, 2, 3],
  );
  src[2].index = 0;
  state.restore();
  assert.deepEqual(
    src.map((s) => s.serial),
    [3, 1, 2],
  );
});
