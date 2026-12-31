import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { blur, normalize } = await import(pathToFileURL(resolve(process.argv[2])));
const n = 816;
const input = Float32Array.from({ length: n * n }, (_, i) => (((i * 97) % 65521) - 32760) / 255);
function run(name, fn) {
  const samples = [];
  let result;
  for (let pass = 0; pass < 26; pass++) {
    const start = performance.now();
    result = fn();
    const elapsed = performance.now() - start;
    if (pass >= 5) samples.push(elapsed);
  }
  console.log(name, 'median ms', samples.sort((a, b) => a - b)[10]);
  return result;
}
const out = run('JS filter', () => blur(input, n, n, 9));
writeFileSync(process.argv[3], Buffer.from(out.buffer));
const layers = Array.from({ length: 4 }, (_, id) =>
  Uint8Array.from(input, (_, i) => (i >> id) & 1),
);
run('JS normalization', () => normalize(layers, [1, 2, 1, 1]));
