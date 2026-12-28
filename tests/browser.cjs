// Run with node tests/browser.cjs <path to the compiled launcher>.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'combination-'));
  const server = spawn(process.argv[2], ['-no-browser'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let browser;
  try {
    const [data] = await once(server.stdout, 'data');
    const url = data.toString().match(/http:\/\/127.0.0.1:\d+\//)[0];
    browser = await chromium.launch({ executablePath: process.env.CHROME });
    const page = await browser.newPage({ viewport: { width: 1440, height: 930 } });
    const errors = [];
    page.on('pageerror', (e) => {
      console.error(e);
      errors.push(e.message);
    });
    page.on('console', (m) => {
      if (m.type() === 'error') console.error(m.text());
    });
    page.setDefaultTimeout(12000);
    await page.goto(url);
    const click = (id) => page.locator('#' + id).click();
    const idle = () => page.locator('#busy').waitFor({ state: 'hidden' });
    await click('demo');
    await idle();
    const canvases = page.locator('canvas');
    assert.equal(await canvases.count(), 4);
    console.log(
      'Registration:',
      await page.locator('.meta').evaluateAll((els) => els.map((e) => e.title)),
    );
    if (process.env.PREVIEW) await page.screenshot({ path: process.env.PREVIEW });
    const pixels = () =>
      page.locator('#image').evaluate(async (image) => {
        await image.decode();
        const c = document.createElement('canvas');
        c.width = image.naturalWidth;
        c.height = image.naturalHeight;
        const ctx = c.getContext('2d');
        ctx.drawImage(image, 0, 0);
        return [ctx.getImageData(0, 0, 100, 100), ctx.getImageData(700, 400, 300, 250)].map(
          (region) =>
            region.data.reduce((sum, value, i) => (sum + value * (i + 1)) % 2147483647, 0),
        );
      });
    await click('compose');
    await idle();
    const baseline = await pixels();
    await click('close');
    const initial = await page.locator('#zoom').textContent();
    const pane = await canvases.nth(1).boundingBox();
    const x = pane.x + pane.width / 2,
      y = pane.y + pane.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction((z) => document.querySelector('#zoom').textContent !== z, initial);
    await page.mouse.down();
    await page.mouse.move(x + 80, y + 60, { steps: 8 });
    await page.mouse.up();
    await click('eraser');
    await page.mouse.click(x, y);
    await click('undo');
    await click('redo');
    await click('overlap');
    await page.locator('.source input').nth(1).fill('3');
    await click('brush');
    await canvases.nth(2).click();
    await click('compose');
    await idle();
    const download = async (id) => {
      const [file] = await Promise.all([page.waitForEvent('download'), click(id)]);
      return fs.readFile(await file.path());
    };
    const fused = await pixels();
    assert.equal(fused[0], baseline[0]);
    assert.notEqual(fused[1], baseline[1]);
    const png = await download('save');
    assert.equal(png.readUInt32BE(16), 1440);
    assert.equal(png.readUInt32BE(20), 900);
    await click('close');
    await page.reload();
    for (const name of ['modelA', 'modelB']) {
      const folder = path.join(tmp, name);
      await fs.mkdir(folder);
      for (const file of ['one.png', 'two.png']) await fs.writeFile(path.join(folder, file), png);
      await page.setInputFiles('#folder', folder);
      await page.waitForFunction(
        (count) => document.querySelectorAll('canvas').length === count,
        name === 'modelA' ? 1 : 2,
      );
      await idle();
    }
    await page.locator('select').nth(1).selectOption('1');
    await idle();
    await page.locator('.pane button').nth(1).click();
    const json = JSON.parse(await download('vote'));
    assert.equal(json.candidates.length, 2);
    assert.equal(json.winner.path, 'modelB/two.png');
    assert.equal(json.winner.id, 'B');
    page.on('dialog', (dialog) => dialog.accept());
    await page.locator('.source button').first().click();
    await idle();
    assert.equal(await canvases.count(), 1);
    assert.deepEqual(errors, []);
    console.log('Browser test passed');
  } finally {
    await browser?.close();
    server.kill();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
