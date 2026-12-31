// CHROME=/path/to/chromium node tests/bench.cjs /path/to/launcher > measurements.jsonl
// Synthetic PNGs only. No uploads, real folders, profile data or project writes.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
async function main() {
  const child = spawn(process.argv[2], ['-no-browser'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let browser;
  try {
    const [data] = await once(child.stdout, 'data');
    browser = await chromium.launch({ executablePath: process.env.CHROME });
    const page = await browser.newPage({ viewport: { width: 1440, height: 930 } });
    page.on('pageerror', (err) => console.error(err));
    page.on('console', (m) => {
      if (m.type() === 'log') console.log(m.text());
    });
    await page.goto(data.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)[0]);
    await page.evaluate(
      async ({ W, H, runs, only }) => {
        const { preset } = await import('/harmony.js');
        const { sendTask } = await import('/dispatch.js').catch(() => ({
          sendTask: async (worker, data) => worker.postMessage(data),
        }));
        const { samples } = await import('/ui.js');
        const { color } = await import('/editor.js');
        const now = () => performance.now();
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        const log = (obj) => console.log(JSON.stringify(obj));
        const files = [],
          images = [];
        for (const sample of await samples()) {
          const original = await createImageBitmap(sample.files[0].file);
          const surface = new OffscreenCanvas(W, H);
          const ctx = surface.getContext('2d');
          ctx.drawImage(original, 0, 0, W, H);
          original.close();
          const blob = await surface.convertToBlob();
          surface.width = 1;
          const file = new File([blob], 'scene.png', { type: 'image/png' });
          Object.defineProperty(file, 'webkitRelativePath', { value: sample.name + '/scene.png' });
          files.push(file);
        }
        const t = now();
        const input = document.querySelector('#folder');
        for (const file of files) {
          const dt = new DataTransfer();
          dt.items.add(file);
          input.files = dt.files;
          input.dispatchEvent(new Event('change'));
          while (document.querySelector('#busy').open) await frame();
        }
        await frame();
        await frame();
        const panes = document.querySelectorAll('#grid canvas');
        if (panes.length !== 4) throw Error('import failed');
        log({
          W,
          H,
          loadMs: now() - t,
          bytes: files.reduce((n, f) => n + f.size, 0),
          browser: navigator.userAgent,
        });
        const canvas = panes[1],
          bounds = canvas.getBoundingClientRect();
        async function cadence(kind, action) {
          const times = [];
          for (let i = 0; i < 34; i++) {
            const start = now();
            action(i);
            await frame();
            if (i >= 4) times.push(now() - start);
          }
          times.sort((a, b) => a - b);
          log({ kind, frameMedian: times[15], frameP95: times[28] });
        }
        await cadence('zoom', (i) =>
          canvas.dispatchEvent(
            new WheelEvent('wheel', {
              deltaY: i % 8 < 4 ? -100 : 100,
              clientX: bounds.x + 130,
              clientY: bounds.y + 130,
            }),
          ),
        );
        document.querySelector('#fit').click();
        await frame();
        await frame();
        for (const file of files) images.push(await createImageBitmap(file));
        const offsets = images.map(() => ({ dx: 0, dy: 0 })),
          colors = images.map((_, i) => color(i));
        const box = (id, x0, y0, x1, y1) => ({
          id,
          kind: 'lasso',
          erase: false,
          size: 1,
          points: [
            [x0, y0],
            [x1, y0],
            [x1, y1],
            [x0, y1],
            [x0, y0],
          ],
        });
        const sparse = [
          box(1, 141, 133, 347, 315),
          box(2, W * 0.51, H * 0.52, W * 0.58, H * 0.59),
          box(3, W - 490, H - 286, W - 221, H - 137),
        ];
        const dense = [
          box(1, 0, 0, W / 2, H / 2),
          box(2, W / 2, 0, W, H / 2),
          box(3, 0, H / 2, W / 2, H),
        ];
        const overlap = [
          box(1, W * 0.2, H * 0.18, W * 0.68, H * 0.78),
          box(2, W * 0.31, H * 0.31, W * 0.74, H * 0.65),
          box(3, W * 0.41, H * 0.36, W * 0.82, H * 0.61),
        ];
        const hash = async (blob) =>
          Array.from(
            new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())),
            (x) => x.toString(16).padStart(2, '0'),
          ).join('');
        async function bench(name, strokes, mode, round) {
          const worker = new Worker('/worker.js', { type: 'module' });
          const start = now();
          let last = start,
            accelerated = false;
          try {
            const result = await new Promise((resolve, reject) => {
              worker.onerror = (e) => reject(Error(e.message));
              worker.onmessage = ({ data }) => {
                if (data.progress) {
                  accelerated = !!data.accelerated;
                  last = now();
                  return;
                }
                if (data.error) reject(Error(data.error));
                else resolve(data.result);
              };
              sendTask(worker, {
                task: name === 'align' ? 'align' : 'compose',
                images,
                colors,
                strokes,
                overlap: strokes === overlap,
                offsets,
                weights: [1, 2, 1, 1],
                feather: 8,
                harmony: preset(mode),
              }).catch(reject);
            });
            const end = now();
            const data = { name, round, ms: end - start, accelerated };
            if (result.blob)
              Object.assign(data, {
                tiles: last - start,
                png: end - last,
                output: await hash(result.blob),
                mask: await hash(result.mask),
                legend: result.legend,
              });
            log(data);
          } finally {
            worker.terminate();
          }
        }
        for (let i = 0; i < runs; i++) {
          for (const params of [
            ['align', [], 'smart'],
            ['base', [], 'smart'],
            ['sparse', sparse, 'smart'],
            ['classic', dense, 'classic'],
            ['smart', dense, 'smart'],
            ['overlap', overlap, 'smart'],
          ])
            if (!only || only.split(',').includes(params[0])) await bench(...params, i);
        }
        images.forEach((im) => im.close());
      },
      {
        W: +process.env.WIDTH || 3840,
        H: +process.env.HEIGHT || 2160,
        runs: +process.env.RUNS || 3,
        only: process.env.ONLY,
      },
    );
  } finally {
    await browser?.close();
    child.kill();
  }
}
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
