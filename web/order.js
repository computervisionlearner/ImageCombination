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
export function enableSort(card, index, move) {
  const row = card.querySelector('.row');
  row.draggable = true;
  row.title += ' · 拖动排序，首位为基底';
  row.ondragstart = (e) => {
    dragging = index;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
    card.classList.add('moving');
  };
  const clear = () => card.classList.remove('dropBefore', 'dropAfter');
  row.ondragend = () => {
    dragging = null;
    card.classList.remove('moving');
    document
      .querySelectorAll('.dropBefore,.dropAfter')
      .forEach((c) => c.classList.remove('dropBefore', 'dropAfter'));
  };
  card.ondragover = (e) => {
    if (dragging === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragging !== index) card.classList.add(dragging > index ? 'dropBefore' : 'dropAfter');
  };
  card.ondragleave = clear;
  card.ondrop = (e) => {
    if (dragging === null) return;
    e.stopPropagation();
    e.preventDefault();
    const from = dragging;
    row.ondragend();
    if (from !== index) move(from, index);
  };
}
