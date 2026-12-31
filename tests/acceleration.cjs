// Compare real workers with WebAssembly available and blocked. Pass a v0.10.0
// launcher as the optional second binary to check the previous release too.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');

async function run(browser, launcher, mode) {
  const child = spawn(launcher, ['-no-browser'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const context = await browser.newContext();
  try {
    const [data] = await once(child.stdout, 'data');
    const page = await context.newPage();
    if (mode === 'fallback') await context.route('**/filters.wasm', (route) => route.abort());
    await page.goto(data.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)[0]);
    return await page.evaluate(async (mode) => {
      const { preset } = await import('/harmony.js');
      const { color } = await import('/editor.js');
      const send =
        mode === 'old'
          ? async (w, msg) => w.postMessage(msg)
          : (await import('/dispatch.js')).sendTask;
      const images = [];
      for (let i = 0; i < 4; i++) {
        const w = i === 2 ? 493 : 986,
          h = i === 2 ? 409 : 818;
        const surface = new OffscreenCanvas(w, h);
        const ctx = surface.getContext('2d');
        const pixels = ctx.createImageData(w, h);
        for (let p = 0; p < pixels.data.length; p += 4) {
          pixels.data[p] = (p * 23 + (p >> 7) + i * 50) & 255;
          pixels.data[p + 1] = (p * 5 + i * 17) & 255;
          pixels.data[p + 2] = (p >> 6) & 255;
          pixels.data[p + 3] = p % 13 === 0 ? i * 64 : 255;
        }
        ctx.putImageData(pixels, 0, 0);
        images.push(await createImageBitmap(await surface.convertToBlob()));
      }
      const hash = async (blob) => [
        ...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())),
      ];
      const checks = [];
      for (const [style, feather, overlap] of [
        ['classic', 0, false],
        ['natural', 32, true],
        ['smart', 8, true],
        ['detail', 1, false],
      ]) {
        const worker = new Worker('/worker.js', { type: 'module' });
        let accelerated = false;
        const request = {
          task: 'compose',
          images,
          colors: images.map((_, i) => color(i)),
          offsets: [
            { dx: 0, dy: 0 },
            { dx: 0.33, dy: -0.37 },
            { dx: 0, dy: 0 },
            { dx: -1, dy: 3 },
          ],
          weights: overlap ? [1, 2.5, 0.7, 1] : [1, 1, 1, 1],
          strokes: [
            {
              id: 1,
              size: 31,
              points: [
                [712, 700],
                [794, 814],
              ],
            },
            {
              id: 2,
              size: 1,
              kind: 'lasso',
              points: [
                [731, 740],
                [920, 779],
                [761, 799],
                [731, 740],
              ],
            },
            {
              id: 3,
              size: 46,
              points: [
                [750, 758],
                [770, 790],
              ],
            },
            {
              id: 1,
              size: 5,
              erase: true,
              points: [
                [740, 754],
                [791, 790],
              ],
            },
            {
              id: 2,
              size: 30,
              points: [
                [0, 0],
                [31, 14],
              ],
            },
          ],
          feather,
          overlap,
          harmony: preset(style),
        };
        try {
          const result = await new Promise((resolve, reject) => {
            worker.onerror = (e) => reject(Error(e.message));
            worker.onmessage = ({ data }) => {
              if (data.progress) {
                accelerated = !!data.accelerated;
                return;
              }
              if (data.error) reject(Error(data.error));
              else resolve(data.result);
            };
            send(worker, request).catch(reject);
          });
          if ((mode === 'cpp') !== accelerated) throw Error(mode + ' unexpected filter backend');
          if (images.some((img) => !img.width)) throw Error('Original image detached');
          checks.push([style, await hash(result.blob), await hash(result.mask), result.legend]);
        } finally {
          worker.terminate();
        }
      }
      for (const img of images) img.close();
      return checks;
    }, mode);
  } finally {
    await context.close();
    child.kill();
  }
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  try {
    const reference = await run(browser, process.argv[2], 'cpp');
    assert.deepEqual(await run(browser, process.argv[2], 'fallback'), reference);
    console.log('C++ and forced JS fallback matched in all four modes');
    if (process.argv[3]) {
      assert.deepEqual(await run(browser, process.argv[3], 'old'), reference);
      console.log(
        'Prior release and C++ matched across seams, alpha, scaling and fractional offsets',
      );
    }
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
