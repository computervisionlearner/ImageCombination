import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const load = (path) =>
  readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
const [a, b] = process.argv.slice(2).map(load);
for (const k of ['W', 'H', 'bytes', 'browser']) assert.equal(a[0][k], b[0][k], k);
assert.equal(a.length, b.length);
const groups = new Map();
for (let i = 2; i < a.length; i++) {
  const x = a[i],
    y = b[i];
  for (const key of ['name', 'round', 'output', 'mask', 'legend'])
    assert.deepEqual(x[key], y[key], x.name + ' ' + key);
  if (x.name !== 'align') assert.ok(x.output && x.mask && x.legend);
  if (!groups.has(x.name)) groups.set(x.name, [[], []]);
  const [before, after] = groups.get(x.name);
  before.push(x.ms);
  after.push(y.ms);
}
function median(times) {
  times.sort((a, b) => a - b);
  return (times[Math.floor(times.length / 2)] + times[Math.floor((times.length - 1) / 2)]) / 2;
}
for (const [name, pair] of groups) {
  const [before, after] = pair.map(median);
  console.log(
    name,
    before.toFixed(1),
    after.toFixed(1),
    'ms',
    ((1 - after / before) * 100).toFixed(1) + '%',
  );
}
