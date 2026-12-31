import { loadKernels } from './kernels.js';
import { applyEdit } from './retouch.js';
import { MaskPalette } from './mask.js';
import { register, refine, luminance, paint, halo } from './core.js';
import { combineRegion } from './fusion-region.js';
import { fusionPadding } from './harmony.js';

function surface(w, h) {
  const ctx = new OffscreenCanvas(w, h).getContext('2d', {
    willReadFrequently: true,
    colorSpace: 'srgb',
  });
  if (!ctx) throw new Error('无法创建画布，请检查分辨率和可用内存');
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

function align(images) {
  const { width: W, height: H } = images[0];
  const s = Math.min(1, 2048 / Math.max(W, H));
  const w = Math.max(1, Math.round(W * s)),
    h = Math.max(1, Math.round(H * s));
  const ctx = surface(w, h);
  const sample = (image) => {
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(image, 0, 0, w, h);
    return luminance(ctx.getImageData(0, 0, w, h).data);
  };
  const ref = sample(images[0]);
  return images.map((image, i) => {
    if (!i) return { dx: 0, dy: 0 };
    const shift = register(ref, sample(image), w, h);
    shift.dx *= W / w;
    shift.dy *= H / h;
    if (s < 1 && !shift.uncertain) {
      const dx = Math.round(shift.dx),
        dy = Math.round(shift.dy);
      const size = 48,
        r = Math.min(9, Math.ceil(1 / s) + 1),
        pairs = [];
      const detail = surface(size + 2 * r, size + 2 * r);
      const patch = (img, x, y, n) => {
        detail.clearRect(0, 0, n, n);
        detail.drawImage(img, -x, -y, W, H);
        return luminance(detail.getImageData(0, 0, n, n).data);
      };
      for (let j = 1; j <= 5; j++)
        for (let k = 1; k <= 5; k++) {
          const x = Math.round((W * k) / 6) - size / 2,
            y = Math.round((H * j) / 6) - size / 2;
          const u = x + dx - r,
            v = y + dy - r;
          if (x < 0 || y < 0 || u < 0 || v < 0 || u + size + 2 * r > W || v + size + 2 * r > H)
            continue;
          pairs.push([patch(images[0], x, y, size), patch(image, u, v, size + 2 * r)]);
        }
      const fine = refine(pairs, size, r);
      if (!fine.uncertain) return { dx: dx + fine.dx, dy: dy + fine.dy };
    }
    return shift;
  });
}

async function compose({
  images,
  offsets,
  strokes,
  overlap,
  weights,
  feather,
  colors,
  verify,
  harmony,
  editing,
  edits = [],
}) {
  const { width: W, height: H } = images[0];
  const output = verify ? null : surface(W, H),
    palette = new MaskPalette(colors),
    mask = verify || editing ? null : surface(W, H),
    tile = 768,
    pad = verify ? halo(feather) : fusionPadding(feather, harmony);
  const ctx = surface(tile + 2 * pad, tile + 2 * pad);
  // Only one tile is live. Reuse binary masks and export buffers after
  // putImageData has copied them. Keep the original mask scan order.
  const capacity = Math.min(W, tile + 2 * pad) * Math.min(H, tile + 2 * pad);
  const layerPool = images.map(() => new Uint8Array(capacity));
  const pixels = Math.min(W, tile) * Math.min(H, tile);
  const buffers = editing
    ? null
    : { codes: new Uint32Array(pixels), rgba: new Uint8ClampedArray(4 * pixels) };
  let kernels =
    !verify && strokes.some((s) => s.id > 0 && !s.erase && weights[s.id])
      ? await loadKernels()
      : null;
  let done = 0;
  for (let y = 0; y < H; y += tile)
    for (let x = 0; x < W; x += tile) {
      const left = Math.max(0, x - pad),
        top = Math.max(0, y - pad);
      const w = Math.min(W, x + tile + pad) - left,
        h = Math.min(H, y + tile + pad) - top;
      function read(i, region) {
        const { dx, dy } = offsets[i];
        ctx.clearRect(0, 0, w, h);
        const image = images[i];
        if (dx === 0 && dy === 0 && image.width === W && image.height === H) {
          // Copy the integer source rectangle directly, without any scaling.
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(image, left, top, w, h, 0, 0, w, h);
        } else {
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(image, -left - dx, -top - dy, W, H);
        }
        return region
          ? ctx.getImageData(region.x, region.y, region.width, region.height)
          : ctx.getImageData(0, 0, w, h);
      }
      const layers = layerPool.map((buffer) => buffer.subarray(0, w * h).fill(0));
      paint(layers, strokes, overlap, w, h, 1, -left, -top);
      const tw = Math.min(tile, W - x),
        th = Math.min(tile, H - y);
      const rgba = !editing && palette.tile(layers, w, x - left, y - top, tw, th, buffers);
      if (verify) {
        ctx.clearRect(0, 0, tw, th);
        ctx.drawImage(verify, x, y, tw, th, 0, 0, tw, th);
        const data = ctx.getImageData(0, 0, tw, th).data;
        if (!data.every((v, i) => v === rgba[i])) throw new Error('蒙版 PNG 与 JSON 的选区不一致');
        continue;
      }
      mask?.putImageData(new ImageData(rgba, tw, th), x, y);
      const base = read(0);
      function blend() {
        combineRegion(
          base.data,
          (i, region) => read(i, region).data,
          layers,
          weights,
          w,
          h,
          feather,
          harmony,
          kernels,
        );
      }
      try {
        blend();
      } catch (error) {
        // The filter passes finish before the first write to the base tile.
        if (!kernels || !(error instanceof WebAssembly.RuntimeError)) throw error;
        kernels = null;
        blend();
      }
      output.putImageData(
        base,
        left,
        top,
        x - left,
        y - top,
        Math.min(tile, W - x),
        Math.min(tile, H - y),
      );
      postMessage({
        accelerated: !!kernels?.calls,
        progress: ++done / (Math.ceil(W / tile) * Math.ceil(H / tile)),
      });
    }
  ctx.canvas.width = 1;
  if (verify) return palette.legend;
  // Release the worker's private bitmap handles before PNG encoding.
  for (const image of images) image.close();
  kernels = null;
  if (editing) return output.canvas.transferToImageBitmap();
  for (const [i, edit] of edits.entries()) {
    const failure = applyEdit(output, edit);
    if (failure)
      throw new Error('第 ' + (i + 1) + ' 笔局部修图未生效，请打开局部修图检查。' + failure);
  }
  const blob = await output.canvas.convertToBlob();
  output.canvas.width = 1;
  const maskBlob = await mask.canvas.convertToBlob();
  mask.canvas.width = 1;
  return { blob, mask: maskBlob, legend: palette.legend };
}

self.onmessage = async ({ data }) => {
  try {
    const result = data.task === 'align' ? align(data.images) : await compose(data);
    postMessage({ result }, data.editing ? [result] : []);
  } catch (e) {
    postMessage({ error: e.message });
  }
};
