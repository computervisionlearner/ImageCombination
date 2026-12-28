import { $, tag, color } from './editor.js';

// Only the currently held control can own a temporary comparison. Pointer
// capture also delivers a release after the user drags off the button.
let held;
export function releaseComparison() {
  if (!held) return;
  const { button, change } = held;
  held = null;
  button.setAttribute('aria-pressed', 'false');
  change(false);
}

window.addEventListener('blur', releaseComparison);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) releaseComparison();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && held) {
    e.preventDefault();
    releaseComparison();
  }
});

function holdButton(candidate, id, label, change) {
  const b = document.createElement('button');
  b.textContent = label;
  b.style.setProperty('--color', color(id));
  b.title =
    '按住查看 ' +
    tag(id) +
    ' · ' +
    candidate.name +
    ' / ' +
    candidate.files[candidate.index].file.name +
    '，松开返回';
  b.setAttribute('aria-pressed', 'false');
  function start(input) {
    releaseComparison();
    held = { button: b, input, change };
    b.setAttribute('aria-pressed', 'true');
    change(true);
  }
  function stop(input) {
    if (held?.button === b && held.input === input) releaseComparison();
  }
  b.onpointerdown = (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    b.setPointerCapture(e.pointerId);
    start(e.pointerId);
  };
  b.onpointerup =
    b.onpointercancel =
    b.onlostpointercapture =
      (e) => {
        stop(e.pointerId);
        // Return Space to the editor's pan shortcut after a mouse comparison.
        if (document.activeElement === b) b.blur();
      };
  b.oncontextmenu = (e) => e.preventDefault();
  b.onkeydown = (e) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) start(e.key);
  };
  b.onkeyup = (e) => stop(e.key);
  b.onblur = () => {
    if (held?.button === b) releaseComparison();
  };
  return b;
}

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
    group.append(
      holdButton(candidate, id, tag(id), (enabled) => {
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
        meta.textContent = enabled ? '松开返回' : info;
        meta.title = enabled ? '临时对比' : tip;
        editor.compare(index, enabled ? id : index);
      }),
    );
  });
  head.insertBefore(group, star);
}

// Use one viewport, one pixel grid and the same sampling filter for both
// sides of a comparison. Use the same bitmap decoder on both sides too.
export function setupPreview(sources) {
  const viewport = document.querySelector('.preview'),
    extent = $('previewExtent'),
    canvas = $('reference');
  const ctx = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
  let current = null,
    bitmap;
  function draw() {
    if (!$('result').open || !bitmap) return;
    const { width: W, height: H } = sources[0].image;
    const w = viewport.clientWidth,
      h = viewport.clientHeight;
    if (!w || !h) return;
    const ratio = window.devicePixelRatio || 1;
    const pw = Math.round(w * ratio),
      ph = Math.round(h * ratio);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    const full = extent.classList.contains('full');
    const s = full ? 1 : Math.min(w / W, h / H);
    const left = full ? -viewport.scrollLeft : (w - W * s) / 2;
    const top = full ? -viewport.scrollTop : (h - H * s) / 2;
    const { dx, dy } = current?.offset || { dx: 0, dy: 0 };
    ctx.setTransform(pw / w, 0, 0, ph / h, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, W * s, H * s);
    ctx.clip();
    ctx.imageSmoothingEnabled = !full;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(current?.image || bitmap, left - dx * s, top - dy * s, W * s, H * s);
    ctx.restore();
  }

  $('actual').onclick = () => {
    $('actual').textContent = extent.classList.toggle('full') ? '适应窗口' : '查看原图';
    draw();
  };
  viewport.addEventListener('scroll', draw);
  new ResizeObserver(draw).observe(viewport);
  $('result').addEventListener('close', () => {
    current = null;
    bitmap?.close();
    bitmap = null;
    canvas.width = 0;
  });
  return (image) => {
    bitmap = image;
    extent.style.width = bitmap.width + 'px';
    extent.style.height = bitmap.height + 'px';
    extent.classList.remove('full');
    $('actual').textContent = '查看原图';
    const list = $('previewSources');
    list.replaceChildren();
    viewport.scrollTo(0, 0);
    $('viewing').textContent = '融合结果';
    sources.forEach((source, id) => {
      list.append(
        holdButton(source, id, tag(id) + ' · ' + source.name, (enabled) => {
          current = enabled ? source : null;
          $('viewing').textContent = enabled ? '来源 ' + tag(id) : '融合结果';
          draw();
        }),
      );
    });
  };
}
