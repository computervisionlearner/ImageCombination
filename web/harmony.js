import { blur, fuse, halo, luminance, normalizer, featherMasks } from './core.js';

export const presets = {
  smart: { sharpness: 60, contrast: 50, noise: true, ringing: true, seams: true },
  detail: { sharpness: 25, contrast: 20, noise: false, ringing: true, seams: true },
  natural: { sharpness: 90, contrast: 80, noise: true, ringing: true, seams: true },
  classic: { sharpness: 0, contrast: 0, noise: false, ringing: false, seams: false },
};

export function preset(mode) {
  return { mode, ...presets[mode] };
}

export function validHarmony(p) {
  return (
    typeof p?.mode === 'string' &&
    Object.hasOwn(presets, p.mode) &&
    ['sharpness', 'contrast'].every((k) => Number.isInteger(p[k]) && p[k] >= 0 && p[k] <= 100) &&
    ['noise', 'ringing', 'seams'].every((k) => typeof p[k] === 'boolean') &&
    (p.mode !== 'classic' || Object.keys(presets.classic).every((k) => p[k] === presets.classic[k]))
  );
}

// L9 reaches 18 pixels, followed by a local statistic with support 6.
export function fusionPadding(feather, options) {
  return options.mode === 'classic' ? halo(feather) : Math.max(24, halo(feather));
}

const unit = (x) => Math.max(0, Math.min(1, x));

// Measure the strength of each source independently of the mask. A very sharp
// outlier must not set its own threshold. Keep only two maps per contributor.
function measure(rgba, y, w, h) {
  const fine = new Float32Array(y.length);
  const mid = new Float32Array(y.length);
  const near = blur(y, w, h, 2),
    far = blur(y, w, h, 9);
  for (let i = 0; i < y.length; i++) {
    if (rgba[i * 4 + 3] !== 255) continue;
    fine[i] = Math.abs(y[i] - near[i]);
    mid[i] = Math.abs(near[i] - far[i]);
  }
  return { fine: blur(fine, w, h, 3), mid: blur(mid, w, h, 3) };
}

function references(base, ref, read, active, weights, w, h, filters) {
  const first = filters ? filters.measure(base, ref, true) : measure(base, ref, w, h);
  const maps = [first];
  const fine = first.fine.slice(),
    mid = first.mid.slice();
  const maxFine = fine.slice(),
    maxMid = mid.slice();
  const count = new Uint32Array(ref.length).fill(1);
  for (let id = 1; id < active.length; id++) {
    if (!weights[id]) continue;
    const rgba = read(id);
    const m = filters
      ? filters.measure(rgba, luminance(rgba), active[id])
      : measure(rgba, luminance(rgba), w, h);
    if (active[id]) maps[id] = m;
    for (let i = 0; i < ref.length; i++) {
      if (rgba[i * 4 + 3] !== 255) continue;
      fine[i] += m.fine[i];
      mid[i] += m.mid[i];
      maxFine[i] = Math.max(maxFine[i], m.fine[i]);
      maxMid[i] = Math.max(maxMid[i], m.mid[i]);
      count[i]++;
    }
  }
  for (let i = 0; i < ref.length; i++) {
    fine[i] = count[i] > 1 ? (fine[i] - maxFine[i]) / (count[i] - 1) : first.fine[i];
    mid[i] = count[i] > 1 ? (mid[i] - maxMid[i]) / (count[i] - 1) : first.mid[i];
  }
  return { maps, fine, mid };
}

// High-frequency patterns like strokes and hatching recur along at least one
// axis. Flat random grain has little lag-two correlation in either direction.
function grain(y, w, h) {
  const low = blur(y, w, h, 2);
  const xx = new Float32Array(y.length),
    yy = new Float32Array(y.length);
  const energy = new Float32Array(y.length);
  for (let i = 0; i < y.length; i++) {
    const d = y[i] - low[i];
    energy[i] = d * d;
    if (i % w >= 2) xx[i] = d * (y[i - 2] - low[i - 2]);
    if (i >= 2 * w) yy[i] = d * (y[i - 2 * w] - low[i - 2 * w]);
  }
  const x = blur(xx, w, h, 3),
    v = blur(yy, w, h, 3),
    power = blur(energy, w, h, 3);
  for (let i = 0; i < y.length; i++) {
    const correlation = Math.max(Math.abs(x[i]), Math.abs(v[i])) / (power[i] + 0.01);
    power[i] = unit((0.48 - correlation) / 0.3);
  }
  return power;
}

// Blur the masked difference, normalizing missing pixels after translation.
// The unfiltered and filtered deltas all carry the same source alpha.
function bands(src, y, ref, w, h) {
  const diff = new Float32Array(y.length);
  let valid = null;
  for (let i = 0; i < y.length; i++) {
    const alpha = src[4 * i + 3] / 255;
    if (alpha !== 1) {
      valid ??= new Float32Array(y.length).fill(1);
      valid[i] = alpha;
    }
    diff[i] = (y[i] - ref[i]) * alpha;
  }
  function lowpass(r) {
    const band = blur(diff, w, h, r);
    if (valid) {
      const support = blur(valid, w, h, r);
      for (let i = 0; i < band.length; i++)
        band[i] = support[i] ? (band[i] * valid[i]) / support[i] : 0;
    }
    return band;
  }
  return [diff, lowpass(1), lowpass(2), lowpass(5), lowpass(9)];
}

// Only limit excess beyond both a relative tolerance and an absolute floor.
function excess(value, reference, floor) {
  return unit(1 - (1.55 * reference + floor) / Math.max(0.001, value));
}

// Paired opposite lobes on both sides of an existing A edge distinguish
// sharpening halos from an isolated new stroke, even after a uniform tint.
function haloPair(ref, d, low, i, w) {
  const center = d[i] - low[i];
  if (Math.abs(center) < 6) return 0;
  let paired = 0;
  for (let k = 0; k < 4; k++) {
    if ((k === 0 && i % w === 0) || (k === 1 && i % w === w - 1)) continue;
    const j = i + (k === 0 ? -1 : k === 1 ? 1 : k === 2 ? -w : w);
    if (j < 0 || j >= ref.length) continue;
    const other = d[j] - low[j],
      step = ref[i] - ref[j];
    if (center * other < 0 && center * step > 0)
      paired = Math.max(
        paired,
        unit((Math.abs(step) - 22) / 36) *
          unit((Math.min(Math.abs(center), Math.abs(other)) - 6) / 20),
      );
  }
  return paired;
}

export function combine(base, read, layers, weights, w, h, feather, options, kernels) {
  const filters = kernels?.tile(w, h);
  if (
    options.mode === 'classic' ||
    !(options.sharpness || options.contrast || options.noise || options.ringing || options.seams)
  )
    return fuse(base, read, layers, weights, w, h, feather, filters);
  const active = layers.map((layer, id) => id > 0 && weights[id] > 0 && layer.includes(1));
  if (!active.some(Boolean)) return base;
  const ref = luminance(base),
    fill = normalizer(layers, weights),
    alpha = new Float32Array(w * h);
  filters?.setReference(ref);
  const delta = new Float32Array(ref.length);
  const { maps, fine, mid } = references(base, ref, read, active, weights, w, h, filters);
  const sharp = options.sharpness / 100,
    contrast = options.contrast / 100;
  for (let id = 1; id < layers.length; id++) {
    if (!active[id]) continue;
    const src = read(id),
      y = luminance(src);
    const planes = filters?.bands(src, y, options.noise);
    const noise = options.noise ? (planes?.[7] ?? grain(y, w, h)) : null;
    const [d, l1, l2, l5, l9] = planes ?? bands(src, y, ref, w, h);
    fill(id, alpha);
    const [narrow, wide] = featherMasks(alpha, w, h, feather, filters);
    const m = maps[id];
    for (let i = 0; i < ref.length; i++) {
      if (!wide[i] && !narrow[i]) continue;
      const edge = unit((maps[0].fine[i] + maps[0].mid[i] - 4) / 18);
      // Interpolate between normalized masks using the same edge map for
      // every model, so overlap weights still sum to one across the seam.
      const protect = options.seams ? edge : 0;
      const f = narrow[i] + 0.65 * protect * (alpha[i] - narrow[i]);
      const b = wide[i] + 0.8 * protect * (narrow[i] - wide[i]);
      const high = excess(m.fine[i], fine[i], 3);
      const medium = excess(m.mid[i], mid[i], 5);
      const flat = unit(1 - Math.max(m.mid[i], mid[i]) / 6);
      const grainLoss = noise ? 0.38 * flat * noise[i] * high : 0;
      // Limit only local extrema on the bright/dark side of a strong edge.
      const peak = d[i] - l1[i];
      const overshoot =
        options.ringing && peak * (d[i] - l9[i]) > 0 && Math.abs(peak) > 6
          ? haloPair(ref, d, l9, i, w)
          : 0;
      const loss = 0.2 * sharp * high;
      delta[i] +=
        f *
          (peak * (1 - loss - grainLoss - 0.28 * overshoot) + (l1[i] - l2[i]) * (1 - loss * 0.7)) +
        b *
          ((l2[i] - l5[i]) * (1 - 0.22 * contrast * medium) +
            (l5[i] - l9[i]) * (1 - 0.14 * contrast * medium));
    }
  }
  for (let i = 0, p = 0; i < ref.length; i++, p += 4) {
    const change = Math.max(
      -Math.min(base[p], base[p + 1], base[p + 2]),
      Math.min(255 - Math.max(base[p], base[p + 1], base[p + 2]), Math.round(delta[i])),
    );
    base[p] += change;
    base[p + 1] += change;
    base[p + 2] += change;
  }
  return base;
}
