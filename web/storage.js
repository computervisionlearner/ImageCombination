import { $ } from './editor.js';

export const desktop = new URLSearchParams(location.search).get('desktop') === '1';

async function local(action, params, body) {
  const response = await fetch('/local/' + action + '?' + new URLSearchParams(params), {
    method: 'POST',
    headers: { 'X-ImageCombination': '1' },
    body,
  });
  if (!response.ok) throw new Error(await response.text());
  return response;
}

async function pick(mode) {
  return (await local('pick', { mode })).json();
}

export async function chooseSource() {
  const dir = await pick('source');
  return sourceGroup(dir);
}

export async function browseTree(mode, id = '', path = '') {
  const result = await (await local('tree', { mode, id }, path)).json();
  return mode === 'source' ? sourceGroup(result) : result;
}

function sourceGroup(dir) {
  if (!dir) return null;
  return {
    name: dir.name,
    skipped: dir.skipped,
    destination: { id: dir.id, output: dir.output },
    files: (dir.files || []).map(({ path, size }, index) => ({
      path: dir.name + '/' + path,
      file: { name: path.split('/').pop(), size },
      async load() {
        return (await local('image', { id: dir.id, index })).blob();
      },
    })),
  };
}

export function readBlob(entry) {
  return entry.load ? entry.load() : entry.file;
}

async function chooseDestination(parent) {
  if (desktop) return pick(parent ? 'parent' : 'output');
  if (!window.showDirectoryPicker)
    throw new Error('请使用桌面启动器或支持目录授权的 Chrome / Edge');
  const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
  return { handle, parent, output: handle.name + (parent ? '/combine' : '') };
}

async function browserSave(dest, name, parts) {
  const dir = dest.parent
    ? await dest.handle.getDirectoryHandle('combine', { create: true })
    : dest.handle;
  const masks = await dest.handle.getDirectoryHandle('mask', { create: true });
  versions: for (let i = 0; i < 10000; i++) {
    const stem = name.slice(0, -4) + (i ? '_' + i : '');
    const targets = [
      [dir, stem + '.png', parts.image],
      [masks, stem + '.png', parts.mask],
      [masks, stem + '.json', parts.record],
    ];
    for (const [folder, file] of targets) {
      try {
        await folder.getFileHandle(file);
        continue versions;
      } catch (e) {
        if (e.name !== 'NotFoundError') throw e;
      }
    }
    for (const [folder, file, blob] of targets) {
      const handle = await folder.getFileHandle(file, { create: true });
      const stream = await handle.createWritable();
      await stream.write(blob);
      await stream.close();
    }
    return {
      image: dest.output + '/' + stem + '.png',
      mask: dest.handle.name + '/mask/' + stem + '.png',
    };
  }
  throw new Error('同名文件过多，请另选文件名');
}

export function setupOutput(sources) {
  let custom = null,
    filename = '',
    draft;
  const defaultName = () =>
    sources[0].files[sources[0].index].file.name.replace(/\.[^.]+$/, '') + '.png';
  const locationLabel = () =>
    ($('outputPath').textContent =
      draft?.output ||
      sources[0].destination?.output ||
      'A 图文件夹的同级 combine（首次保存时选择父目录）');
  $('settings').onclick = () => {
    draft = custom;
    locationLabel();
    $('filename').value = filename;
    $('filename').placeholder = defaultName();
    $('saveError').textContent = '';
    $('options').showModal();
  };
  $('browse').onclick = async () => {
    try {
      const dest = await chooseDestination(false);
      if (dest) {
        draft = dest;
        locationLabel();
        $('saveError').textContent = '';
      }
    } catch (e) {
      if (e.name !== 'AbortError') $('saveError').textContent = e.message;
    }
  };
  $('defaults').onclick = () => {
    draft = null;
    $('filename').value = '';
    locationLabel();
  };
  $('dismiss').onclick = () => $('options').close();
  $('apply').onclick = () => {
    const value = $('filename').value.trim();
    if (/[\\/:*?"<>|]/.test(value) || /^\.png$/i.test(value)) {
      $('saveError').textContent = '文件名不能包含路径或特殊字符';
      return;
    }
    filename = value ? value.replace(/\.png$/i, '') + '.png' : '';
    custom = draft;
    $('options').close();
  };

  return async function save(parts) {
    const a = sources[0],
      name = filename || defaultName();
    $('save').download = name;
    $('saveMask').download = name.slice(0, -4) + '.mask.png';
    $('saveRecord').download = name.slice(0, -4) + '.mask.json';
    if (!custom && !a.destination) {
      if (a.demo) return '示例图组 · 可下载 PNG 或先设置保存目录';
      if (!desktop && !window.showDirectoryPicker) return '当前浏览器不支持自动写入，请下载 PNG';
      $('parentHint').textContent =
        '请选择「' +
        a.name +
        '」所在的上一级目录。将在其中创建 combine 和 mask，并用于本组后续合成。';
      $('parentDialog').showModal();
      const dest = await new Promise((resolve) => {
        $('parentDialog').onclose = () => resolve(null);
        $('skipParent').onclick = () => $('parentDialog').close();
        $('pickParent').onclick = async () => {
          try {
            resolve(await chooseDestination(true));
          } catch (e) {
            if (e.name !== 'AbortError') $('parentHint').textContent = e.message;
            return;
          }
          $('parentDialog').close();
        };
      });
      if (!dest) return '未自动保存，可下载 PNG';
      a.destination = dest;
    }
    const dest = custom || a.destination;
    let paths;
    if (desktop) {
      const form = new FormData();
      for (const [key, blob] of Object.entries(parts)) form.append(key, blob);
      paths = await (await local('project', { id: dest.id, name }, form)).json();
    } else paths = await browserSave(dest, name, parts);
    return '已保存到 ' + paths.image + '　蒙版 ' + paths.mask + ' 和同名 JSON';
  };
}
