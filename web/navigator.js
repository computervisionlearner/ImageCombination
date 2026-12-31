// Keep navigation feedback outside the editable canvas and all exports.
// x, y and W, H describe the full image in viewport CSS pixels.
export function createNavigator(host) {
  const zoom = document.createElement('div');
  const map = document.createElement('div');
  const rect = document.createElement('div');
  zoom.className = 'zoomReadout';
  map.className = 'navigationMap';
  rect.className = 'viewportRect';
  zoom.hidden = map.hidden = true;
  map.append(rect);
  host.append(zoom, map);
  let timer, lastImage;
  const clamp = (v) => Math.max(0, Math.min(1, v));
  return {
    showZoom(scale) {
      zoom.textContent = +(scale * 100).toFixed(1) + '%';
      zoom.hidden = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        zoom.hidden = true;
      }, 950);
    },
    draw(active, image, x, y, W, H, w, h, dx = 0, dy = 0) {
      map.hidden = !active;
      if (!active || W <= 0 || H <= 0) return;
      const ratio = Math.min((w * 0.32) / W, (h * 0.32) / H, 150 / W, 110 / H);
      const mw = Math.max(1, Math.round(W * ratio)),
        mh = Math.max(1, Math.round(H * ratio));
      map.style.width = mw + 'px';
      map.style.height = mh + 'px';
      // Downsample once per image. Pan and zoom only change the viewport rectangle.
      if (lastImage !== image) {
        const thumb = document.createElement('canvas');
        const k = 300 / Math.max(W, H);
        thumb.width = Math.max(1, Math.round(W * k));
        thumb.height = Math.max(1, Math.round(H * k));
        const ctx = thumb.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(
          image,
          (-dx * thumb.width) / W,
          (-dy * thumb.height) / H,
          thumb.width,
          thumb.height,
        );
        map.style.backgroundImage = 'url(' + thumb.toDataURL() + ')';
        lastImage = image;
      }
      const left = clamp(-x / W),
        top = clamp(-y / H),
        right = clamp((w - x) / W),
        bottom = clamp((h - y) / H);
      rect.hidden = left >= right || top >= bottom;
      rect.style.left = left * 100 + '%';
      rect.style.top = top * 100 + '%';
      rect.style.width = (right - left) * 100 + '%';
      rect.style.height = (bottom - top) * 100 + '%';
    },
  };
}
