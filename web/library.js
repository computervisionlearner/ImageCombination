import { $, tag, color } from './editor.js';
import { readBlob } from './storage.js';

// Decode just the visible thumbnails, two at a time. A full-resolution canvas
// is never attached to the library (the editor owns all visible canvases).
let loading = 0;
const pending = new Set();
function pump() {
  while (loading < 2 && pending.size) {
    const row = pending.values().next().value;
    pending.delete(row);
    loading++;
    thumbnail(row).finally(() => {
      loading--;
      pump();
    });
  }
}
async function thumbnail(row) {
  let bitmap;
  try {
    const blob = await readBlob(row.entry);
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
      if (isIntersecting && !target.querySelector('img').hasAttribute('src')) pending.add(target);
      else pending.delete(target);
    }
    pump();
  },
  { root: $('photos'), rootMargin: '60px' },
);

export function setupLibrary(sources, change, editor) {
  let active,
    collapsed = false;
  const photos = $('photos');
  $('libraryToggle').onclick = () => {
    collapsed = !collapsed;
    update(active);
  };
  function update(source) {
    if (!sources.includes(source)) source = sources[0];
    const open = !!source && !collapsed;
    $('library').hidden = !open;
    $('libraryToggle').classList.toggle('active', open);
    $('libraryToggle').disabled = !source;
    document.querySelector('main').classList.toggle('libraryOpen', open);
    document.querySelectorAll('.source').forEach((card, i) => {
      card.classList.toggle('current', sources[i] === source);
      card.querySelector('.row').onclick = (e) => {
        if (e.target.closest('button')) return;
        collapsed = false;
        update(sources[i]);
      };
    });
    const canStep = sources.some((s) => s.files.length > 1);
    $('prev').disabled = $('next').disabled = !canStep;
    if (active !== source) {
      pending.clear();
      observer.disconnect();
      photos.replaceChildren();
      active = source;
      if (!source) return;
      const rows = document.createDocumentFragment();
      active.files.forEach((entry, j) => {
        const row = document.createElement('button');
        row.entry = entry;
        row.innerHTML = '<img alt=""><span></span>';
        row.title = entry.path;
        row.querySelector('span').textContent = entry.path.slice(entry.path.indexOf('/') + 1);
        row.onclick = () => change([[active, j]]);
        rows.append(row);
        observer.observe(row);
      });
      photos.append(rows);
    }
    if (!active) return;
    const id = sources.indexOf(active);
    $('folderTag').textContent = tag(id);
    $('folderTag').style.setProperty('--color', color(id));
    $('folderName').textContent = active.name;
    $('position').textContent = active.index + 1 + ' / ' + active.files.length;
    const current = photos.children[active.index];
    if (!current.classList.contains('active')) {
      photos.querySelector('.active')?.classList.remove('active');
      current.classList.add('active');
    }
    if (open) current.scrollIntoView({ block: 'nearest' });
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
    if (e.key === 'Escape')
      document.querySelectorAll('.compare [aria-pressed="true"]').forEach((b) => b.click());
  });
  return (source) => update(source || active);
}

// A comparison changes only the source rendered into this viewport.
export function addComparison(pane, index, sources, editor) {
  if (sources.length < 2) return;
  const head = pane.querySelector('.paneHead'),
    star = head.querySelector('button');
  const title = head.querySelector('.name'),
    meta = head.querySelector('.meta');
  const original = title.textContent,
    info = meta.textContent,
    tip = meta.title;
  const group = document.createElement('div');
  group.className = 'compare';
  group.append('VS');
  sources.forEach((candidate, id) => {
    if (index === id) return;
    const b = document.createElement('button');
    b.textContent = tag(id);
    b.style.setProperty('--color', color(id));
    b.title = '对比 ' + tag(index) + ' 与 ' + tag(id) + ' · ' + candidate.name + '，再次点击返回';
    b.setAttribute('aria-pressed', 'false');
    b.onclick = () => {
      const enabled = b.getAttribute('aria-pressed') !== 'true';
      group
        .querySelectorAll('button')
        .forEach((btn) => btn.setAttribute('aria-pressed', String(enabled && btn === b)));
      pane.classList.toggle('comparing', enabled);
      star.disabled = enabled;
      title.title = title.textContent = enabled
        ? '查看 ' +
          tag(id) +
          ' · ' +
          candidate.name +
          ' / ' +
          candidate.files[candidate.index].file.name
        : original;
      meta.textContent = enabled ? 'Esc 返回' : info;
      meta.title = enabled ? '只读对比，可缩放和平移' : tip;
      editor.compare(index, enabled ? id : index);
    };
    group.append(b);
  });
  head.insertBefore(group, star);
}
