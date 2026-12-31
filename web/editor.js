import { createNavigator } from './navigator.js';
import { drawOutline, isClosed } from './lasso.js';
import { masks, paint } from './core.js';

export const $ = (id) => document.getElementById(id);
const palette = ['#74e4c1', '#ffb46b', '#96afff', '#f28bc2', '#dbda6c', '#61dafa'];
export const color = (i) => palette[i % palette.length];
export const tag = (i) => (i < 26 ? String.fromCharCode(65 + i) : 'S' + (i + 1));

export class Editor {
  strokes = [];
  future = [];
  sources = [];
  tool = 'brush';
  show = true;
  space = false;
  fit = true;
  size = 64;
  overlay = document.createElement('canvas');

  constructor(notify) {
    this.notify = notify;
    for (const t of ['brush', 'lasso', 'eraser', 'move'])
      $(t).onclick = () => {
        if (this.drag) return;
        this.tool = t;
        if (t === 'lasso') notify('沿目标描边，回到起点圆圈内松开填充。Esc 取消。');
        this.refresh();
      };
    $('undo').onclick = () => this.history(this.strokes, this.future);
    $('redo').onclick = () => this.history(this.future, this.strokes);
    $('clear').onclick = () => {
      if (confirm('清空所有来源的选区和撤销记录？')) this.reset();
    };
    $('fit').onclick = () => {
      this.fit = true;
      this.refresh();
    };
    $('minus').onclick = () => this.zoom(this.scale / 1.25);
    $('plus').onclick = () => this.zoom(this.scale * 1.25);
    $('zoom').onclick = () => this.zoom(1);
    $('show').onclick = () => {
      this.show = !this.show;
      this.refresh();
    };
    $('size').oninput = () => this.diameter(+$('size').value);
    $('diameter').onchange = () => this.diameter(+$('diameter').value);
    window.addEventListener('keydown', (e) => {
      if (document.querySelector('dialog[open]') || ['INPUT', 'SELECT'].includes(e.target.tagName))
        return;
      const key = e.key.toLowerCase();
      if (key === 'escape' && this.drag?.stroke.kind === 'lasso') {
        this.drag = null;
        this.refresh();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        $(e.shiftKey ? 'redo' : 'undo').click();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (key === ' ') {
          e.preventDefault();
          this.space = true;
          this.draw();
        }
        if (key === '[' || key === ']')
          this.diameter(this.size + (key === '[' ? -1 : 1) * Math.ceil(this.size / 8));
        const action = { b: 'brush', l: 'lasso', e: 'eraser', h: 'move', f: 'fit', m: 'show' }[key];
        if (action) $(action).click();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === ' ') {
        this.space = false;
        this.draw();
      }
    });
    window.addEventListener('blur', () => {
      this.space = false;
      this.drag = null;
      this.draw();
    });
    this.observer = new ResizeObserver(() => this.refresh());
  }

  diameter(n) {
    this.size = Math.max(1, Math.min(2048, Math.round(n)));
    $('diameter').value = $('size').value = this.size;
    this.draw();
  }

  history(from, to) {
    if (from.length && !this.drag) {
      to.push(from.pop());
      this.refresh();
    }
  }

  reset() {
    this.strokes = [];
    this.future = [];
    this.fit = true;
    this.refresh();
  }

  compare(view, source) {
    this.display[view] = source;
    this.draw();
  }

  // Grid cells can differ by a fractional CSS pixel. Invert the exact
  // presentation transform into the shared drawing surface before hit testing.
  pointer(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) * this.w) / rect.width,
      y: ((e.clientY - rect.top) * this.h) / rect.height,
    };
  }

  attach(sources, overlap) {
    this.display = sources.map((_, i) => i);
    this.sources = sources;
    this.overlap = overlap;
    this.drag = this.cursor = null;
    this.observer.disconnect();
    const views = [...document.querySelectorAll('#grid canvas')];
    this.maps = views.map((canvas) => createNavigator(canvas.parentElement));
    if (views.length) this.observer.observe(views[0]);
    views.forEach((canvas, id) => {
      canvas.onwheel = (e) => {
        e.preventDefault();
        if (!this.drag) {
          const { x, y } = this.pointer(e);
          this.zoom(this.scale * Math.exp(-Math.sign(e.deltaY) * 0.15), x, y);
        }
      };
      canvas.oncontextmenu = (e) => e.preventDefault();
      canvas.onpointerdown = (e) => {
        if (this.drag) return;
        canvas.setPointerCapture(e.pointerId);
        const pan = this.display[id] !== id || this.space || this.tool === 'move' || e.button === 1;
        const stroke = {
          id,
          erase: e.button === 2 || this.tool === 'eraser',
          size: this.size,
          points: [],
        };
        this.drag = { pan, stroke, pointerId: e.pointerId, ...this.pointer(e) };
        if (!pan && this.tool === 'lasso' && !stroke.erase) {
          $('toast').hidden = true;
          stroke.kind = 'lasso';
          stroke.size = 1;
          this.point(this.drag);
          this.draw();
          return;
        }
        if (!pan) {
          this.strokes.push(stroke);
          this.future = [];
          this.show = true;
          this.point(this.drag);
        }
        this.refresh();
      };
      canvas.onpointermove = (e) => {
        if (this.drag && this.drag.pointerId !== e.pointerId) return;
        this.cursor = this.pointer(e);
        const d = this.drag;
        if (d?.pan) {
          this.cx -= (this.cursor.x - d.x) / this.scale;
          this.cy -= (this.cursor.y - d.y) / this.scale;
          d.x = this.cursor.x;
          d.y = this.cursor.y;
          this.fit = false;
        } else if (d) this.point(this.cursor);
        this.draw(!!d && d.stroke.kind !== 'lasso');
      };
      canvas.onpointerleave = () => {
        this.cursor = null;
        this.draw();
      };
      canvas.onpointerup = (e) => {
        const d = this.drag;
        if (d?.pointerId !== e.pointerId) return;
        if (d.stroke.kind !== 'lasso') {
          this.drag = null;
          this.refresh();
          return;
        }
        this.point(this.pointer(e));
        if (isClosed(d.stroke.points, this.scale)) {
          this.strokes.push(d.stroke);
          this.future = [];
          this.show = true;
        } else this.notify('轮廓未闭合，已取消。请回到起点圆圈内再松开。');
        this.drag = null;
        this.refresh();
      };
      canvas.onpointercancel = canvas.onlostpointercapture = (e) => {
        if (this.drag?.pointerId !== e.pointerId) return;
        this.drag = null;
        this.refresh();
      };
    });
    this.refresh();
  }

  point(position) {
    const x = (position.x - this.w / 2) / this.scale + this.cx;
    const y = (position.y - this.h / 2) / this.scale + this.cy;
    const points = this.drag.stroke.points;
    if (this.drag.stroke.kind === 'lasso') {
      const prev = points.at(-1);
      if (!prev || x !== prev[0] || y !== prev[1]) points.push([x, y]);
      return;
    }
    // Snap single-pixel strokes to the image pixel grid.
    points.push(this.size === 1 ? [Math.floor(x) + 0.5, Math.floor(y) + 0.5] : [x, y]);
  }

  zoom(scale, x = this.w / 2, y = this.h / 2) {
    if (!this.sources.length) return;
    const next = Math.min(48, Math.max(0.001, scale));
    this.cx += (x - this.w / 2) * (1 / this.scale - 1 / next);
    this.cy += (y - this.h / 2) * (1 / this.scale - 1 / next);
    this.scale = next;
    this.fit = false;
    this.refresh();
    for (const map of this.maps) map.showZoom(next);
  }

  refresh() {
    $('undo').disabled = $('clear').disabled = !this.strokes.length;
    $('redo').disabled = !this.future.length;
    for (const t of ['brush', 'lasso', 'eraser', 'move'])
      $(t).setAttribute('aria-pressed', String(this.tool === t));
    for (const t of ['brush', 'lasso', 'eraser', 'move', 'show'])
      $(t).classList.toggle('active', t === 'show' ? this.show : t === this.tool);
    const canvas = document.querySelector('#grid canvas');
    if (!canvas) {
      this.cache = null;
      $('zoom').textContent = '100%';
      return;
    }
    this.w = canvas.clientWidth;
    this.h = canvas.clientHeight;
    const { width, height } = this.sources[0].image;
    if (this.fit) {
      this.scale = Math.min(this.w / width, this.h / height);
      this.cx = width / 2;
      this.cy = height / 2;
    }
    $('zoom').textContent = +(this.scale * 100).toFixed(1) + '%';
    this.draw(true);
  }

  draw(dirty = false) {
    this.dirty ||= dirty;
    if (dirty && !this.drag?.stroke.points.length) this.cache = null;
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      if (this.sources.length && this.w && this.h) this.render();
      this.dirty = false;
    });
  }

  render() {
    const { w, h, scale: s, overlay } = this;
    const x = w / 2 - this.cx * s,
      y = h / 2 - this.cy * s;
    const W = this.sources[0].image.width * s,
      H = this.sources[0].image.height * s;
    const visible = this.show && this.strokes.length;
    if (visible && this.dirty) {
      overlay.width = w;
      overlay.height = h;
      const ctx = overlay.getContext('2d');
      // During a drag replay only new segments, even after hundreds of strokes.
      const stroke =
        this.drag?.pan || this.drag?.stroke.kind === 'lasso' ? null : this.drag?.stroke;
      const key = [w, h, s, x, y, this.overlap, this.sources.length].join('/');
      if (stroke && this.cache?.stroke === stroke && this.cache.key === key) {
        const tail = stroke.points.slice(this.cache.end - 1);
        paint(this.cache.layers, [{ ...stroke, points: tail }], this.overlap, w, h, s, x, y);
        this.cache.end = stroke.points.length;
      } else {
        this.cache = {
          key,
          stroke,
          end: stroke?.points.length,
          layers: masks(this.sources.length, this.strokes, this.overlap, w, h, s, x, y),
        };
      }
      const layers = this.cache.layers;
      const rgba = ctx.createImageData(w, h);
      layers.forEach((layer, id) => {
        const rgb = parseInt(color(id).slice(1), 16);
        for (let i = 0; i < layer.length; i++)
          if (layer[i]) {
            const p = i * 4,
              d = rgba.data,
              n = d[p + 3] ? 2 : 1;
            d[p] = (d[p] + (rgb >> 16)) / n;
            d[p + 1] = (d[p + 1] + ((rgb >> 8) & 255)) / n;
            d[p + 2] = (d[p + 2] + (rgb & 255)) / n;
            d[p + 3] = n === 1 ? 100 : 155;
          }
      });
      ctx.putImageData(rgba, 0, 0);
    }
    document.querySelectorAll('#grid canvas').forEach((canvas, i) => {
      const { image, offset } = this.sources[this.display[i]];
      this.maps[i].draw(!!this.drag, image, x, y, W, H, w, h, offset.dx * s, offset.dy * s);
      const pan = this.display[i] !== i || this.space || this.tool === 'move' || this.drag?.pan;
      canvas.style.cursor = pan ? 'grab' : 'crosshair';
      const ratio = window.devicePixelRatio || 1;
      const pw = Math.round(w * ratio),
        ph = Math.round(h * ratio);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(pw / w, 0, 0, ph / h, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, W, H);
      ctx.clip();
      ctx.imageSmoothingEnabled = s < 2;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, x - offset.dx * s, y - offset.dy * s, W, H);
      if (visible) ctx.drawImage(overlay, 0, 0);
      const draft = this.drag?.stroke;
      if (draft?.kind === 'lasso') drawOutline(ctx, draft.points, s, x, y, color(draft.id));
      ctx.restore();
      if (this.cursor && !pan && (this.tool !== 'lasso' || draft?.erase)) {
        ctx.beginPath();
        ctx.arc(this.cursor.x, this.cursor.y, (this.size * s) / 2, 0, 2 * Math.PI);
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#0009';
        ctx.stroke();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'white';
        ctx.stroke();
      }
    });
  }
}
