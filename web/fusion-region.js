import { combine, fusionPadding } from './harmony.js';

// Limit work to selected non-base pixels plus two margins: the feather
// support outside the selection, then the full input support around that.
// Masks for export and the source sampling transform stay in tile coordinates.
export function fusionRegion(layers, weights, w, h, feather, options) {
  let left = w,
    top = h,
    right = 0,
    bottom = 0;
  for (let i = 1; i < layers.length; i++) {
    if (!weights[i]) continue;
    const mask = layers[i],
      first = mask.indexOf(1);
    if (first < 0) continue;
    const start = Math.floor(first / w),
      end = Math.floor(mask.lastIndexOf(1) / w) + 1;
    top = Math.min(top, start);
    bottom = Math.max(bottom, end);
    for (let y = start; y < end && (left > 0 || right < w); y++) {
      const row = mask.subarray(y * w, (y + 1) * w);
      const a = row.indexOf(1);
      if (a < 0) continue;
      left = Math.min(left, a);
      right = Math.max(right, row.lastIndexOf(1) + 1);
    }
  }
  if (!right) return null;
  const margin = 2 * feather + fusionPadding(feather, options);
  const x = Math.max(0, left - margin),
    y = Math.max(0, top - margin);
  const width = Math.min(w, right + margin) - x,
    height = Math.min(h, bottom + margin) - y;
  // For dense selections, avoid allocating and copying cropped arrays.
  if (width * height >= 0.8 * w * h) return { x: 0, y: 0, width: w, height: h };
  return { x, y, width, height };
}

export function combineRegion(base, read, layers, weights, w, h, feather, options, kernels) {
  const region = fusionRegion(layers, weights, w, h, feather, options);
  if (!region) return base;
  const { x, y, width, height } = region;
  if (width === w && height === h)
    return combine(base, (i) => read(i, region), layers, weights, w, h, feather, options, kernels);
  function extract(data, channels) {
    const patch = new data.constructor(width * height * channels);
    const stride = width * channels;
    for (let j = 0; j < height; j++) {
      const start = ((y + j) * w + x) * channels;
      patch.set(data.subarray(start, start + stride), j * stride);
    }
    return patch;
  }
  const crop = extract(base, 4);
  combine(
    crop,
    (i) => read(i, region),
    layers.map((layer) => extract(layer, 1)),
    weights,
    width,
    height,
    feather,
    options,
    kernels,
  );
  for (let j = 0; j < height; j++)
    base.set(crop.subarray(j * width * 4, (j + 1) * width * 4), ((y + j) * w + x) * 4);
  return base;
}
