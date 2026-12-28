// Snap in screen space so closing a contour feels the same at any zoom.
export const snapRadius = 9;

export function isClosed(points, scale) {
  if (points.length < 3) return false;
  const [x, y] = points[0];
  const [endX, endY] = points.at(-1);
  if (Math.hypot(x - endX, y - endY) * scale > snapRadius) return false;
  // Reject an accidental click or a straight line traced out and back.
  let far = 0,
    area = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = points[i - 1],
      [c, d] = points[i];
    far = Math.max(far, Math.hypot(c - x, d - y));
    area += (a - x) * (d - y) - (b - y) * (c - x);
  }
  return far > Math.hypot(x - endX, y - endY) && Math.abs(area) * scale * scale >= 2;
}

// Intersect each scanline at pixel centers, with a half-open Y interval.
// Keep crossings outside the tile until pairing: an entire tile can lie
// inside a selection without any of its boundary segments being visible.
export function fillPolygon(layers, id, points, overlap, w, h, scale, tx, ty) {
  const rows = new Array(h);
  for (let i = 0, prev = points.length - 1; i < points.length; prev = i++) {
    let [x0, y0] = points[prev],
      [x1, y1] = points[i];
    if (y0 === y1) continue;
    if (y0 > y1) {
      [x0, x1] = [x1, x0];
      [y0, y1] = [y1, y0];
    }
    const start = Math.max(0, Math.ceil(y0 * scale + ty - 0.5));
    const end = Math.min(h, Math.ceil(y1 * scale + ty - 0.5));
    for (let j = start; j < end; j++) {
      const t = ((j + 0.5 - ty) / scale - y0) / (y1 - y0);
      const x = Math.ceil((x0 + t * (x1 - x0)) * scale + tx - 0.5);
      (rows[j] ??= []).push(Math.min(w, Math.max(0, x)));
    }
  }
  rows.forEach((xs, j) => {
    xs.sort((a, b) => a - b);
    for (let n = 1; n < xs.length; n += 2) {
      const start = j * w + xs[n - 1],
        end = j * w + xs[n];
      if (!overlap) for (const layer of layers) if (layer !== layers[id]) layer.fill(0, start, end);
      layers[id].fill(1, start, end);
    }
  });
}

export function drawOutline(ctx, points, scale, x, y, color) {
  ctx.save();
  ctx.beginPath();
  for (const [a, b] of points) ctx.lineTo(x + a * scale, y + b * scale);
  const ready = isClosed(points, scale);
  if (ready) {
    ctx.closePath();
    ctx.fillStyle = color + '50';
    ctx.fill('evenodd');
  }
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#000a';
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x + points[0][0] * scale, y + points[0][1] * scale, snapRadius, 0, 2 * Math.PI);
  ctx.fillStyle = ready ? color : '#10121599';
  ctx.fill();
  ctx.strokeStyle = ready ? 'white' : color;
  ctx.stroke();
  ctx.restore();
}
