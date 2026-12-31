// Run with node tests/retouch.cjs <compiled launcher>.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'retouch-'));
  const server = spawn(process.argv[2], ['-no-browser'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let browser;
  try {
    const [data] = await once(server.stdout, 'data');
    browser = await chromium.launch({ executablePath: process.env.CHROME });
    const page = await browser.newPage({ viewport: { width: 1440, height: 930 } });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', (e) => {
      errors.push(e);
      console.error(e);
    });
    page.on('console', (m) => {
      if (m.type() === 'error') console.error(m.text());
    });
    await page.goto(data.toString().split(/\s+/)[1]);
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 720;
      c.height = 480;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#eae6df';
      ctx.fillRect(0, 0, 720, 480);
      ctx.fillStyle = '#1c2329';
      ctx.font = 'bold 16px sans-serif';
      for (const [i, title] of [
        '01    TONAL GRADATION',
        '02    HEALING BRUSH',
        '03    STRAIGHTEN',
        '04    LINE WIDTH',
      ].entries())
        ctx.fillText(title, 36, 44 + i * 110);
      for (let x = 100; x < 620; x++) {
        ctx.fillRect(x, 80 + Math.floor((x - 360) * 0.04), 1, 4);
        if (x >= 275 && x < 445) ctx.fillRect(x, 190 + Math.round(3 * Math.cos(x / 5)), 1, 3);
        ctx.fillRect(x, 298 + Math.round(Math.sin(((x - 100) * Math.PI) / 65) * 6), 1, 5);
        ctx.fillRect(x, 402, 1, 16);
      }
      return c.toDataURL().split(',')[1];
    });
    await fs.writeFile(path.join(dir, 'chart.png'), Buffer.from(png, 'base64'));
    const click = (id) => page.locator('#' + id).click();
    const ready = () => page.waitForFunction(() => !document.querySelector('#keep').disabled);
    const painted = () =>
      page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
    const idle = () => page.locator('#busy').waitFor({ state: 'hidden' });
    const load = async () => {
      await page.setInputFiles('#folder', dir);
      await idle();
    };
    await load();
    await click('retouch');
    await ready();
    await page.locator('#studio[open]').waitFor();
    await click('lineZoom');
    await page.waitForFunction(() => document.querySelector('#lineZoom').textContent === '100%');
    const rect = await page.locator('#lineStage canvas').boundingBox();
    const screen = (x, y) => [
      rect.x + rect.width / 2 - 360 + x,
      rect.y + rect.height / 2 - 240 + y,
    ];
    const drag = async (x0, y0, x1, y1) => {
      await page.mouse.move(...screen(x0, y0));
      await page.mouse.down();
      await page.mouse.move(...screen(x1, y1), { steps: 12 });
      const overview = page.locator('#lineStage .navigationMap');
      await overview.waitFor({ state: 'visible' });
      await page.mouse.up();
      await overview.waitFor({ state: 'hidden' });
      await page.mouse.move(10, 10);
      await ready();
    };
    const sample = async (x, y) => {
      const [u, v] = screen(x, y);
      return page.locator('#lineStage canvas').evaluate(
        (c, [a, b]) => {
          const rect = c.getBoundingClientRect();
          return c
            .getContext('2d')
            .getImageData(Math.round(a - rect.left), Math.round(b - rect.top), 1, 1).data[0];
        },
        [u, v],
      );
    };
    const tool = (key) => page.locator('[data-tool=' + key + ']').click();
    await drag(100, 72, 620, 92);
    await page.fill('#tune-lift', '30');
    await ready();
    await painted();
    assert.ok((await sample(360, 82)) > 50);
    await tool('heal');
    await drag(267, 191, 453, 191);
    await painted();
    assert.ok((await sample(360, 188)) > 210);
    await tool('straighten');
    await drag(100, 300, 619, 300);
    await painted();
    assert.ok((await sample(132, 300)) < 60);
    assert.ok((await sample(132, 306)) > 210);
    await tool('width');
    await drag(100, 410, 619, 410);
    await page.fill('#tune-width', '130');
    await page.fill('#tune-width', '50');
    await ready();
    await painted();
    assert.ok((await sample(360, 403)) > 210);
    assert.ok((await sample(360, 410)) < 60);
    await click('lineUndo');
    await ready();
    await click('lineRedo');
    await ready();
    await page.locator('#before').hover();
    await page.mouse.down();
    await painted();
    assert.ok((await sample(360, 403)) < 60);
    await page.mouse.up();
    await painted();
    assert.ok((await sample(360, 403)) > 210);
    await click('lineFit');
    await page.mouse.move(10, 10);
    await painted();
    if (process.env.STUDIO_PREVIEW) await page.screenshot({ path: process.env.STUDIO_PREVIEW });
    await click('exportEdits');
    await click('skipParent');
    await idle();
    const download = async (id) => {
      const [d] = await Promise.all([page.waitForEvent('download'), click(id)]);
      return fs.readFile(await d.path());
    };
    const out = await download('save'),
      mask = await download('saveMask'),
      record = await download('saveRecord');
    const info = JSON.parse(record);
    assert.equal(info.version, 4);
    assert.equal(info.edits.length, 4);
    assert.equal(info.edits[3].width, 50);
    assert.equal(info.strokes.length, 0);
    assert.equal(out.readUInt32BE(16), 720);
    await click('editResult');
    await ready();
    await click('lineUndo');
    await click('discard');
    assert.equal(await page.textContent('#editCount'), '4');
    await page.reload();
    await load();
    await page.setInputFiles('#maskFiles', [
      { name: 'chart.json', mimeType: 'application/json', buffer: record },
      { name: 'chart.png', mimeType: 'image/png', buffer: mask },
    ]);
    await idle();
    assert.equal(await page.textContent('#editCount'), '4');
    await click('compose');
    await click('skipParent');
    await idle();
    assert.deepEqual(await download('save'), out);
    assert.deepEqual(await download('saveMask'), mask);
    await click('close');
    await click('retouch');
    await ready();
    await page.locator('#editList .row').last().locator('button').first().click();
    await page.fill('#tune-lift', '21');
    await ready();
    await click('keep');
    await click('compose');
    await click('skipParent');
    await idle();
    assert.notDeepEqual(await download('save'), out);
    await click('close');
    await click('retouch');
    await ready();
    await tool('heal');
    await click('lineLasso');
    await click('lineZoom');
    await painted();
    await page.mouse.move(...screen(230, 170));
    await page.mouse.down();
    for (const pt of [
      [470, 170],
      [470, 212],
      [230, 212],
      [230, 170],
    ])
      await page.mouse.move(...screen(...pt), { steps: 5 });
    await page.mouse.up();
    await ready();
    assert.equal(await page.locator('#editList .row').count(), 5);
    await page.locator('#editList .row button[title]').first().click();
    await ready();
    assert.equal(await page.locator('#editList .row').count(), 4);
    await click('discard');
    await page.setViewportSize({ width: 960, height: 740 });
    await painted();
    assert.ok(await page.locator('header').evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.deepEqual(errors, []);
    console.log('All four line tools, history, preview, save and project replay passed');
  } finally {
    await browser?.close();
    server.kill();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e.message.slice(0, 1000), e.stack?.split('\n').slice(-4));
  process.exitCode = 1;
});
