import { blur, luminance, masks } from './core.js';

// Range definitions double as the project format's bounds.
export const controls = {
  tone: {
    sharp: ['锐度', -100, 100, -55, '%'],
    lift: ['暗部灰阶', -60, 100, 12, '%'],
    radius: ['平滑半径', 1, 6, 1, ' px'],
  },
  heal: { sample: ['外侧采样', 1, 12, 4, ' px'], amount: ['填充强度', 1, 100, 100, '%'] },
  straighten: { threshold: ['分割阈值', 2, 160, 22, ''], amount: ['拉直强度', 1, 100, 100, '%'] },
  width: { threshold: ['分割阈值', 2, 160, 22, ''], width: ['线宽比例', 15, 180, 70, '%'] },
};

export function defaults(tool) {
  return Object.fromEntries(Object.entries(controls[tool]).map(([key, v]) => [key, v[3]]));
}

export function validEdit(op) {
  return (
    typeof op?.tool === 'string' &&
    Object.hasOwn(controls, op.tool) &&
    ['brush', 'lasso'].includes(op.shape) &&
    Number.isInteger(op.size) &&
    op.size >= 1 &&
    op.size <= 512 &&
    Array.isArray(op.canvas) &&
    op.canvas.length === 2 &&
    op.canvas.every((n) => Number.isSafeInteger(n) && n >= 1 && n <= 1000000) &&
    Array.isArray(op.points) &&
    op.points.length >= (op.shape === 'lasso' ? 3 : 1) &&
    op.points.every(
      (pt) =>
        Array.isArray(pt) &&
        pt.length === 2 &&
        pt.every((v, k) => Number.isFinite(v) && v >= 0 && v <= op.canvas[k]),
    ) &&
    (op.tool !== 'straighten' || (op.shape === 'brush' && op.points.length === 2)) &&
    Object.entries(controls[op.tool]).every(
      ([k, [, min, max]]) => Number.isInteger(op[k]) && op[k] >= min && op[k] <= max,
    )
  );
}

const clamp = (n, max = 1) => Math.max(0, Math.min(max, n));

// Store coordinates in the original canvas, so reordering twice never rounds
// or rescales the editable record itself.
export function mappedEdit(op, width, height) {
  const sx = width / op.canvas[0],
    sy = height / op.canvas[1];
  return {
    ...op,
    size: op.size * Math.sqrt(sx * sy),
    points: op.points.map(([x, y]) => [x * sx, y * sy]),
  };
}

export function patchBounds(op, width, height) {
  let x0 = width,
    y0 = height,
    x1 = 0,
    y1 = 0;
  for (const [x, y] of op.points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  // Fixed margin includes the largest sampling/blur radius for slider replay.
  const pad = 13 + (op.shape === 'brush' ? op.size / 2 : 0);
  const x = clamp(Math.floor(x0 - pad), width),
    y = clamp(Math.floor(y0 - pad), height);
  const w = clamp(Math.ceil(x1 + pad), width) - x,
    h = clamp(Math.ceil(y1 + pad), height) - y;
  return { x, y, w, h };
}

function tone(data, w, h, mask, op) {
  const y = luminance(data);
  const low = blur(y, w, h, op.radius);
  const edge = blur(mask, w, h, 1);
  // A second, elongated filter along the tangent softens the visible steps
  // of shallow diagonals without spreading a dark line equally in all directions.
  const reach = 3 * op.radius;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const p = 4 * i;
    let smooth = low[i];
    if (op.sharp < 0) {
      const x = i % w,
        row = Math.floor(i / w);
      const gx = low[i + (x < w - 1 ? 1 : 0)] - low[i - (x ? 1 : 0)];
      const gy = low[i + (row < h - 1 ? w : 0)] - low[i - (row ? w : 0)];
      const magnitude = Math.hypot(gx, gy);
      if (magnitude > 2) {
        let sum = 0,
          total = 0;
        for (let k = -reach; k <= reach; k++) {
          const u = clamp(x + (k * gy) / magnitude, w - 1),
            v = clamp(row - (k * gx) / magnitude, h - 1);
          const a = Math.floor(u),
            b = Math.floor(v);
          const j = b * w + a,
            right = a < w - 1 ? 1 : 0,
            down = b < h - 1 ? w : 0;
          const t = u - a,
            f = v - b;
          const weight = reach + 1 - Math.abs(k);
          sum +=
            weight *
            ((1 - f) * (y[j] * (1 - t) + y[j + right] * t) +
              f * (y[j + down] * (1 - t) + y[j + down + right] * t));
          total += weight;
        }
        smooth = 0.65 * smooth + (0.35 * sum) / total;
      }
    }
    const v = clamp(y[i] + ((y[i] - smooth) * op.sharp) / 100, 255);
    // Black-point lift rolls off quadratically towards paper white.
    const target =
      op.lift >= 0
        ? v + op.lift * 1.275 * (1 - v / 255) ** 2
        : v + op.lift * 0.01 * v * (1 - v / 255);
    const d = Math.max(
      -Math.min(data[p], data[p + 1], data[p + 2]),
      Math.min(
        255 - Math.max(data[p], data[p + 1], data[p + 2]),
        Math.round((target - y[i]) * Math.min(1, edge[i] * 2)),
      ),
    );
    for (let c = 0; c < 3; c++) data[p + c] += d;
  }
}

// Sweep each run once. Prefer the shorter crossing (usually across the line),
// exclude selected samples and weight the outside band by alpha and proximity.
function background(data, w, h, mask, radius) {
  const bg = new Float32Array(3 * w * h),
    weight = new Float32Array(w * h);
  function sweep(n, lines, stride, next) {
    for (let line = 0; line < lines; line++) {
      const origin = line * next;
      function sample(x, step) {
        const v = [0, 0, 0];
        let total = 0;
        for (let k = 0; k < radius && x >= 0 && x < n; k++, x += step) {
          const i = origin + x * stride;
          if (mask[i]) break;
          const a = data[4 * i + 3] / (k + 1);
          total += a;
          for (let c = 0; c < 3; c++) v[c] += data[4 * i + c] * a;
        }
        return total ? v.map((t) => t / total) : null;
      }
      let x = 0;
      while (x < n) {
        if (!mask[origin + x * stride]) {
          x++;
          continue;
        }
        const start = x;
        while (x < n && mask[origin + x * stride]) x++;
        const a = sample(start - 1, -1),
          b = sample(x, 1);
        if (!a && !b) continue;
        const span = x - start + 1;
        for (let j = start; j < x; j++) {
          const i = origin + j * stride;
          const t = (j - start + 1) / span;
          // An elongated stroke can continue along its long axis beyond the
          // mask. Fade this direction out to avoid sampling ink as background.
          let gain = (a && b ? 1 : 0.25) / (span * span);
          if (weight[i]) {
            const relative = gain / weight[i];
            gain *= clamp((relative - 0.125) / 0.375);
            const keep = clamp((1 / relative - 0.125) / 0.375);
            weight[i] *= keep;
            for (let c = 0; c < 3; c++) bg[3 * i + c] *= keep;
          }
          weight[i] += gain;
          for (let c = 0; c < 3; c++)
            bg[i * 3 + c] += gain * (a && b ? a[c] * (1 - t) + b[c] * t : (a || b)[c]);
        }
      }
    }
  }
  sweep(w, h, 1, w);
  sweep(h, w, w, 1);
  for (let i = 0; i < mask.length; i++) {
    if (!weight[i]) mask[i] = 0;
    else for (let c = 0; c < 3; c++) bg[3 * i + c] /= weight[i];
  }
  return bg;
}

// Estimate polarity from local luminance residuals. A low threshold includes
// the antialiased fringe; only stronger pixels form the geometric core.
function segment(data, bg, mask, threshold) {
  const strength = new Float32Array(mask.length),
    core = new Uint8Array(mask.length);
  let dark = 0,
    light = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const p = 4 * i,
      q = 3 * i;
    const d =
      0.2126 * (data[p] - bg[q]) +
      0.7152 * (data[p + 1] - bg[q + 1]) +
      0.0722 * (data[p + 2] - bg[q + 2]);
    strength[i] = d;
    if (d >= threshold) light += d;
    if (d <= -threshold) dark -= d;
  }
  const sign = dark >= light ? -1 : 1;
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    strength[i] *= sign;
    if (strength[i] >= threshold) {
      core[i] = 1;
      count++;
    }
  }
  return { strength, core, count };
}

function blend(data, i, bg, t) {
  for (let c = 0; c < 3; c++) data[4 * i + c] += (bg[3 * i + c] - data[4 * i + c]) * t;
}

// Distance to the opposite class with an 8-connected chamfer transform.
// Propagate the index as well, to borrow the line's own color when expanding.
function distance(core, w, h, foreground) {
  const dist = new Float32Array(core.length).fill(Infinity);
  const nearest = foreground ? new Int32Array(core.length).fill(-1) : null;
  function offer(i, j, cost) {
    if (dist[j] + cost < dist[i]) {
      dist[i] = dist[j] + cost;
      if (nearest) nearest[i] = nearest[j];
    }
  }
  for (const step of [1, -1]) {
    for (let i = step > 0 ? 0 : core.length - 1; i >= 0 && i < core.length; i += step) {
      if (core[i] === foreground) {
        dist[i] = 0;
        if (nearest) nearest[i] = i;
        continue;
      }
      const x = i % w,
        prev = i - step * w;
      if (x - step >= 0 && x - step < w) offer(i, i - step, 1);
      if (prev < 0 || prev >= core.length) continue;
      offer(i, prev, 1);
      if (x > 0) offer(i, prev - 1, Math.SQRT2);
      if (x + 1 < w) offer(i, prev + 1, Math.SQRT2);
    }
  }
  return { dist, nearest };
}

// Climb the interior distance field to a local ridge. The medial radius
// travels back to both boundaries, including the corners of a square end.
function radii(core, w, h, dist) {
  const r = new Float32Array(core.length);
  const path = [];
  for (let i = 0; i < core.length; i++) {
    if (!core[i] || r[i]) continue;
    let j = i;
    path.length = 0;
    while (!r[j]) {
      path.push(j);
      const x = j % w,
        y = Math.floor(j / w);
      let peak = j;
      for (let b = Math.max(y - 1, 0); b <= Math.min(y + 1, h - 1); b++)
        for (let a = Math.max(x - 1, 0); a <= Math.min(x + 1, w - 1); a++)
          if (dist[b * w + a] > dist[peak]) peak = b * w + a;
      if (peak === j) {
        // Single-pixel ridges have a half-pixel radius. A two-pixel plateau
        // has its axis between centers and needs no half-pixel correction.
        const pair =
          (x > 0 && dist[j - 1] === dist[j] && x + 1 < w && dist[j + 1] < dist[j]) ||
          (x + 1 < w && dist[j + 1] === dist[j] && x > 0 && dist[j - 1] < dist[j]) ||
          (y > 0 && dist[j - w] === dist[j] && y + 1 < h && dist[j + w] < dist[j]) ||
          (y + 1 < h && dist[j + w] === dist[j] && y > 0 && dist[j - w] < dist[j]);
        r[j] = Math.max(0.5, dist[j] - (pair ? 0 : 0.5));
        break;
      }
      j = peak;
    }
    for (const k of path) r[k] = r[j];
  }
  return r;
}

function resizeLine(data, w, h, mask, bg, op, { core, strength }) {
  const ratio = op.width / 100;
  if (ratio === 1) return;
  const inside = distance(core, w, h, 0);
  const r = radii(core, w, h, inside.dist);
  const { dist, nearest } = ratio < 1 ? inside : distance(core, w, h, 1);
  const original = ratio > 1 ? data.slice() : data;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    if (ratio < 1) {
      if (core[i]) {
        // Fractional coverage leaves a visible center even on very thin lines.
        const loss = clamp(
          1 + (1 - ratio) * r[i] - dist[i] + Math.max(0, dist[i] - r[i]) * (1 - ratio),
        );
        blend(data, i, bg, loss);
      } else if (strength[i] > 0) blend(data, i, bg, 1 - ratio);
    } else if (!core[i] && nearest[i] >= 0) {
      const j = nearest[i],
        t = clamp(1 + (ratio - 1) * r[j] - dist[i]);
      for (let c = 0; c < 3; c++) data[4 * i + c] += t * (original[4 * j + c] - data[4 * i + c]);
    }
  }
}

function straighten(data, w, mask, bg, op, { core, strength }) {
  const [[x0, y0], [x1, y1]] = op.points;
  const length = Math.hypot(x1 - x0, y1 - y0);
  if (length < 2) return false;
  const dx = (x1 - x0) / length,
    dy = (y1 - y0) / length;
  const bins = Math.max(1, Math.floor(length / 4));
  const widths = new Float32Array(bins);
  const ink = [0, 0, 0];
  let sum = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!core[i]) continue;
    const u = ((i % w) + 0.5 - x0) * dx + (Math.floor(i / w) + 0.5 - y0) * dy;
    if (u < 0 || u > length) continue;
    widths[clamp(Math.floor((u * bins) / length), bins - 1)] += bins / length;
    sum += strength[i];
    for (let c = 0; c < 3; c++) ink[c] += strength[i] * (data[4 * i + c] - bg[3 * i + c]);
  }
  widths.sort();
  // A tiny unrelated speck should not generate a long, invented segment.
  if (!sum || widths[Math.floor(bins * 0.7)] === 0) return false;
  const diameter = Math.min(op.size, Math.max(1, widths[Math.floor(bins / 2)]));
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = (i % w) + 0.5 - x0,
      y = Math.floor(i / w) + 0.5 - y0;
    const u = x * dx + y * dy;
    const d = Math.hypot(u - clamp(u, length), x * dy - y * dx);
    const coverage = clamp(diameter / 2 + 0.5 - d);
    const clear = clamp(strength[i] / (op.threshold * 0.5));
    for (let c = 0; c < 3; c++) {
      const p = 4 * i + c;
      const clean = data[p] + (bg[3 * i + c] - data[p]) * clear;
      const target = clean * (1 - coverage) + (bg[3 * i + c] + ink[c] / sum) * coverage;
      data[p] += ((target - data[p]) * op.amount) / 100;
    }
  }
  return true;
}

export function retouchPixels(data, w, h, op) {
  const [mask] = masks(
    1,
    [{ id: 0, kind: op.shape, size: op.size, points: op.points }],
    false,
    w,
    h,
  );
  for (let i = 0; i < mask.length; i++) if (!data[4 * i + 3]) mask[i] = 0;
  if (!mask.includes(1)) return '选区没有覆盖图像';
  if (op.tool === 'tone') tone(data, w, h, mask, op);
  else {
    const bg = background(data, w, h, mask, op.tool === 'heal' ? op.sample : 3);
    if (!mask.includes(1)) return '选区外没有可取样的背景，请减小范围';
    if (op.tool === 'heal') {
      for (let i = 0; i < mask.length; i++) if (mask[i]) blend(data, i, bg, op.amount / 100);
    } else {
      const line = segment(data, bg, mask, op.threshold);
      if (!line.count) return '没有识别到线条，请降低阈值或留出两侧背景';
      if (op.tool === 'width') resizeLine(data, w, h, mask, bg, op, line);
      else if (!straighten(data, w, mask, bg, op, line))
        return '请从线条一端拖至另一端，并覆盖原线';
    }
  }
  return '';
}

export function applyEdit(ctx, record) {
  const { width, height } = ctx.canvas;
  const op = mappedEdit(record, width, height);
  const { x, y, w, h } = patchBounds(op, width, height);
  if (!w || !h) return '选区没有覆盖图像';
  const patch = ctx.getImageData(x, y, w, h);
  const message = retouchPixels(patch.data, w, h, {
    ...op,
    points: op.points.map(([a, b]) => [a - x, b - y]),
  });
  if (!message) ctx.putImageData(patch, x, y);
  return message;
}
