// One private instance per Worker. Plane views are borrowed until the next
// source. Only texture statistics survive into the second pass.
export async function createKernels(bytes) {
  const {
    instance: { exports: e },
  } = await WebAssembly.instantiate(bytes);
  const memory = e.memory.buffer;
  const side = e.capacity();
  const input = new Float32Array(memory, e.source(), side * side);
  const pixels = new Uint8Array(memory, e.pixels(), 4 * side * side);
  const reference = new Float32Array(memory, e.base(), side * side);
  const slots = Array.from(
    { length: 8 },
    (_, i) => new Float32Array(memory, e.plane(i), side * side),
  );
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    tile(w, h) {
      if (w > side || h > side || w < 1 || h < 1) return null;
      const planes = slots.map((buffer) => buffer.subarray(0, w * h));
      return {
        pair(data, r1, r2, index) {
          input.set(data);
          e.pair(w, h, r1, r2, index);
          calls++;
          return [planes[index], planes[index + 1]];
        },
        measure(src, y, retain) {
          pixels.set(src);
          input.set(y);
          e.measure(w, h);
          calls++;
          const [fine, mid] = planes;
          return retain ? { fine: fine.slice(), mid: mid.slice() } : { fine, mid };
        },
        setReference(ref) {
          reference.set(ref);
        },
        bands(src, y, noise) {
          input.set(y);
          pixels.set(src);
          e.bands(w, h, Number(noise));
          calls++;
          return planes;
        },
      };
    },
  };
}

export async function loadKernels() {
  if (typeof WebAssembly === 'undefined') return null;
  try {
    const response = await fetch(new URL('./filters.wasm', import.meta.url));
    if (!response.ok) return null;
    return await createKernels(await response.arrayBuffer());
  } catch {
    // Static hosting, browser policy or unsupported WASM features.
    return null;
  }
}
