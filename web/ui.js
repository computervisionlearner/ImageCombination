const icons = {
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  close: 'M6 6l12 12M18 6 6 18',
  layers: 'm2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  folder: 'M2 6q0-2 2-2h6l3 3h7q2 0 2 2v9q0 2-2 2H4q-2 0-2-2zM12 10v7M8.5 13.5h7',
  undo: 'M8 4 3 9l5 5M3 9h11a6 6 0 0 1 0 12',
  redo: 'm16 4 5 5-5 5M21 9H10a6 6 0 0 0 0 12',
  brush: 'M9 13 18 3q3-2 3 2L12 16ZM9 13c-6 0-3 6-7 7 8 2 10-1 10-4',
  lasso:
    'M6 16C2 14 1 9 5 6C9 2 19 3 21 9C23 15 16 18 10 17M9 18C12 22 16 22 18 20M10 16A2.5 2.5 0 1 1 5 16A2.5 2.5 0 1 1 10 16',
  eraser: 'm3 14 11-11q1-1 2 0l5 5q1 1 0 2L10 21H8l-5-5q-1-1 0-2ZM7 10l7 7m-4 4h11',
  move: 'M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4',
  eye: 'M2 12Q12-4 22 12 12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  trash: 'M3 6h18M9 6V3h6v3m-10 0 2 15h10l2-15m-9 4v7m4-7v7',
  save: 'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5',
  fit: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  star: 'm12 2 3 6.5 7 1-5 5 1.2 7L12 18l-6.2 3.5 1.2-7-5-5 7-1z',
};
export function decorate(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    el.insertAdjacentHTML(
      'afterbegin',
      '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
        icons[el.dataset.icon] +
        '"/></svg>',
    );
    if (el.title) el.setAttribute('aria-label', el.title);
  }
}

export async function foldersFromDrop(items) {
  const entries = Array.from(items, (i) => i.webkitGetAsEntry?.()).filter(Boolean);
  async function walk(entry, path, files) {
    if (entry.isFile) {
      const file = await new Promise((ok, fail) => entry.file(ok, fail));
      files.push({ file, path: path + file.name });
      return;
    }
    const reader = entry.createReader();
    while (true) {
      const batch = await new Promise((ok, fail) => reader.readEntries(ok, fail));
      if (!batch.length) break;
      for (const child of batch) await walk(child, path + entry.name + '/', files);
    }
  }
  const groups = [];
  for (const entry of entries) {
    const files = [];
    await walk(entry, '', files);
    groups.push({ name: entry.name, files });
  }
  return groups;
}

// An original resolution chart with controlled tint, blur and translation.
export async function samples() {
  const chart = document.createElement('canvas');
  chart.width = 1440;
  chart.height = 900;
  const g = chart.getContext('2d');
  const gradient = g.createLinearGradient(0, 0, 1300, 900);
  gradient.addColorStop(0, '#174452');
  gradient.addColorStop(1, '#10202b');
  g.fillStyle = gradient;
  g.fillRect(0, 0, 1440, 900);
  g.fillStyle = '#7ce4bd';
  g.font = 'bold 29px sans-serif';
  g.fillText('IMAGE   /   RESOLUTION TEST', 80, 100);
  g.fillStyle = 'white';
  g.font = 'bold 126px sans-serif';
  g.fillText('SR  04', 72, 256);
  for (let i = 0; i < 10; i++) {
    g.fillStyle = [
      '#ffd38f',
      '#f18b70',
      '#e95f66',
      '#bd718d',
      '#957fc2',
      '#84aef0',
      '#69cdcf',
      '#6cc199',
      '#b1d275',
      '#f2e4a3',
    ][i];
    g.fillRect(80 + i * 50, 320, 47, 126);
    g.fillStyle = 'white';
    for (let j = 0; j < 8; j++) g.fillRect(80 + i * 50 + j * 6, 480, 1 + i * 0.4, 135);
  }
  for (let i = 0; i < 180; i++) {
    g.beginPath();
    g.moveTo(1020, 450);
    g.arc(1020, 450, 345, (i * Math.PI) / 90, ((i + 0.5) * Math.PI) / 90);
    g.fillStyle = '#f3efe1';
    g.fill();
  }
  g.beginPath();
  g.arc(1020, 450, 67, 0, Math.PI * 2);
  g.fillStyle = '#fe8062';
  g.fill();
  for (let i = 0; i < 4; i++) {
    g.fillStyle = 'white';
    g.font = 35 - i * 6 + 'px monospace';
    g.fillText('Aa Bb Cc  0123456789  /  +', 80, 690 + i * 42);
  }
  const groups = [];
  for (const [i, name] of ['基准模型', '细节增强', '柔和复原', '锐化模型'].entries()) {
    const c = chart.cloneNode(),
      ctx = c.getContext('2d');
    ctx.filter = 'blur(' + [1.2, 0, 2, 0.5][i] + 'px)';
    ctx.drawImage(chart, [0, 3, 0, -4][i], 0);
    ctx.fillStyle = ['transparent', '#fcb21622', '#19ff871f', '#6051ff20'][i];
    ctx.fillRect(0, 0, c.width, c.height);
    const file = new File([await new Promise((ok) => c.toBlob(ok))], 'chart.png', {
      type: 'image/png',
    });
    groups.push({ name, files: [{ file, path: name + '/chart.png' }] });
  }
  return groups;
}
