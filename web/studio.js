import { createNavigator } from './navigator.js';
import { $ } from './editor.js';
import { controls, defaults, mappedEdit } from './retouch.js';
import { drawOutline, isClosed } from './lasso.js';

const tips = {
  tone: '涂过发黑或锯齿明显的线条。向左调低锐度，向右提亮暗部灰阶。',
  heal: '把杂线完全涂住，留一点背景在笔迹内。将从选区外侧取色填补。',
  straighten: '从原线起点拖到终点。加大笔径，让绿色带覆盖弯曲处并留出背景。',
  width: '选中线条并留出两侧背景。自动分割亮线或暗线，低于 100% 变细，高于 100% 变粗。',
};
const clamp = (n, max) => Math.max(0, Math.min(max, n));

export function openStudio(source, existing) {
  const dialog = $('studio'),
    stage = $('lineStage');
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', '原尺寸局部修图画布');
  stage.replaceChildren(canvas);
  const map = createNavigator(stage);
  const ctx = canvas.getContext('2d');
  const { width: W, height: H } = source;
  const edits = structuredClone(existing),
    future = [];
  const worker = new Worker('./retouch-preview.js', { type: 'module' });
  const tools = [...$('lineTools').querySelectorAll('button')];
  const name = (key) => tools.find((b) => b.dataset.tool === key).textContent;
  let tool = 'tone',
    shape = 'brush',
    size = 28,
    values = defaults(tool),
    selected = -1;
  let zoom = 1,
    cx = W / 2,
    cy = H / 2,
    fit = true,
    drag,
    hover,
    space = false,
    compare = false,
    showSelection = false;
  let preview,
    warnings = [],
    pending = false,
    next = null,
    error = '',
    frame = 0,
    done;
  const outcome = new Promise((resolve) => {
    done = resolve;
  });
  const events = new AbortController();
  const listen = (node, type, fn) => node.addEventListener(type, fn, { signal: events.signal });

  function feedback() {
    const invalid = warnings[selected] ? selected : warnings.findIndex(Boolean);
    const problem =
      error ||
      (invalid >= 0
        ? '第 ' + (invalid + 1) + ' 笔 · ' + warnings[invalid] + '。可调整参数或删除该笔。'
        : '');
    $('lineFeedback').textContent = pending
      ? '正在更新预览…'
      : problem ||
        (selected < 0
          ? '在图上画一笔，松开即可预览。'
          : '调整滑块可修改这笔效果。继续绘制会新增一笔。');
    $('lineFeedback').classList.toggle('warning', !!problem);
    $('keep').disabled = $('exportEdits').disabled = pending || !!problem;
    $('lineUndo').disabled = !edits.length;
    $('lineRedo').disabled = !future.length;
  }

  // At most one job in flight. Coalesce a flurry of slider changes into
  // the newest parameters without losing a pending full history replay.
  function render(update = false, image) {
    if (pending) {
      next = (next ?? true) && update;
      return;
    }
    pending = true;
    error = '';
    feedback();
    worker.postMessage({ edits, update, image });
  }
  worker.onmessage = ({ data }) => {
    pending = false;
    if (next !== null) {
      const update = next;
      next = null;
      data.preview?.close();
      render(update);
      return;
    }
    error = data.error || '';
    warnings = data.warnings || [];
    if (data.preview) {
      preview?.close();
      preview = data.preview;
    }
    feedback();
    draw();
  };
  worker.onerror = () => {
    pending = false;
    error = '预览失败，请取消后重新打开修图';
    feedback();
  };

  function tune() {
    if (selected >= 0) {
      Object.assign(edits[selected], values);
      future.length = 0;
      render(selected === edits.length - 1);
    }
  }
  function options() {
    $('paramTitle').textContent = selected < 0 ? '下一笔参数' : '第 ' + (selected + 1) + ' 笔';
    $('lineTip').textContent = tips[tool];
    $('lineSelection').hidden = tool === 'straighten';
    $('lineSizeRow').hidden = shape === 'lasso';
    $('lineBrush').classList.toggle('active', shape === 'brush');
    $('lineLasso').classList.toggle('active', shape === 'lasso');
    $('lineSize').value = $('linePixels').value = size;
    for (const b of tools) b.classList.toggle('active', tool === b.dataset.tool);
    $('lineOptions').replaceChildren();
    for (const [key, [title, min, max, , unit]] of Object.entries(controls[tool])) {
      const label = document.createElement('label');
      const slider = document.createElement('input'),
        out = document.createElement('output');
      slider.type = 'range';
      slider.setAttribute('aria-label', title);
      slider.id = 'tune-' + key;
      slider.min = min;
      slider.max = max;
      slider.value = values[key];
      out.value = values[key] + unit;
      slider.oninput = () => {
        values[key] = +slider.value;
        out.value = values[key] + unit;
        tune();
      };
      label.append(title, slider, out);
      $('lineOptions').append(label);
    }
    $('historyCount').textContent = '修图记录 · ' + edits.length;
    $('editList').replaceChildren();
    for (let i = edits.length - 1; i >= 0; i--) {
      const row = document.createElement('div');
      row.className = 'row';
      const b = document.createElement('button');
      b.classList.toggle('active', selected === i);
      b.textContent = i + 1 + ' · ' + name(edits[i].tool);
      b.onmouseenter = () => {
        showSelection = edits[i];
        draw();
      };
      b.onmouseleave = () => {
        showSelection = false;
        draw();
      };
      b.onclick = () => select(i);
      const del = document.createElement('button');
      del.textContent = '×';
      del.title = '删除第 ' + (i + 1) + ' 笔';
      del.onclick = () => {
        edits.splice(i, 1);
        future.length = 0;
        select(edits.length - 1);
        render();
      };
      row.append(b, del);
      $('editList').append(row);
    }
    feedback();
    draw();
  }
  function select(index) {
    selected = index;
    showSelection = false;
    const edit = edits[index];
    if (edit) {
      tool = edit.tool;
      shape = edit.shape;
      size = edit.size;
      values = defaults(tool);
      for (const k of Object.keys(values)) values[k] = edit[k];
    }
    options();
  }
  for (const b of tools)
    b.onclick = () => {
      if (tool !== b.dataset.tool) {
        tool = b.dataset.tool;
        values = defaults(tool);
        if (tool === 'straighten') shape = 'brush';
        select(-1);
      }
    };
  $('lineBrush').onclick = () => {
    shape = 'brush';
    select(-1);
  };
  $('lineLasso').onclick = () => {
    shape = 'lasso';
    select(-1);
  };
  $('newLine').onclick = () => select(-1);
  function diameter(n) {
    size = Math.max(1, clamp(Math.round(n), 512));
    $('linePixels').value = $('lineSize').value = size;
    if (selected >= 0 && shape === 'brush' && !drag) {
      edits[selected].size = size;
      future.length = 0;
      render();
    }
    draw();
  }
  $('lineSize').oninput = (e) => diameter(+e.target.value);
  $('linePixels').onchange = (e) => diameter(+e.target.value);
  $('lineReset').onclick = () => {
    values = defaults(tool);
    options();
    tune();
  };
  function history(from, to) {
    if (!from.length || drag) return;
    to.push(from.pop());
    select(edits.length - 1);
    render();
  }
  $('lineUndo').onclick = () => history(edits, future);
  $('lineRedo').onclick = () => history(future, edits);

  function draw() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const w = stage.clientWidth,
        h = stage.clientHeight;
      if (!w || !h) return;
      if (fit) {
        zoom = Math.min(w / W, h / H);
        cx = W / 2;
        cy = H / 2;
      }
      const ratio = window.devicePixelRatio || 1;
      const pw = Math.round(w * ratio),
        ph = Math.round(h * ratio);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      ctx.setTransform(pw / w, 0, 0, ph / h, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const x = w / 2 - cx * zoom,
        y = h / 2 - cy * zoom;
      ctx.imageSmoothingEnabled = zoom < 2;
      ctx.imageSmoothingQuality = 'high';
      const displayed = compare || !preview ? source : preview;
      ctx.drawImage(displayed, x, y, W * zoom, H * zoom);
      map.draw(!!drag, displayed, x, y, W * zoom, H * zoom, w, h);
      $('lineZoom').textContent = +(zoom * 100).toFixed(1) + '%';
      canvas.style.cursor = space || drag?.pan ? 'grab' : 'crosshair';
      if (compare) return;
      const stroke = drag?.stroke || (showSelection && mappedEdit(showSelection, W, H));
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, W * zoom, H * zoom);
      ctx.clip();
      if (stroke) {
        const pts = stroke.points;
        if (stroke.shape === 'lasso') drawOutline(ctx, pts, zoom, x, y, '#72e3c2');
        else {
          ctx.beginPath();
          ctx.lineCap = ctx.lineJoin = 'round';
          for (const [u, v] of pts) ctx.lineTo(x + u * zoom, y + v * zoom);
          if (pts.length === 1) ctx.lineTo(x + pts[0][0] * zoom, y + pts[0][1] * zoom);
          ctx.strokeStyle = '#5decc87a';
          ctx.lineWidth = stroke.size * zoom;
          ctx.stroke();
          if (stroke.tool === 'straighten') {
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = 'white';
            ctx.stroke();
            ctx.fillStyle = '#72e3c2';
            for (const [u, v] of pts) {
              ctx.beginPath();
              ctx.arc(x + u * zoom, y + v * zoom, 4, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }
      if (hover && !space && !drag?.pan && shape === 'brush') {
        ctx.beginPath();
        ctx.arc(...hover, (size * zoom) / 2, 0, Math.PI * 2);
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#0009';
        ctx.stroke();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'white';
        ctx.stroke();
      }
      ctx.restore();
    });
  }
  function scale(n, px = stage.clientWidth / 2, py = stage.clientHeight / 2) {
    if (drag) return;
    const v = Math.max(0.001, Math.min(64, n));
    cx += (px - stage.clientWidth / 2) * (1 / zoom - 1 / v);
    cy += (py - stage.clientHeight / 2) * (1 / zoom - 1 / v);
    zoom = v;
    map.showZoom(v);
    fit = false;
    draw();
  }
  const pointer = (e) => {
    const rect = canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  };
  const point = ([x, y]) => [
    cx + (x - stage.clientWidth / 2) / zoom,
    cy + (y - stage.clientHeight / 2) / zoom,
  ];
  $('lineZoom').onclick = () => scale(1);
  $('linePlus').onclick = () => scale(zoom * 1.25);
  $('lineMinus').onclick = () => scale(zoom / 1.25);
  $('lineFit').onclick = () => {
    fit = true;
    draw();
  };
  canvas.onwheel = (e) => {
    e.preventDefault();
    scale(zoom * Math.exp(-Math.sign(e.deltaY) * 0.17), ...pointer(e));
  };
  canvas.onpointerdown = (e) => {
    if (drag || compare || e.button > 1) return;
    const pos = pointer(e);
    const [x, y] = point(pos);
    const pan = space || e.button === 1;
    if (!pan && (x < 0 || y < 0 || x >= W || y >= H)) return;
    canvas.setPointerCapture(e.pointerId);
    const start =
      size === 1 && shape === 'brush' ? [Math.floor(x) + 0.5, Math.floor(y) + 0.5] : [x, y];
    drag = {
      pan,
      pos,
      id: e.pointerId,
      stroke: pan ? null : { tool, shape, size, canvas: [W, H], points: [start], ...values },
    };
    draw();
  };
  function move(e) {
    if (drag && drag.id !== e.pointerId) return;
    hover = pointer(e);
    if (drag?.pan) {
      fit = false;
      cx -= (hover[0] - drag.pos[0]) / zoom;
      cy -= (hover[1] - drag.pos[1]) / zoom;
      drag.pos = hover;
    } else if (drag) {
      let [x, y] = point(hover);
      if (size === 1 && shape === 'brush') {
        x = Math.floor(x) + 0.5;
        y = Math.floor(y) + 0.5;
      }
      const pts = drag.stroke.points;
      const pt = [clamp(x, W), clamp(y, H)];
      if (tool === 'straighten') pts[1] = pt;
      else if (pt.some((n, i) => n !== pts.at(-1)[i])) pts.push(pt);
    }
    draw();
  }
  canvas.onpointermove = move;
  canvas.onpointerleave = () => {
    hover = null;
    draw();
  };
  canvas.onpointerup = (e) => {
    if (drag?.id !== e.pointerId) return;
    move(e);
    const op = drag.stroke;
    drag = null;
    if (!op) return;
    if (
      (op.shape === 'lasso' && !isClosed(op.points, zoom)) ||
      (op.tool === 'straighten' &&
        Math.hypot(op.points[0][0] - op.points[1][0], op.points[0][1] - op.points[1][1]) < 2)
    ) {
      $('lineFeedback').textContent =
        op.shape === 'lasso' ? '请回到起点圆圈内松开。' : '请拖动至少两个像素，指定两个端点。';
      return;
    }
    edits.push(op);
    future.length = 0;
    select(edits.length - 1);
    render();
  };
  canvas.onpointercancel = canvas.onlostpointercapture = () => {
    drag = null;
    draw();
  };
  const before = $('before');
  function viewOriginal(on) {
    compare = on;
    before.classList.toggle('active', on);
    draw();
  }
  before.onpointerdown = (e) => {
    before.setPointerCapture(e.pointerId);
    viewOriginal(true);
  };
  before.onpointerup =
    before.onlostpointercapture =
    before.onpointercancel =
      () => viewOriginal(false);
  listen(window, 'blur', () => {
    space = false;
    drag = null;
    viewOriginal(false);
  });
  listen(dialog, 'keydown', (e) => {
    if (e.key === 'Escape' && drag) {
      e.preventDefault();
      drag = null;
      draw();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      $(e.shiftKey ? 'lineRedo' : 'lineUndo').click();
      return;
    }
    if (e.target.type === 'number') return;
    if (e.key === ' ') {
      e.preventDefault();
      space = true;
      draw();
    }
    if (e.key === '[' || e.key === ']')
      diameter(size + (e.key === '[' ? -1 : 1) * Math.ceil(size / 8));
  });
  listen(dialog, 'keyup', (e) => {
    if (e.key === ' ') {
      space = false;
      draw();
    }
  });
  const observer = new ResizeObserver(draw);
  observer.observe(stage);
  $('canvasInfo').textContent = W + ' × ' + H + ' · 合成图';
  $('keep').onclick = () => dialog.close('keep');
  $('exportEdits').onclick = () => dialog.close('save');
  $('discard').onclick = () => dialog.close('discard');
  dialog.oncancel = (e) => {
    e.preventDefault();
    dialog.close('discard');
  };
  dialog.onclose = () => {
    const result = dialog.returnValue;
    events.abort();
    worker.terminate();
    observer.disconnect();
    cancelAnimationFrame(frame);
    preview?.close();
    stage.replaceChildren();
    $('editList').replaceChildren();
    $('lineOptions').replaceChildren();
    for (const el of dialog.querySelectorAll('button,input')) {
      for (const event of [
        'onclick',
        'oninput',
        'onchange',
        'onpointerdown',
        'onpointerup',
        'onlostpointercapture',
        'onpointercancel',
      ])
        el[event] = null;
    }
    dialog.onclose = dialog.oncancel = null;
    done(result === 'discard' ? null : { edits, export: result === 'save' });
  };
  before.classList.remove('active');
  dialog.showModal();
  select(edits.length - 1);
  render(false, source);
  return outcome;
}
