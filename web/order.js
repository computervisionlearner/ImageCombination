// A group is the selected file in every folder, independent of display order.
export function groupOrders(sources) {
  const orders = new Map();
  const original = () => [...sources].sort((a, b) => a.serial - b.serial);
  const key = () =>
    original()
      .map((s) => s.serial + '@' + s.index)
      .join(',');
  return {
    remember() {
      orders.set(
        key(),
        sources.map((s) => s.serial),
      );
    },
    restore() {
      const ids = orders.get(key());
      if (ids) sources.sort((a, b) => ids.indexOf(a.serial) - ids.indexOf(b.serial));
      else sources.sort((a, b) => a.serial - b.serial);
    },
  };
}

export function reorder(sources, from, to, editor) {
  const previous = [...sources];
  const old = sources[0].image;
  sources.splice(to, 0, sources.splice(from, 1)[0]);
  const sx = sources[0].image.width / old.width;
  const sy = sources[0].image.height / old.height;
  for (const stroke of [...editor.strokes, ...editor.future]) {
    stroke.id = sources.indexOf(previous[stroke.id]);
    if (sx !== 1 || sy !== 1) {
      stroke.size *= Math.sqrt(sx * sy);
      stroke.points = stroke.points.map(([x, y]) => [x * sx, y * sy]);
    }
  }
  if (sx !== 1 || sy !== 1) editor.fit = true;
}

let dragging = null;
export function enableSort(column, index, move) {
  const row = column.querySelector('.row');
  row.draggable = true;
  row.ondragstart = (e) => {
    dragging = { index, column };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
    column.classList.add('moving');
  };
  const clear = () => column.classList.remove('dropBefore', 'dropAfter');
  row.ondragend = () => {
    dragging?.column.classList.remove('moving');
    dragging = null;
    document
      .querySelectorAll('.dropBefore,.dropAfter')
      .forEach((c) => c.classList.remove('dropBefore', 'dropAfter'));
  };
  column.ondragover = (e) => {
    if (!dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const strip = column.parentElement;
    const bounds = strip.getBoundingClientRect();
    if (e.clientX < bounds.left + 22) strip.scrollLeft -= 16;
    else if (e.clientX > bounds.right - 22) strip.scrollLeft += 16;
    if (dragging.index !== index)
      column.classList.add(dragging.index > index ? 'dropBefore' : 'dropAfter');
  };
  column.ondragleave = (e) => {
    if (!column.contains(e.relatedTarget)) clear();
  };
  column.ondrop = (e) => {
    if (!dragging) return;
    e.stopPropagation();
    e.preventDefault();
    const from = dragging.index;
    row.ondragend();
    if (from !== index) move(from, index);
  };
}
