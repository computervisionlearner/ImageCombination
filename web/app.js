import { openStudio } from './studio.js';
import { Editor, $, color, tag } from './editor.js';
import { decorate, foldersFromDrop, samples } from './ui.js';

import { desktop, chooseSource, setupOutput, readBlob } from './storage.js';
import { describeProject, readProject } from './project.js';
import { groupOrders, reorder, enableSort } from './order.js';
import { harmonyPanel } from './harmony-panel.js';
import { setupLibrary } from './library.js';
import { addComparison, setupPreview, releaseComparison } from './comparison.js';

decorate();
const editor = new Editor(notify);
const sources = [];
const orders = groupOrders(sources);
const harmony = harmonyPanel();
let serial = 0;
const saveOutput = setupOutput(sources);
const preview = setupPreview(sources);
const library = setupLibrary(sources, changeImages, editor);
let edits = [];
let winner = null,
  overlap = false,
  currentWorker,
  toastTimer;

function notify(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 4500);
}

function worker(task, options = {}) {
  return new Promise((resolve, reject) => {
    $('cancel').hidden = false;
    const w = (currentWorker = new Worker('./worker.js', { type: 'module' }));
    const stop = () => {
      w.terminate();
      currentWorker = null;
    };
    $('cancel').onclick = () => {
      stop();
      reject(new Error('操作已取消'));
    };
    $('busy').oncancel = (e) => {
      e.preventDefault();
      $('cancel').click();
    };
    w.onmessage = ({ data }) => {
      if (data.progress) {
        $('busy').querySelector('progress').value = data.progress;
        if (data.progress === 1) $('progress').textContent = '正在编码 PNG…';
        return;
      }
      stop();
      if (data.error) reject(new Error(data.error));
      else resolve(data.result);
    };
    w.onerror = (e) => {
      stop();
      reject(new Error(e.message || '图像处理失败，请使用新版 Chrome 或 Edge'));
    };
    w.postMessage({ task, images: sources.map((s) => s.image), ...options });
  });
}

async function run(title, fn) {
  if (document.querySelector('dialog[open]')) return;
  $('progress').textContent = title;
  $('busy').querySelector('progress').removeAttribute('value');
  $('cancel').hidden = true;
  $('busy').oncancel = (e) => e.preventDefault();
  $('busy').showModal();
  try {
    return await fn();
  } catch (e) {
    notify(e.message);
  } finally {
    currentWorker?.terminate();
    currentWorker = null;
    $('busy').close();
  }
}

function compatible() {
  const a = sources[0]?.image;
  return sources.every(
    ({ image: b }) => Math.abs((b.width * a.height) / (b.height * a.width) - 1) < 0.01,
  );
}

async function align() {
  for (const s of sources) s.offset = { dx: 0, dy: 0 };
  if (sources.length > 1 && $('align').checked && compatible()) {
    $('progress').textContent = '正在配准至 A 图…';
    try {
      const shifts = await worker('align');
      sources.forEach((s, i) => (s.offset = shifts[i]));
      if (shifts.some((o) => o.uncertain))
        notify('部分图像匹配置信度低，已保留原位置，请检查对齐情况');
    } catch (e) {
      $('align').checked = false;
      notify(e.message + '，已关闭配准');
    }
  }
  render();
}

function allowReset() {
  return (
    !(editor.strokes.length || editor.future.length || winner || edits.length) ||
    confirm('更改对比图组将清空笔迹、局部修图与优胜标记，继续吗？')
  );
}

function changeImages(requested) {
  const changes = requested.filter(([s, index]) => index !== s.index);
  if (!changes.length || !allowReset()) return;
  run('正在切换图片…', async () => {
    // Commit only after every selected file has decoded successfully.
    const staged = [];
    try {
      for (const [s, index] of changes) {
        const image = await createImageBitmap(await readBlob(s.files[index]));
        staged.push({ s, index, image });
      }
    } catch {
      for (const { image } of staged) image.close();
      const [source, index] = changes[staged.length];
      throw new Error('无法读取 ' + source.files[index].path + '，已保留当前图组');
    }
    for (const { s, index, image } of staged) {
      s.image.close();
      s.image = image;
      s.index = index;
    }
    winner = null;
    edits = [];
    editor.reset();
    orders.restore();
    if (requested.length === 1) library(changes[0][0]);
    await align();
  });
}

async function add(groups) {
  const failures = [];
  for (const group of groups) {
    const paths = new Set(group.files.map((f) => f.path));
    const files = group.files
      .filter((f) => {
        // A custom output folder may contain its own mask subfolder.
        const prefix = group.name + '/mask/';
        return (
          !f.path.endsWith('.png') ||
          !f.path.startsWith(prefix) ||
          !paths.has(group.name + '/' + f.path.slice(prefix.length)) ||
          !paths.has(f.path.replace(/\.png$/i, '.json'))
        );
      })
      .filter((f) => /\.(jpe?g|png|webp|bmp|avif)$/i.test(f.file.name))
      .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
    const preferred = sources[0]?.files[sources[0].index].file.name;
    let index = files.findIndex((f) => f.file.name === preferred);
    if (index < 0) index = 0;
    let image;
    for (let j = 0; j < files.length; j++) {
      try {
        image = await createImageBitmap(await readBlob(files[index]));
        break;
      } catch {
        index = (index + 1) % files.length;
      }
    }
    if (!image) {
      failures.push(group.name);
      continue;
    }
    sources.push({
      serial: serial++,
      name: group.name,
      destination: group.destination,
      demo: group.demo,
      files,
      index,
      image,
      weight: 1,
      offset: { dx: 0, dy: 0 },
    });
    winner = null;
    editor.fit = true;
  }
  if (groups.length > failures.length) orders.remember();
  await align();
  if (failures.length) notify('没有可读取的图片：' + failures.join('、'));
}

$('start').onclick = $('add').onclick = () => {
  if (!desktop) return $('folder').click();
  run('请选择模型图像文件夹…', async () => {
    const group = await chooseSource();
    if (group) {
      await add([group]);
      if (group.skipped) notify('已跳过 ' + group.skipped + ' 个不可访问的文件或子目录');
    }
  });
};
$('webImport').onclick = () => $('folder').click();
$('folder').onchange = (e) => {
  const files = Array.from(e.target.files, (file) => ({
    file,
    path: file.webkitRelativePath || file.name,
  }));
  e.target.value = '';
  if (files.length) run('正在导入…', () => add([{ name: files[0].path.split('/')[0], files }]));
};
$('demo').onclick = () =>
  run('正在生成测试图…', async () => add((await samples()).map((s) => ({ ...s, demo: true }))));
window.ondragover = (e) => e.preventDefault();
window.ondrop = (e) => {
  e.preventDefault();
  if (!Array.from(e.dataTransfer.types).includes('Files')) return;
  const files = Array.from(e.dataTransfer.files);
  if (
    files.length === 2 &&
    files.some((f) => /\.json$/i.test(f.name)) &&
    files.some((f) => /\.png$/i.test(f.name))
  )
    return importMask(files);
  run('正在读取文件夹…', async () => add(await foldersFromDrop(e.dataTransfer.items)));
};

function moveSource(from, to) {
  run('正在调整来源顺序…', async () => {
    reorder(sources, from, to, editor);
    orders.remember();
    if (from === 0 || to === 0) await align();
    else render();
  });
}

$('baseSource').onchange = () => {
  const from = $('baseSource').selectedIndex;
  if (from > 0) moveSource(from, 0);
};

$('importMask').onclick = () => {
  if (!sources.length) return notify('请先添加合成时使用的原始文件夹');
  notify('请同时选择 mask 目录中同一版本的 PNG 和 JSON');
  $('maskFiles').click();
};
$('maskFiles').onchange = (e) => {
  const files = Array.from(e.target.files);
  e.target.value = '';
  importMask(files);
};
function importMask(files) {
  if (!files.length || !allowReset()) return;
  run('正在核对蒙版和原图…', async () => {
    const { p, staged } = await readProject(files, sources, worker);
    const order = staged.map(({ source, ...values }) => {
      if (source.image !== values.image) source.image.close();
      Object.assign(source, values);
      return source;
    });
    sources.splice(0, sources.length, ...order);
    orders.remember();
    winner = null;
    overlap = p.overlap;
    harmony.apply(p.harmony);
    $('align').checked = p.align;
    $('feather').value = p.feather;
    $('feather').oninput();
    edits = p.edits;
    editor.strokes = p.strokes;
    editor.future = [];
    editor.fit = editor.show = true;
    render();
    notify('已恢复 ' + p.strokes.length + ' 笔选区，可继续编辑');
  });
}

function render() {
  releaseComparison();
  const grid = $('grid'),
    list = $('sources'),
    n = sources.length;
  grid.replaceChildren();
  list.replaceChildren();
  const baseChoice = $('baseSource');
  baseChoice.replaceChildren(...sources.map((s, i) => new Option(tag(i) + ' · ' + s.name, i)));
  baseChoice.disabled = n < 2;
  if (!n) baseChoice.add(new Option('等待导入'));
  $('count').textContent = n;
  $('empty').hidden = !!n;
  $('exclusive').classList.toggle('active', !overlap);
  $('overlap').classList.toggle('active', overlap);
  $('hint').textContent = overlap
    ? '重叠区域按各来源的权重比例融合。'
    : '交叉处归最后一笔所选的来源。';
  $('choice').textContent = winner ? '★ ' + tag(sources.indexOf(winner)) + ' 优胜' : '未标记';
  $('choice').classList.toggle('selected', !!winner);
  $('vote').disabled = !winner;
  $('settings').disabled = !n;
  $('retouch').disabled = $('compose').disabled = !n || !compatible();
  $('editCount').hidden = !edits.length;
  $('editCount').textContent = edits.length;
  const cols = n === 1 ? 1 : n <= 4 ? 2 : Math.ceil(Math.sqrt(n));
  grid.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0,1fr))';
  grid.style.gridTemplateRows =
    'repeat(' + Math.max(1, Math.ceil(n / cols)) + ', minmax(180px,1fr))';
  if (n && !compatible()) $('status').textContent = '宽高比差异 ≥ 1%，仅可评选，请选取相同构图';
  else if (n)
    $('status').textContent =
      'A  ·  ' +
      sources[0].image.width +
      ' × ' +
      sources[0].image.height +
      '　' +
      (n < 2
        ? ''
        : !$('align').checked
          ? sources.every(
              (s) =>
                s.image.width === sources[0].image.width &&
                s.image.height === sources[0].image.height,
            )
            ? '原坐标 · 无位移'
            : '按 A 图尺寸缩放'
          : sources.some((s) => s.offset.uncertain)
            ? '部分来源未配准'
            : '已配准');
  else $('status').textContent = '等待导入';
  sources.forEach((s, i) => {
    const card = document.createElement('div'),
      pane = document.createElement('div');
    card.className = 'source';
    pane.className = 'pane' + (winner === s ? ' won' : '');
    const badge = '<span class="tag" style="--color:' + color(i) + '">' + tag(i) + '</span>';
    card.innerHTML =
      '<div class="row">' +
      badge +
      '<span class="name"></span>' +
      (i === 0 ? '<small>基底</small>' : '') +
      '<button title="移除来源" data-icon="close"></button></div><select aria-label="选择图片"></select>';
    card.querySelector('.name').textContent = s.name + ' · ' + s.files.length + ' 张';
    card.querySelector('.row').title = '浏览 ' + s.name + ' 中的图片';
    enableSort(card, i, moveSource);
    const select = card.querySelector('select');
    s.files.forEach(({ path }, j) => select.add(new Option(path.slice(path.indexOf('/') + 1), j)));
    select.selectedIndex = s.index;
    select.onchange = () => {
      const next = select.selectedIndex;
      select.selectedIndex = s.index;
      changeImages([[s, next]]);
    };
    card.querySelector('button').onclick = () => {
      if (!allowReset()) return;
      run('正在更新…', async () => {
        winner = null;
        edits = [];
        editor.reset();
        sources.splice(i, 1);
        orders.remember();
        render();
        s.image.close();
        await align();
      });
    };
    if (overlap) {
      const label = document.createElement('label');
      label.innerHTML = '融合权重<input type="number" min="0" max="1000" step="0.1">';
      const weight = label.querySelector('input');
      weight.value = s.weight;
      weight.onchange = () =>
        (weight.value = s.weight = Math.max(0, Math.min(1000, +weight.value)));
      card.append(label);
    }
    pane.innerHTML =
      '<div class="paneHead">' +
      badge +
      '<span class="name"></span><span class="meta"></span>' +
      '<button data-icon="star" title="标记整图优胜"></button></div><div class="view"><canvas></canvas></div>';
    const filename = pane.querySelector('.name');
    filename.title = filename.textContent = s.name + ' / ' + s.files[s.index].file.name;
    const meta = pane.querySelector('.meta');
    meta.textContent = s.image.width + ' × ' + s.image.height + (s.offset.uncertain ? ' ⚠' : '');
    meta.title = '采样偏移 ' + s.offset.dx.toFixed(2) + ', ' + s.offset.dy.toFixed(2) + ' px';
    const star = pane.querySelector('button');
    star.setAttribute('aria-pressed', winner === s);
    star.onclick = () => {
      winner = winner === s ? null : s;
      render();
    };
    addComparison(pane, i, sources, editor);
    decorate(pane);
    decorate(card);
    list.append(card);
    grid.append(pane);
  });
  library();
  editor.attach([...sources], overlap);
}

$('exclusive').onclick = () => {
  overlap = false;
  render();
};
$('overlap').onclick = () => {
  overlap = true;
  render();
};
$('align').onchange = () => {
  if (
    editor.strokes.length &&
    !confirm('切换配准将改变来源位置，现有选区会保留在 A 图坐标。继续吗？')
  ) {
    $('align').checked = !$('align').checked;
    return;
  }
  run('正在更新…', align);
};
$('feather').oninput = () => ($('soft').value = $('feather').value + ' px');
$('feather').oninput();

$('vote').onclick = () => {
  const candidates = sources.map(({ name, files, index, image }, i) => ({
    id: tag(i),
    folder: name,
    path: files[index].path,
    width: image.width,
    height: image.height,
    bytes: files[index].file.size,
  }));
  const record = {
    version: 1,
    createdAt: new Date().toISOString(),
    candidates,
    winner: candidates[sources.indexOf(winner)],
  };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }),
  );
  a.download = 'winner-' + Date.now() + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};

$('compose').onclick = () => compose(false);
$('retouch').onclick = () => compose(true);
$('editResult').onclick = () => {
  $('result').close();
  compose(true);
};

async function compose(editing) {
  if (!editing && !editor.strokes.length && !edits.length) notify('尚无选区，将输出 A 图');
  const settings = harmony.read();
  const result = await run('正在融合细节…', () =>
    worker('compose', {
      harmony: settings,
      editing,
      edits: editing ? [] : edits,
      colors: sources.map((_, i) => color(i)),
      offsets: sources.map((s) => s.offset),
      strokes: editor.strokes,
      overlap,
      weights: sources.map((s) => (overlap ? s.weight : 1)),
      feather: +$('feather').value,
    }),
  );
  if (!result) return;
  if (editing) {
    try {
      const saved = await openStudio(result, edits);
      if (saved) {
        edits = saved.edits;
        $('editCount').hidden = !edits.length;
        $('editCount').textContent = edits.length;
        if (saved.export) return compose(false);
        notify('已应用 ' + edits.length + ' 笔局部修图，点击一键合成保存');
      }
    } catch (e) {
      notify(e.message);
    } finally {
      result.close();
    }
    return;
  }
  const { blob, mask, legend } = result;
  const record = describeProject(
    sources,
    editor.strokes,
    overlap,
    +$('feather').value,
    $('align').checked,
    legend,
    settings,
    edits,
  );
  const { width, height } = sources[0].image;
  $('resolution').textContent =
    width + ' × ' + height + ' · PNG · ' + $('harmonyMode').selectedOptions[0].text;
  const image = await run('正在保存 PNG…', async () => {
    try {
      $('savedPath').textContent = await saveOutput({ image: blob, mask, record });
    } catch (e) {
      $('savedPath').textContent = '自动保存未完成，可分别下载三个文件 · ' + e.message;
    }
    $('progress').textContent = '正在准备预览…';
    return createImageBitmap(blob);
  });
  $('save').href = URL.createObjectURL(blob);
  if (!image) {
    $('save').click();
    URL.revokeObjectURL($('save').href);
    return;
  }
  $('saveMask').href = URL.createObjectURL(mask);
  $('saveRecord').href = URL.createObjectURL(record);
  preview(image);
  $('result').showModal();
}
$('close').onclick = () => $('result').close();
$('result').onclose = () => {
  releaseComparison();
  for (const id of ['save', 'saveMask', 'saveRecord']) {
    URL.revokeObjectURL($(id).href);
    $(id).removeAttribute('href');
  }
};
render();
