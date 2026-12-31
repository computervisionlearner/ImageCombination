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
  let browser, native;
  try {
    const [data] = await Promise.race([
      once(server.stdout, 'data'),
      once(server, 'exit').then(() => {
        throw new Error('Launcher exited before startup');
      }),
    ]);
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
    const canvases = page.locator('#grid canvas');
    assert.equal(await canvases.count(), 4);
    assert.equal(await page.isChecked('#align'), false);
    assert.ok(
      (await page.locator('.meta').evaluateAll((els) => els.map((el) => el.title))).every(
        (t) => t === '采样偏移 0.00, 0.00 px',
      ),
    );
    assert.equal(await page.inputValue('#harmonyMode'), 'smart');
    await page.selectOption('#harmonyMode', 'detail');
    await page.locator('#harmonyDetails summary').click();
    assert.equal(await page.isChecked('#noise'), false);
    await page.selectOption('#harmonyMode', 'natural');
    await page.fill('#sharpness', '41');
    await click('resetHarmony');
    assert.equal(await page.inputValue('#sharpness'), '90');
    await page.fill('#sharpness', '57');
    await click('ringing');
    await page.locator('#harmonyDetails summary').click();
    await click('align');
    await idle();
    assert.match(await page.locator('.meta').nth(1).getAttribute('title'), /偏移 3\./);
    console.log(
      'Registration:',
      await page.locator('.meta').evaluateAll((els) => els.map((e) => e.title)),
    );
    const columns = page.locator('.photoColumn');
    assert.equal(await columns.count(), 4);
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('#photos img')).every((im) => im.naturalWidth > 0),
    );
    if (process.env.PREVIEW) await page.screenshot({ path: process.env.PREVIEW });
    const resize = async (panel, grip, toggle, delta) => {
      const width = () => page.locator('#' + panel).evaluate((el) => el.offsetWidth);
      const original = await width();
      const { x, y, height } = await page.locator('#' + grip).boundingBox();
      await page.mouse.move(x + 4, y + height / 2);
      await page.mouse.down();
      await page.mouse.move(x + 4 + delta, y + height / 2, { steps: 5 });
      await page.mouse.up();
      assert.ok(Math.abs((await width()) - (original + delta)) < 2);
      await click(toggle);
      assert.equal(await width(), 0);
      await click(toggle);
      assert.ok(Math.abs((await width()) - (original + delta)) < 2);
      await page.locator('#' + grip).dblclick();
      assert.equal(await width(), original);
    };
    await resize('sidebar', 'sidebarGrip', 'sidebarToggle', 55);
    await resize('library', 'libraryGrip', 'libraryToggle', 75);
    await click('sidebarToggle');
    await click('libraryToggle');
    assert.equal(await page.locator('#grid').evaluate((e) => e.clientWidth), 1440);
    await click('sidebarToggle');
    await click('libraryToggle');
    await page.setViewportSize({ width: 960, height: 740 });
    // Panel widths are updated by ResizeObserver after the viewport changes.
    await page.waitForFunction(() => {
      const el = document.querySelector('#photos');
      return el.scrollWidth > el.clientWidth;
    });
    await page.locator('.columnTitle .row').last().click();
    await page.waitForFunction(() => document.querySelector('#photos').scrollLeft > 0);
    await page.setViewportSize({ width: 1440, height: 930 });
    await page.waitForFunction(() => {
      const el = document.querySelector('#photos');
      return el.scrollWidth === el.clientWidth;
    });
    const pixels = () =>
      page.locator('#save').evaluate(async (a) => {
        const image = new Image();
        image.src = a.href;
        await image.decode();
        const c = document.createElement('canvas');
        c.width = image.width;
        c.height = image.height;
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
    // No strokes: the output is A. Compare the rendered viewport byte-for-byte.
    const ref = page.locator('#reference');
    const screen = () => ref.evaluate((c) => c.toDataURL());
    const sourceA = page.locator('#previewSources button').first();
    for (const full of [false, true]) {
      if (full) {
        await click('actual');
        await page.locator('.preview').evaluate((el) => el.scrollTo(76, 103));
        await page.waitForFunction(() => document.querySelector('.preview').scrollTop === 103);
      }
      await sourceA.hover();
      await page.evaluate(
        () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))),
      );
      const original = await screen();
      await page.mouse.down();
      assert.ok(original === (await screen()), 'identical pixels expected while comparing A');
      await page.mouse.up();
      assert.ok(original === (await screen()), 'release should restore output');
    }
    await click('close');
    const initial = await page.locator('#zoom').textContent();
    const pane = await canvases.nth(1).boundingBox();
    const x = pane.x + pane.width / 2,
      y = pane.y + pane.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction((z) => document.querySelector('#zoom').textContent !== z, initial);
    const zoom = await page.locator('#zoom').textContent();
    assert.deepEqual(
      await page.locator('.zoomReadout:visible').allTextContents(),
      Array(4).fill(zoom),
    );
    const swap = page.locator('.compare').first().locator('button').first();
    const sameImage = () =>
      page.evaluate(() => {
        const [a, b] = document.querySelectorAll('canvas');
        return a.toDataURL() === b.toDataURL();
      });
    await swap.hover();
    await page.mouse.down();
    await page.waitForFunction(() => {
      const [a, b] = document.querySelectorAll('canvas');
      return a.toDataURL() === b.toDataURL();
    });
    assert.equal(await page.locator('#zoom').textContent(), zoom);
    await page.mouse.move(x, y);
    await page.mouse.up();
    assert.equal(await page.locator('#undo').isDisabled(), true);
    await page.waitForFunction(() => {
      const [a, b] = document.querySelectorAll('canvas');
      return a.toDataURL() !== b.toDataURL();
    });
    assert.equal(await sameImage(), false);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 80, y + 60, { steps: 8 });
    await page.waitForFunction(
      () => document.querySelectorAll('.navigationMap:not([hidden])').length === 4,
    );
    const viewport = await page
      .locator('.viewportRect')
      .first()
      .evaluate((el) => [parseFloat(el.style.width), parseFloat(el.style.height)]);
    assert.ok(Math.abs(Math.min(...viewport) - 100 * Math.exp(-0.15)) < 0.1);
    if (process.env.MAP_PREVIEW) await page.screenshot({ path: process.env.MAP_PREVIEW });
    await page.mouse.up();
    await page.locator('.navigationMap:visible').first().waitFor({ state: 'hidden' });
    await swap.focus();
    await page.keyboard.down('Space');
    assert.equal(await swap.getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    await page.keyboard.up('Space');
    assert.equal(await page.locator('#undo').isDisabled(), false);
    assert.equal(await swap.getAttribute('aria-pressed'), 'false');
    await click('eraser');
    await page.mouse.click(x, y);
    await click('undo');
    await click('redo');
    await click('overlap');
    await page.locator('.columnTitle input').nth(1).fill('3');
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
    const controls = page.locator('#previewSources button');
    assert.equal(await controls.count(), 4);
    const preview = page.locator('.preview');
    const href = await page.locator('#save').getAttribute('href');
    const scroll = () => preview.evaluate((el) => [el.scrollLeft, el.scrollTop]);
    for (const full of [false, true]) {
      if (full) {
        await click('actual');
        await preview.evaluate((el) => el.scrollTo(125, 150));
      }
      const position = await scroll();
      if (full) assert.deepEqual(position, [125, 150]);
      const samples = new Set();
      for (let i = 0; i < 4; i++) {
        await controls.nth(i).hover();
        await page.mouse.down();
        assert.equal(
          await page.locator('#viewing').textContent(),
          '来源 ' + String.fromCharCode(65 + i),
        );
        assert.equal(await page.locator('#reference').isVisible(), true);
        const sample = await page.locator('#reference').evaluate((el) => {
          const rect = el.getBoundingClientRect(),
            frame = document.querySelector('.preview').getBoundingClientRect();
          if (Math.abs(rect.x - frame.x) > 1 || Math.abs(rect.y - frame.y) > 1)
            throw Error('reference displacement');
          return el
            .getContext('2d')
            .getImageData(0, 0, el.width, el.height)
            .data.reduce((n, v, j) => (j % 157 ? n : (n + v * j) % 2147483647), 0);
        });
        samples.add(sample);
        await page.mouse.move(5, 5);
        await page.mouse.up();
        assert.equal(await page.locator('#viewing').textContent(), '融合结果');
        assert.equal(await page.locator('#reference').isVisible(), true);
        assert.deepEqual(await scroll(), position);
        assert.equal(await page.locator('#save').getAttribute('href'), href);
      }
      assert.equal(samples.size, 4);
    }
    await controls.first().focus();
    await page.keyboard.down('Enter');
    assert.equal(await page.locator('#reference').count(), 1);
    await page.keyboard.up('Enter');
    assert.equal(await page.locator('#reference').isVisible(), true);
    assert.deepEqual(await pixels(), fused);
    const png = await download('save');
    assert.equal(png.readUInt32BE(16), 1440);
    assert.equal(png.readUInt32BE(20), 900);
    const maskBuffer = await download('saveMask');
    const recordBuffer = await download('saveRecord');
    const savedProject = JSON.parse(recordBuffer);
    assert.equal(savedProject.sources[1].weight, 3);
    assert.equal(savedProject.align, true);
    assert.deepEqual(savedProject.harmony, {
      mode: 'natural',
      sharpness: 57,
      contrast: 80,
      noise: true,
      ringing: false,
      seams: true,
    });
    assert.ok(savedProject.overlap);
    assert.ok(savedProject.strokes.length >= 3);
    await click('close');
    await page.reload();
    await click('demo');
    await idle();
    const importPair = async (mask, record) => {
      await page.setInputFiles('#maskFiles', [
        { name: 'saved.json', mimeType: 'application/json', buffer: record },
        { name: 'saved.png', mimeType: 'image/png', buffer: mask },
      ]);
      await idle();
    };
    await importPair(png, recordBuffer);
    assert.match(await page.textContent('#toast'), /不一致/);
    assert.equal(await page.isChecked('#align'), false);
    await page.evaluate(
      ([mask, record]) => {
        const transfer = new DataTransfer();
        for (const [base64, name] of [
          [mask, 'chart.png'],
          [record, 'chart.json'],
        ]) {
          const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
          transfer.items.add(new File([bytes], name));
        }
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer }));
      },
      [maskBuffer.toString('base64'), recordBuffer.toString('base64')],
    );
    await idle();
    assert.equal(await page.isChecked('#align'), true);
    assert.equal(await page.inputValue('#harmonyMode'), 'natural');
    assert.equal(await page.inputValue('#sharpness'), '57');
    assert.equal(await page.isChecked('#ringing'), false);
    assert.equal(await page.locator('.columnTitle input').nth(1).inputValue(), '3');
    await click('compose');
    await idle();
    assert.deepEqual(await download('save'), png);
    assert.deepEqual(await download('saveMask'), maskBuffer);
    await click('close');
    await click('undo');
    await canvases.last().click();
    await click('compose');
    await idle();
    assert.notDeepEqual(await download('saveMask'), maskBuffer);
    await click('close');
    await page.reload();
    await click('demo');
    await idle();
    const oldBrush = { ...savedProject, version: 1 };
    delete oldBrush.harmony;
    await importPair(maskBuffer, Buffer.from(JSON.stringify(oldBrush)));
    assert.equal(await page.inputValue('#harmonyMode'), 'classic');
    await page.reload();
    await click('demo');
    await idle();
    await page.keyboard.press('l');
    assert.equal(await page.getAttribute('#lasso', 'aria-pressed'), 'true');
    const contour = async (finish) => {
      const { x, y, width, height } = await canvases.nth(1).boundingBox();
      const mouse = (a, b) => page.mouse.move(x + width / 2 + a, y + height / 2 + b, { steps: 4 });
      await mouse(-50, -40);
      await page.mouse.down();
      await mouse(50, -40);
      await mouse(50, 40);
      await mouse(-50, 40);
      if (finish === 'cancel') await page.keyboard.press('Escape');
      if (finish !== 'open') await mouse(-48, -39);
      await page.mouse.up();
    };
    await contour('open');
    assert.match(await page.textContent('#toast'), /未闭合/);
    assert.ok(await page.isDisabled('#undo'));
    await contour('cancel');
    assert.ok(await page.isDisabled('#undo'));
    await contour('close');
    assert.ok(await page.isEnabled('#undo'));
    await click('undo');
    assert.ok(await page.isDisabled('#undo'));
    await contour('open');
    assert.ok(await page.isEnabled('#redo'));
    await click('redo');
    await page.mouse.move(5, 5);
    if (process.env.LASSO_PREVIEW) {
      await page.locator('#toast').waitFor({ state: 'hidden' });
      await page.screenshot({ path: process.env.LASSO_PREVIEW });
    }
    if (process.env.HARMONY_PREVIEW) {
      await page.locator('#toast').waitFor({ state: 'hidden' });
      await page.locator('#harmonyDetails summary').click();
      await page.locator('#resetHarmony').scrollIntoViewIfNeeded();
      await page.screenshot({ path: process.env.HARMONY_PREVIEW });
      await page.locator('#harmonyDetails summary').click();
    }
    await click('compose');
    await idle();
    const drawnPNG = await download('save');
    const drawnMask = await download('saveMask');
    const drawnJSON = await download('saveRecord');
    const drawing = JSON.parse(drawnJSON);
    assert.equal(drawing.version, 3);
    assert.equal(drawing.harmony.mode, 'smart');
    assert.equal(drawing.strokes.length, 1);
    assert.equal(drawing.strokes[0].kind, 'lasso');
    const colors = await page.locator('#saveMask').evaluate(async (el) => {
      const image = new Image();
      image.src = el.href;
      await image.decode();
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.canvas.width = image.width;
      ctx.canvas.height = image.height;
      ctx.drawImage(image, 0, 0);
      const pixel = (x, y) =>
        '#' +
        Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3), (v) =>
          v.toString(16).padStart(2, '0'),
        ).join('');
      return [pixel(1, 1), pixel(720, 450), pixel(768, 450)];
    });
    assert.deepEqual(colors, [
      drawing.sources[0].maskValue,
      drawing.sources[1].maskValue,
      drawing.sources[1].maskValue,
    ]);
    await click('close');
    await page.reload();
    await click('demo');
    await idle();
    await importPair(drawnMask, drawnJSON);
    assert.ok(await page.isEnabled('#undo'));
    await click('compose');
    await idle();
    assert.deepEqual(await download('saveMask'), drawnMask);
    assert.deepEqual(await download('save'), drawnPNG);
    await click('close');
    await page.reload();
    await click('demo');
    await idle();
    await importPair(
      drawnMask,
      Buffer.from(JSON.stringify({ ...drawing, harmony: { mode: 'bogus' } })),
    );
    assert.match(await page.textContent('#toast'), /无效/);
    assert.ok(await page.isDisabled('#undo'));
    const oldLasso = { ...drawing, version: 2 };
    delete oldLasso.harmony;
    await importPair(drawnMask, Buffer.from(JSON.stringify(oldLasso)));
    assert.equal(await page.inputValue('#harmonyMode'), 'classic');
    await click('compose');
    await idle();
    const oldPNG = await download('save');
    await click('close');
    await page.selectOption('#harmonyMode', 'smart');
    await page.selectOption('#harmonyMode', 'classic');
    await click('compose');
    await idle();
    assert.deepEqual(await download('save'), oldPNG);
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
    const indices = () =>
      page.locator('.columnTitle select').evaluateAll((s) => s.map((e) => e.selectedIndex));
    await page.locator('.columnTitle .row').nth(1).click();
    await columns.nth(1).locator('.photoList button').nth(1).click();
    await idle();
    assert.deepEqual(await indices(), [0, 1]);
    await page.keyboard.press('ArrowRight');
    await idle();
    assert.deepEqual(await indices(), [1, 0]);
    await page.keyboard.press('ArrowLeft');
    await idle();
    assert.deepEqual(await indices(), [0, 1]);
    await page.locator('.columnTitle select').nth(1).selectOption('0');
    await idle();
    await page.locator('.columnTitle select').nth(1).selectOption('1');
    await idle();
    await page.locator('.pane [data-icon=star]').nth(1).click();
    await swap.focus();
    await page.keyboard.down('Space');
    assert.equal(await swap.getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    await page.keyboard.up('Space');
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.keyboard.press('ArrowLeft');
    assert.deepEqual(await indices(), [0, 1]);
    const json = JSON.parse(await download('vote'));
    assert.equal(json.candidates.length, 2);
    assert.equal(json.winner.path, 'modelB/two.png');
    assert.equal(json.winner.id, 'B');
    page.on('dialog', (dialog) => dialog.accept());
    await page.locator('.columnTitle .removeSource').first().click();
    await idle();
    assert.equal(await canvases.count(), 1);
    assert.equal(await columns.count(), 1);
    assert.equal(await columns.first().locator('.tag').textContent(), 'A');
    await page.reload();
    assert.equal(await page.locator('#rootForm').isVisible(), false);
    await page.setInputFiles('#rootFiles', tmp);
    await page.locator('.folderRow').filter({ hasText: 'modelA' }).locator('.treeAdd').click();
    await idle();
    assert.deepEqual(await indices(), [0]);
    assert.equal(await columns.first().locator('.photoList button').count(), 2);
    if (process.env.IC_TEST_BINARY) {
      native = spawn(process.env.IC_TEST_BINARY, ['-test.run=^TestBrowserLauncher$'], {
        env: { ...process.env, IC_TEST_DIR: tmp },
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      const [addr] = await once(native.stdout, 'data');
      await page.goto(addr.toString().trim());
      await click('start');
      await idle();
      await click('add');
      await idle();
      assert.deepEqual(await indices(), [0, 0]);
      await page.keyboard.press('ArrowRight');
      await idle();
      assert.deepEqual(await indices(), [1, 1]);
      const dragSource = async (from, to) => {
        const rows = page.locator('.columnTitle .row');
        await rows.nth(from).dragTo(rows.nth(to));
        await idle();
      };
      const checkOrder = async (name) => {
        assert.equal(await columns.first().locator('.name').textContent(), name);
        assert.equal(await columns.first().locator('.setBase').textContent(), '基底');
        assert.ok((await page.locator('.pane .name').first().textContent()).startsWith(name));
      };
      await canvases.first().click();
      await dragSource(1, 0);
      await checkOrder('modelB');
      for (const name of ['two.png', 'two_1.png']) {
        await click('compose');
        await idle();
        const saved = path.join(tmp, 'combine', name);
        assert.ok((await page.locator('#savedPath').textContent()).includes(saved));
        assert.deepEqual(await fs.readFile(saved), await download('save'));
        const mask = await fs.readFile(path.join(tmp, 'mask', name));
        const record = await fs.readFile(path.join(tmp, 'mask', name.replace('.png', '.json')));
        assert.deepEqual(mask, await download('saveMask'));
        assert.deepEqual(record, await download('saveRecord'));
        assert.equal(JSON.parse(record).sources[0].path, 'modelB/two.png');
        assert.equal(JSON.parse(record).strokes[0].id, 1);
        await click('close');
      }
      await click('prev');
      await idle();
      await checkOrder('modelA');
      await click('next');
      await idle();
      await checkOrder('modelB');
      await dragSource(0, 1);
      await checkOrder('modelA');
      await click('prev');
      await idle();
      await page.setInputFiles(
        '#maskFiles',
        ['two_1.png', 'two_1.json'].map((f) => path.join(tmp, 'mask', f)),
      );
      await idle();
      await checkOrder('modelB');
      assert.deepEqual(await indices(), [1, 1]);
      assert.equal(await page.isDisabled('#undo'), false);
      await click('add');
      await idle();
      assert.equal(await canvases.count(), 3);
      await click('settings');
      await click('browse');
      await page.waitForFunction(() =>
        document.querySelector('#outputPath').textContent.endsWith('自定义'),
      );
      await page.fill('#filename', '方案一');
      await click('apply');
      await click('compose');
      await idle();
      assert.deepEqual(
        await fs.readFile(path.join(tmp, '自定义', '方案一.png')),
        await download('save'),
      );
      assert.deepEqual(
        await fs.readFile(path.join(tmp, '自定义', 'mask', '方案一.json')),
        await download('saveRecord'),
      );
      await click('close');
      await page.reload();
      await page.setInputFiles('#folder', path.join(tmp, 'modelA'));
      await idle();
      await click('compose');
      await click('pickParent');
      await idle();
      assert.deepEqual(
        await fs.readFile(path.join(tmp, 'combine', 'one.png')),
        await download('save'),
      );
      await click('close');

      // Four folders, two different bases. Preserve all three files of group 1.
      await page.reload();
      for (let i = 1; i <= 4; i++) {
        const dir = path.join(tmp, 'sr' + i);
        await fs.mkdir(dir);
        for (const group of [1, 2]) {
          const data = await page.evaluate(
            ([i, group]) => {
              const c = document.createElement('canvas');
              c.width = 128;
              c.height = 96;
              const ctx = c.getContext('2d');
              ctx.fillStyle = 'rgb(' + i * 40 + ',100,' + group * 40 + ')';
              ctx.fillRect(0, 0, 128, 96);
              ctx.fillStyle = 'white';
              ctx.fillRect(64, 40, i, 12);
              return c.toDataURL().split(',')[1];
            },
            [i, group],
          );
          await fs.writeFile(path.join(dir, 'scene' + group + '.png'), Buffer.from(data, 'base64'));
        }
        await page.setInputFiles('#folder', dir);
        await idle();
      }
      let firstGroup;
      const history = () =>
        Promise.all(
          ['combine/scene1.png', 'mask/scene1.png', 'mask/scene1.json'].map((f) =>
            fs.readFile(path.join(tmp, f)),
          ),
        );
      for (const group of [1, 2]) {
        if (group === 2) {
          await click('next');
          await idle();
          await columns.nth(1).locator('.setBase').click();
          await idle();
        }
        await checkOrder('sr' + group);
        await canvases.last().click();
        await click('compose');
        await click('pickParent');
        await idle();
        assert.equal(JSON.parse(await download('saveRecord')).sources[0].folder, 'sr' + group);
        const color = await page.locator('#save').evaluate(async (el) => {
          const image = new Image();
          image.src = el.href;
          await image.decode();
          const ctx = document.createElement('canvas').getContext('2d');
          ctx.drawImage(image, 0, 0);
          return [...ctx.getImageData(0, 0, 1, 1).data];
        });
        assert.deepEqual(color, [40 * group, 100, 40 * group, 255]);
        await click('close');
        if (group === 1) firstGroup = await history();
      }
      await click('prev');
      await idle();
      await checkOrder('sr1');
      assert.deepEqual(await history(), firstGroup);
      await click('next');
      await idle();
      await checkOrder('sr2');
      await importPair(firstGroup[1], firstGroup[2]);
      await checkOrder('sr1');
      await click('compose');
      await idle();
      assert.deepEqual(await download('save'), firstGroup[0]);
      assert.deepEqual(await history(), firstGroup);
      await click('close');
      await page.reload();
      const rootDir = path.join(tmp, '超分测试');
      const charts = await page.evaluate(async () => {
        const { samples } = await import('/ui.js');
        return Promise.all(
          (await samples()).map(async (s) => {
            const reader = new FileReader();
            return new Promise((resolve) => {
              reader.onload = () => resolve(reader.result.split(',')[1]);
              reader.readAsDataURL(s.files[0].file);
            });
          }),
        );
      });
      for (const [i, name] of ['模型一', '模型二', '模型三', '模型四'].entries()) {
        const target = path.join(rootDir, '候选', name);
        await fs.mkdir(target, { recursive: true });
        await fs.writeFile(path.join(target, 'one.png'), Buffer.from(charts[i], 'base64'));
        await fs.writeFile(path.join(target, 'two.png'), png);
      }
      for (let i = 0; i < 12; i++) await fs.mkdir(path.join(rootDir, '0' + i));
      const openRoot = async (dir) => {
        await page.fill('#rootPath', '"' + dir + '"');
        await page.press('#rootPath', 'Enter');
        await idle();
      };
      await openRoot(rootDir);
      const rowFor = (name) => page.locator('.folderRow').filter({ hasText: name });
      assert.equal(await rowFor('模型一').count(), 0);
      await rowFor('候选').locator('.treeToggle').click();
      await rowFor('模型一').click({ button: 'right' });
      assert.ok(
        await page.locator('#tree').evaluate((el) => {
          el.dispatchEvent(new Event('scroll'));
          return el.scrollTop > 0;
        }),
      );
      assert.match(await page.textContent('#compareFolder'), /Add to Compare/);
      await click('compareFolder');
      await idle();
      await click('libraryToggle');
      for (const name of ['模型二', '模型三', '模型四']) {
        await rowFor(name).locator('.treeAdd').click();
        await idle();
      }
      assert.equal(await columns.count(), 4);
      assert.ok(await page.isVisible('#library'));
      await rowFor('模型二').locator('.treeAdd').click();
      assert.equal(await columns.count(), 4);
      await click('overlap');
      await columns.nth(1).locator('input').fill('2.5');
      await columns.nth(1).locator('input').blur();
      await dragSource(1, 0);
      await checkOrder('模型二');
      assert.equal(await columns.first().locator('input').inputValue(), '2.5');
      assert.equal(await rowFor('模型二').locator('.treeAdd').textContent(), 'A');
      await columns.nth(2).locator('.photoList button').last().click();
      await idle();
      assert.match(await page.locator('.pane .name').nth(2).textContent(), /two.png/);
      await click('move');
      const bounds = await canvases.first().boundingBox();
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      for (let i = 0; i < 7; i++) await page.mouse.wheel(0, -120);
      await page.mouse.down();
      const box = page.locator('.viewportRect').first();
      await box.waitFor({ state: 'visible' });
      const startX = (await box.boundingBox()).x;
      await page.mouse.move(bounds.x + bounds.width / 2 + 65, bounds.y + bounds.height / 2, {
        steps: 4,
      });
      await page.waitForFunction(
        (x) => document.querySelector('.viewportRect').getBoundingClientRect().x < x,
        startX,
      );
      if (process.env.TREE_PREVIEW) await page.screenshot({ path: process.env.TREE_PREVIEW });
      await page.mouse.up();
      await box.waitFor({ state: 'hidden' });
      await click('compose');
      await idle();
      const treeRecord = await download('saveRecord');
      assert.equal(JSON.parse(treeRecord).sources[0].treePath, '候选/模型一');
      assert.ok(!treeRecord.toString().includes(tmp));
      assert.deepEqual(
        await fs.readFile(path.join(rootDir, '候选', 'combine', 'one.png')),
        await download('save'),
      );
      await click('close');
      await openRoot(path.join(rootDir, '候选'));
      await rowFor('模型一').locator('.treeAdd').click();
      assert.equal(await columns.count(), 4);
      await openRoot(tmp);
      assert.equal(await columns.count(), 4);
      await openRoot(rootDir);
      await rowFor('候选').locator('.treeToggle').click();
      await rowFor('模型一').waitFor();
      await columns.first().locator('.removeSource').click();
      await idle();
      assert.equal(await columns.count(), 3);
      assert.equal(await rowFor('模型一').locator('.treeAdd').textContent(), '+');
    }
    assert.deepEqual(errors, []);
    console.log('Browser test passed');
  } finally {
    await browser?.close();
    native?.kill();
    server.kill();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
