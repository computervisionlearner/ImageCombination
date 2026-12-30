import { applyEdit, mappedEdit, patchBounds } from './retouch.js';

// Keep an unmodified source for replay. A slider on the latest edit only
// restores its own patch, never re-filters the preceding preview.
let source, ctx, prior;
self.onmessage = async ({ data: { image, edits, update } }) => {
  try {
    if (image) {
      source = image;
      ctx = new OffscreenCanvas(image.width, image.height).getContext('2d', {
        willReadFrequently: true,
      });
    }
    const { width, height } = source;
    let first = 0;
    const warnings = [];
    if (update && prior) {
      ctx.putImageData(prior.data, prior.x, prior.y);
      first = edits.length - 1;
      warnings.push(...prior.warnings);
    } else {
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(source, 0, 0);
    }
    prior = null;
    for (let i = first; i < edits.length; i++) {
      const op = edits[i];
      if (i === edits.length - 1) {
        const { x, y, w, h } = patchBounds(mappedEdit(op, width, height), width, height);
        if (w && h)
          prior = { x, y, data: ctx.getImageData(x, y, w, h), warnings: warnings.slice() };
      }
      warnings.push(applyEdit(ctx, op));
    }
    const preview = await createImageBitmap(ctx.canvas);
    postMessage({ preview, warnings }, [preview]);
  } catch (e) {
    prior = null;
    postMessage({ error: e.message });
  }
};
