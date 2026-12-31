import { enableSort } from './order.js';
import { $, tag, color } from './editor.js';
import { setupPanels } from './panels.js';
import { readBlob } from './storage.js';

// Decode just the visible thumbnails, two at a time. A full-resolution canvas
// is never attached to the library (the editor owns all visible canvases).
let loading = 0;
const pending = new Set();
function pump() {
  while (loading < 2 && pending.size) {
    const row = pending.values().next().value;
    pending.delete(row);
    row.loading = true;
    loading++;
    thumbnail(row).finally(() => {
      row.loading = false;
      loading--;
      pump();
    });
  }
}
async function thumbnail(row) {
  let bitmap;
  try {
    // Avoid fetching an already decoded full-size image from a share twice.
    const selected = row.source.files[row.source.index] === row.entry;
    const blob = selected ? row.source.image : await readBlob(row.entry);
    if (!row.isConnected) return;
    bitmap = await createImageBitmap(blob, { resizeWidth: 128, resizeQuality: 'medium' });
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = bitmap.height;
    c.getContext('2d').drawImage(bitmap, 0, 0);
    row.querySelector('img').src = c.toDataURL('image/jpeg', 0.8);
  } catch {
    row.querySelector('img').alt = '无法预览';
  } finally {
    bitmap?.close();
  }
}
const observer = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!target.isConnected) continue;
      if (isIntersecting && !target.loading && !target.querySelector('img').hasAttribute('src'))
        pending.add(target);
      else pending.delete(target);
    }
    pump();
  },
  { root: $('photos'), rootMargin: '60px' },
);

export function setupLibrary(sources, change, editor, move, remove) {
  const photos = $('photos');
  const panels = setupPanels();
  function showSelection(list, row) {
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }
  const resize = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      const selected = target.querySelector('.active');
      if (selected && target.clientHeight) showSelection(target, selected);
    }
  });
  const columns = new Map();
  let active;

  function createColumn(source) {
    const column = document.createElement('div');
    column.className = 'photoColumn';
    column.innerHTML = `
      <div class="columnTitle">
        <div class="row"><span class="tag"></span><b class="name"></b><button class="removeSource" title="移除来源" aria-label="移除来源">×</button></div>
        <div class="columnInfo"><span class="position"></span><button class="setBase"></button></div>
        <select aria-label="选择图片"></select>
        <label class="columnWeight">权重<input type="number" min="0" max="1000" step="0.1" aria-label="融合权重"></label>
      </div><div class="photoList"></div>`;
    const name = column.querySelector('.name');
    name.textContent = source.name;
    name.title = source.treePath || source.name;
    column.querySelector('.row').title = name.title + ' · 拖动列头排序，首列为基底';
    column.querySelector('.removeSource').onclick = () => remove(source);
    column.querySelector('.setBase').onclick = () => move(sources.indexOf(source), 0);
    const weight = column.querySelector('input');
    weight.onchange = () =>
      (weight.value = source.weight = Math.max(0, Math.min(1000, +weight.value)));
    const select = column.querySelector('select');
    select.onchange = () => {
      const next = select.selectedIndex;
      select.selectedIndex = source.index;
      change([[source, next]]);
    };
    const list = column.querySelector('.photoList');
    const rows = document.createDocumentFragment();
    source.files.forEach((entry, j) => {
      const row = document.createElement('button');
      row.source = source;
      row.entry = entry;
      row.innerHTML = '<img alt=""><span></span>';
      row.title = entry.path;
      row.querySelector('span').textContent = entry.path.slice(entry.path.indexOf('/') + 1);
      select.add(new Option(row.querySelector('span').textContent, j));
      row.onclick = () => change([[source, j]]);
      rows.append(row);
      observer.observe(row);
    });
    list.append(rows);
    photos.append(column);
    resize.observe(list);
    return column;
  }

  function update(source = active, reveal = false) {
    active = sources.includes(source) ? source : sources[0];
    panels(sources.length, reveal);
    for (const [s, column] of columns) {
      if (sources.includes(s)) continue;
      for (const row of column.querySelectorAll('button')) {
        pending.delete(row);
        observer.unobserve(row);
      }
      resize.unobserve(column.querySelector('.photoList'));
      columns.delete(s);
      column.remove();
    }
    sources.forEach((s, i) => {
      if (!columns.has(s)) columns.set(s, createColumn(s));
      const column = columns.get(s);
      if (photos.children[i] !== column) photos.insertBefore(column, photos.children[i]);
      enableSort(column, i, move);
      const base = column.querySelector('.setBase');
      base.textContent = i === 0 ? '基底' : '设为基底';
      base.disabled = i === 0;
      column.querySelector('select').selectedIndex = s.index;
      column.querySelector('.columnWeight').hidden = !editor.overlap;
      column.querySelector('input').value = s.weight;
      column.style.setProperty('--color', color(i));
      column.querySelector('.tag').textContent = tag(i);
      column.querySelector('.position').textContent = s.index + 1 + '/' + s.files.length;
      const list = column.querySelector('.photoList');
      const row = list.children[s.index];
      if (!row.classList.contains('active') || (s === active && reveal)) {
        list.querySelector('.active')?.classList.remove('active');
        row.classList.add('active');
        // Move only this vertical list. scrollIntoView on all selected rows
        // would also force the horizontal viewport to the final column.
        showSelection(list, row);
      }
      if (s === active && reveal) column.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    });
    $('prev').disabled = $('next').disabled = !sources.some((s) => s.files.length > 1);
  }

  function step(by) {
    if (editor.drag) return;
    change(sources.map((s) => [s, (s.index + by + s.files.length) % s.files.length]));
  }
  $('prev').onclick = () => step(-1);
  $('next').onclick = () => step(1);
  window.addEventListener('keydown', (e) => {
    if (
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      document.querySelector('dialog[open]') ||
      e.target.closest('input,select,textarea,[contenteditable]')
    )
      return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      step(e.key === 'ArrowLeft' ? -1 : 1);
    }
  });
  return (source, force = false) => update(source, force || (!!source && !$('library').hidden));
}
