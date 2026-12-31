import { fillPolygon } from './lasso.js';

// Offset is a sampling offset: A(x,y) corresponds to source(x+dx,y+dy).
function correlation(a, b, w, h, dx, dy) {
  const step = Math.max(1, Math.floor(Math.max(w, h) / 320));
  let n = 0,
    x = 0,
    y = 0,
    xx = 0,
    yy = 0,
    xy = 0;
  for (let j = Math.max(0, -dy); j < h - Math.max(0, dy); j += step) {
    for (let i = Math.max(0, -dx); i < w - Math.max(0, dx); i += step) {
      const p = j * w + i,
        u = a[p],
        v = b[p + dy * w + dx];
      n++;
      x += u;
      y += v;
      xx += u * u;
      yy += v * v;
      xy += u * v;
    }
  }
  const va = xx - (x * x) / n,
    vb = yy - (y * y) / n;
  return n && Math.min(va, vb) > n ? (xy - (x * y) / n) / Math.sqrt(va * vb) : -1;
}

function halve(a, w, h) {
  const out = new Float32Array((w >> 1) * (h >> 1));
  let k = 0;
  for (let y = 0; y + 1 < h; y += 2) {
    for (let x = 0; x + 1 < w; x += 2) {
      const p = y * w + x;
      out[k++] = (a[p] + a[p + 1] + a[p + w] + a[p + w + 1]) / 4;
    }
  }
  return out;
}

export function register(a, b, w, h, last = true) {
  let dx = 0,
    dy = 0,
    range = Math.min(8, Math.floor(Math.min(w, h) / 6));
  if (Math.max(w, h) > 160 && Math.min(w, h) >= 48) {
    const prior = register(halve(a, w, h), halve(b, w, h), w >> 1, h >> 1, false);
    dx = 2 * prior.dx;
    dy = 2 * prior.dy;
    range = 2;
  }
  return findPeak((x, y) => correlation(a, b, w, h, x, y), dx, dy, range, last);
}

function findPeak(score, dx, dy, range, last) {
  let best = score(dx, dy),
    bx = dx,
    by = dy;
  for (let j = dy - range; j <= dy + range; j++) {
    for (let i = dx - range; i <= dx + range; i++) {
      const s = score(i, j);
      if (s > best + 1e-7) {
        best = s;
        bx = i;
        by = j;
      }
    }
  }
  if (!last) return { dx: bx, dy: by };
  if (best < 0.65) return { dx: 0, dy: 0, uncertain: true };
  if (score(dx, dy) >= best - 0.00001 && (bx !== dx || by !== dy)) return { dx, dy };
  const peak = (l, r) => {
    const d = 2 * best - l - r;
    return d > 1e-6 ? Math.max(-0.5, Math.min(0.5, (r - l) / (2 * d))) : 0;
  };
  if (best > 0.999999) return { dx: bx, dy: by };
  return {
    dx: bx + peak(score(bx - 1, by), score(bx + 1, by)),
    dy: by + peak(score(bx, by - 1), score(bx, by + 1)),
  };
}

// Refine a thumbnail estimate on a grid of native-resolution patches.
// The reference patches have a search margin in their matching source patches.
export function refine(pairs, size, range) {
  const side = size + range * 2;
  function score(dx, dy) {
    let n = 0,
      x = 0,
      y = 0,
      xx = 0,
      yy = 0,
      xy = 0;
    for (const [ref, src] of pairs) {
      for (let j = 0; j < size; j++) {
        const row = (j + range + dy) * side + range + dx;
        for (let i = 0; i < size; i++) {
          const u = ref[j * size + i],
            v = src[row + i];
          n++;
          x += u;
          y += v;
          xx += u * u;
          yy += v * v;
          xy += u * v;
        }
      }
    }
    const va = xx - (x * x) / n,
      vb = yy - (y * y) / n;
    return n && Math.min(va, vb) > n ? (xy - (x * y) / n) / Math.sqrt(va * vb) : -1;
  }
  return findPeak(score, 0, 0, range, true);
}

// Project vector strokes to either the visible viewport or a full-resolution tile.
// A binary capsule test keeps ownership unambiguous even on antialiased edges.
export function masks(count, strokes, overlap, w, h, scale = 1, tx = 0, ty = 0) {
  const layers = Array.from({ length: count }, () => new Uint8Array(w * h));
  paint(layers, strokes, overlap, w, h, scale, tx, ty);
  return layers;
}

export function paint(layers, strokes, overlap, w, h, scale, tx, ty) {
  for (const { id, erase, size, points, kind } of strokes) {
    if (kind === 'lasso') {
      fillPolygon(layers, id, points, overlap, w, h, scale, tx, ty);
      continue;
    }
    const r = Math.max(0.5, (size * scale) / 2);
    let x = points[0][0] * scale + tx,
      y = points[0][1] * scale + ty;
    for (let index = points.length > 1 ? 1 : 0; index < points.length; index++) {
      const point = points[index];
      const ex = point[0] * scale + tx,
        ey = point[1] * scale + ty;
      const vx = ex - x,
        vy = ey - y,
        len = vx * vx + vy * vy;
      const left = Math.max(0, Math.floor(Math.min(x, ex) - r));
      const right = Math.min(w, Math.ceil(Math.max(x, ex) + r));
      const top = Math.max(0, Math.floor(Math.min(y, ey) - r));
      const bottom = Math.min(h, Math.ceil(Math.max(y, ey) + r));
      if (left < right)
        for (let j = top; j < bottom; j++) {
          for (let i = left; i < right; i++) {
            const a = i + 0.5 - x,
              b = j + 0.5 - y;
            const t = len ? Math.max(0, Math.min(1, (a * vx + b * vy) / len)) : 0;
            if ((a - t * vx) ** 2 + (b - t * vy) ** 2 > r * r) continue;
            const k = j * w + i;
            if (!overlap && !erase && !layers[id][k]) {
              for (const layer of layers) layer[k] = 0;
            }
            layers[id][k] = erase ? 0 : 1;
          }
        }
      x = ex;
      y = ey;
    }
  }
}

export function normalizer(layers, weights) {
  const sum = new Float32Array(layers[0].length);
  layers.forEach((layer, id) => {
    for (let i = 0; i < sum.length; i++) sum[i] += layer[i] * weights[id];
  });
  // Avoid the iterable conversion and callback per pixel of TypedArray.from.
  return (id, result = new Float32Array(sum.length)) => {
    const layer = layers[id];
    const weight = weights[id],
      fallback = id === 0 ? 1 : 0;
    for (let i = 0; i < sum.length; i++)
      result[i] = sum[i] ? (layer[i] * weight) / sum[i] : fallback;
    return result;
  };
}

export function normalize(layers, weights) {
  const fill = normalizer(layers, weights);
  return layers.map((_, id) => fill(id));
}

// Two separable box passes give a triangular kernel with finite support.
export function blur(input, w, h, r) {
  if (!r) return input;
  const tmp = new Float32Array(input.length),
    out = new Float32Array(input.length);
  // Keep one running double-precision sum per column, visiting both buffers
  // in row-major order. Per-pixel arithmetic and Float32 rounding stay unchanged.
  const sums = new Float64Array(w);
  const divisor = 2 * r + 1;
  for (let k = 0; k < 2; k++) {
    const src = k ? out : input;
    for (let p = 0; p < w * h; p += w) {
      let sum = src[p] * (r + 1);
      for (let j = 1; j <= r; j++) sum += src[p + Math.min(w - 1, j)];
      for (let x = 0; x < w; x++) {
        tmp[p + x] = sum / divisor;
        sum += src[p + Math.min(w - 1, x + r + 1)] - src[p + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) sums[x] = tmp[x] * (r + 1);
    for (let j = 1; j <= r; j++) {
      const row = Math.min(h - 1, j) * w;
      for (let x = 0; x < w; x++) sums[x] += tmp[row + x];
    }
    for (let y = 0; y < h; y++) {
      const row = y * w,
        enter = Math.min(h - 1, y + r + 1) * w,
        leave = Math.max(0, y - r) * w;
      for (let x = 0; x < w; x++) {
        out[row + x] = sums[x] / divisor;
        sums[x] += tmp[enter + x] - tmp[leave + x];
      }
    }
  }
  return out;
}

export function luminance(rgba) {
  const out = new Float32Array(rgba.length / 4);
  for (let i = 0, p = 0; i < out.length; i++, p += 4)
    out[i] = 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2];
  return out;
}

export function halo(feather) {
  return 2 * Math.max(9, feather);
}

// Slots 5 and 6 are free after the residuals are computed.
export function featherMasks(alpha, w, h, feather, filters) {
  if (!feather) return [alpha, alpha];
  const narrow = Math.ceil(feather / 3);
  return filters
    ? filters.pair(alpha, narrow, feather, 5)
    : [blur(alpha, w, h, narrow), blur(alpha, w, h, feather)];
}

// Only transfer luminance residuals. Neutral clipping preserves A's chroma.
export function fuse(base, read, layers, weights, w, h, feather, filters) {
  const fill = normalizer(layers, weights),
    alpha = new Float32Array(w * h),
    ref = luminance(base);
  const delta = new Float32Array(w * h);
  for (let id = 1; id < layers.length; id++) {
    if (!weights[id] || !layers[id].includes(1)) continue;
    fill(id, alpha);
    const src = read(id),
      diff = luminance(src);
    // Normalized convolution excludes missing samples after translation.
    // Otherwise a uniform tint creates a false contrast edge at the border.
    let valid = null;
    for (let i = 0; i < diff.length; i++)
      if (src[i * 4 + 3] !== 255) {
        valid = new Float32Array(diff.length);
        for (let p = 0; p < diff.length; p++) valid[p] = src[p * 4 + 3] / 255;
        break;
      }
    for (let i = 0; i < diff.length; i++) diff[i] = ((diff[i] - ref[i]) * src[4 * i + 3]) / 255;
    const [mid, low] = filters
      ? filters.pair(diff, 2, 9, 0)
      : [blur(diff, w, h, 2), blur(diff, w, h, 9)];
    if (valid) {
      const [near, far] = filters
        ? filters.pair(valid, 2, 9, 2)
        : [blur(valid, w, h, 2), blur(valid, w, h, 9)];
      for (let i = 0; i < diff.length; i++) {
        mid[i] = near[i] ? (valid[i] * mid[i]) / near[i] : 0;
        low[i] = far[i] ? (valid[i] * low[i]) / far[i] : 0;
      }
    }
    const [fineMask, midMask] = featherMasks(alpha, w, h, feather, filters);
    for (let i = 0; i < diff.length; i++)
      delta[i] += (diff[i] - mid[i]) * fineMask[i] + (mid[i] - low[i]) * midMask[i];
  }
  for (let i = 0, p = 0; i < delta.length; i++, p += 4) {
    const d = Math.max(
      -Math.min(base[p], base[p + 1], base[p + 2]),
      Math.min(255 - Math.max(base[p], base[p + 1], base[p + 2]), Math.round(delta[i])),
    );
    base[p] += d;
    base[p + 1] += d;
    base[p + 2] += d;
  }
  return base;
}
