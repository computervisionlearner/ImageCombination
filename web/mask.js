// Encode each distinct set of selected sources as one opaque RGB value.
// Build combinations incrementally so the number of folders is not bit-limited.
export class MaskPalette {
  constructor(colors) {
    this.legend = {};
    this.entries = [null];
    this.next = 1;
    colors.forEach((hex, i) => this.add([i], parseInt(hex.slice(1), 16)));
  }

  add(ids, rgb) {
    const key = () => '#' + rgb.toString(16).padStart(6, '0');
    while (this.legend[key()]) {
      if (this.next > 0xffffff) throw new Error('蒙版颜色组合过多');
      rgb = (this.next++ * 0x9e3779) & 0xffffff;
    }
    this.legend[key()] = ids;
    return this.entries.push({ ids, rgb, combinations: new Map() }) - 1;
  }

  tile(layers, stride, x, y, width, height, buffers) {
    const count = width * height;
    const codes = buffers ? buffers.codes.subarray(0, count).fill(0) : new Uint32Array(count);
    layers.forEach((layer, id) => {
      for (let j = 0, p = 0; j < height; j++) {
        let k = (j + y) * stride + x;
        for (let i = 0; i < width; i++, k++, p++) {
          if (!layer[k]) continue;
          if (!codes[p]) {
            codes[p] = id + 1;
            continue;
          }
          const prior = this.entries[codes[p]];
          if (!prior.combinations.has(id)) {
            prior.combinations.set(id, this.add([...prior.ids, id], 0xaaaaaa));
          }
          codes[p] = prior.combinations.get(id);
        }
      }
    });
    const rgba = buffers ? buffers.rgba.subarray(0, count * 4) : new Uint8ClampedArray(count * 4);
    for (let i = 0; i < codes.length; i++) {
      const rgb = this.entries[codes[i] || 1].rgb;
      rgba[i * 4] = rgb >> 16;
      rgba[i * 4 + 1] = (rgb >> 8) & 255;
      rgba[i * 4 + 2] = rgb & 255;
      rgba[i * 4 + 3] = 255;
    }
    return rgba;
  }
}
