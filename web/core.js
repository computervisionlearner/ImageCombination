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
  for (const { id, erase, size, points } of strokes) {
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

export function normalize(layers, weights) {
  const sum = new Float32Array(layers[0].length);
  layers.forEach((layer, id) => {
    for (let i = 0; i < sum.length; i++) sum[i] += layer[i] * weights[id];
  });
  return layers.map((layer, id) =>
    Float32Array.from(layer, (v, i) => (sum[i] ? (v * weights[id]) / sum[i] : Number(id === 0))),
  );
}

// Two separable box passes give a triangular kernel with finite support.
export function blur(input, w, h, r) {
  if (!r) return input;
  const tmp = new Float32Array(input.length),
    out = new Float32Array(input.length);
  function pass(src, dst, n, lines, stride, next) {
    for (let j = 0; j < lines; j++) {
      const p = j * next;
      let sum = src[p] * (r + 1);
      for (let k = 1; k <= r; k++) sum += src[p + Math.min(n - 1, k) * stride];
      for (let i = 0; i < n; i++) {
        dst[p + i * stride] = sum / (2 * r + 1);
        sum += src[p + Math.min(n - 1, i + r + 1) * stride] - src[p + Math.max(0, i - r) * stride];
      }
    }
  }
  for (let k = 0; k < 2; k++) {
    pass(k ? out : input, tmp, w, h, 1, w);
    pass(tmp, out, h, w, w, 1, h);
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

// Chamfer distance to unpainted pixels, capped at the outer feather radius.
// Measure the union, so seams between two painted sources keep their blend.
function insideDistance(layers, weights, w, h, radius) {
  const d = new Float32Array(w * h);
  layers.forEach((layer, id) => {
    if (!weights[id]) return;
    for (let i = 0; i < d.length; i++) if (layer[i]) d[i] = radius;
  });
  if (!d.includes(0)) return d;
  // Scan first from top left, then from bottom right.
  for (const step of [1, -1]) {
    let p = step === 1 ? 0 : d.length - 1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p += step) {
        if (!d[p]) continue;
        const above = p - step * w;
        if (x) d[p] = Math.min(d[p], 1 + d[p - step]);
        if (y) {
          d[p] = Math.min(d[p], 1 + d[above]);
          if (x) d[p] = Math.min(d[p], Math.SQRT2 + d[above - step]);
          if (x + 1 < w) d[p] = Math.min(d[p], Math.SQRT2 + d[above + step]);
        }
      }
    }
  }
  return d;
}
function fade(distance, radius) {
  if (distance >= radius) return 1;
  const t = distance / radius;
  return t * t * (3 - 2 * t);
}

// Only transfer luminance residuals. Neutral clipping preserves A's chroma.
export function fuse(base, read, layers, weights, w, h, feather) {
  const alphas = normalize(layers, weights),
    ref = luminance(base);
  const delta = new Float32Array(w * h);
  const inside = feather ? insideDistance(layers, weights, w, h, feather) : null;
  const fineRadius = Math.ceil(feather / 3);
  for (let id = 1; id < layers.length; id++) {
    if (!layers[id].includes(1)) continue;
    const src = read(id),
      diff = luminance(src);
    // Normalized convolution excludes missing samples after translation.
    // Otherwise a uniform tint creates a false contrast edge at the border.
    let valid = null;
    for (let i = 0; i < diff.length; i++)
      if (src[i * 4 + 3] !== 255) {
        valid = Float32Array.from(diff, (_, p) => src[p * 4 + 3] / 255);
        break;
      }
    for (let i = 0; i < diff.length; i++) diff[i] = ((diff[i] - ref[i]) * src[4 * i + 3]) / 255;
    const mid = blur(diff, w, h, 2),
      low = blur(diff, w, h, 9);
    if (valid) {
      const near = blur(valid, w, h, 2),
        far = blur(valid, w, h, 9);
      for (let i = 0; i < diff.length; i++) {
        mid[i] = near[i] ? (valid[i] * mid[i]) / near[i] : 0;
        low[i] = far[i] ? (valid[i] * low[i]) / far[i] : 0;
      }
    }
    const fineMask = blur(alphas[id], w, h, fineRadius);
    const midMask = blur(alphas[id], w, h, feather);
    for (let i = 0; i < diff.length; i++) {
      if (inside && !inside[i]) continue;
      const fine = (diff[i] - mid[i]) * fineMask[i];
      const medium = (mid[i] - low[i]) * midMask[i];
      delta[i] +=
        inside && inside[i] < feather
          ? fine * fade(inside[i], fineRadius) + medium * fade(inside[i], feather)
          : fine + medium;
    }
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
