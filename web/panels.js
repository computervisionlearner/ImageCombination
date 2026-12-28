import { $ } from './editor.js';

// Keep preferred widths separate from the actual widths. Collapsing a pane
// or temporarily reducing the window size must not discard the user's layout.
export function setupPanels() {
  const main = document.querySelector('main');
  const panels = [
    { node: $('sidebar'), toggle: $('sidebarToggle'), handle: $('sidebarGrip'), min: 240 },
    { node: $('library'), toggle: $('libraryToggle'), handle: $('libraryGrip'), min: 122 },
  ];
  let count = 0;
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

  function layout() {
    const width = main.clientWidth;
    const [left, middle] = panels;
    middle.toggle.disabled = count === 0;
    for (const panel of panels) {
      const visible = !panel.collapsed && !panel.toggle.disabled;
      panel.node.hidden = panel.handle.hidden = !visible;
      panel.toggle.classList.toggle('active', visible);
      panel.toggle.setAttribute('aria-expanded', String(visible));
    }
    const available = width - 420 - panels.reduce((sum, p) => sum + p.handle.offsetWidth, 0);
    const leftMax = Math.min(500, available - (middle.node.hidden ? 0 : middle.min));
    const leftWidth = left.node.hidden
      ? 0
      : clamp(left.preferred ?? (width < 1150 ? 244 : 268), left.min, leftMax);
    const middleMax = available - leftWidth;
    const desired = Math.min(
      count * 146 + 12,
      Math.max(160, width - leftWidth - width * 0.46 - 16),
    );
    const middleWidth = middle.node.hidden
      ? 0
      : clamp(middle.preferred ?? desired, middle.min, middleMax);
    for (const [id, panel] of panels.entries()) {
      const actual = id ? middleWidth : leftWidth;
      panel.node.style.width = actual + 'px';
      panel.handle.setAttribute('aria-valuenow', String(Math.round(actual)));
      panel.handle.setAttribute('aria-valuemin', String(panel.min));
      panel.handle.setAttribute('aria-valuemax', String(id ? middleMax : leftMax));
    }
  }

  for (const panel of panels) {
    const { node, toggle, handle } = panel;
    toggle.onclick = () => {
      panel.collapsed = !panel.collapsed;
      layout();
    };
    let drag;
    function resize(target) {
      const max = Number(handle.getAttribute('aria-valuemax'));
      panel.preferred = clamp(target, panel.min, max);
      layout();
    }
    handle.onpointerdown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      drag = { start: e.clientX, width: node.getBoundingClientRect().width };
      handle.classList.add('dragging');
    };
    handle.onpointermove = (e) => {
      if (drag) resize(drag.width + e.clientX - drag.start);
    };
    handle.onlostpointercapture = () => {
      drag = null;
      handle.classList.remove('dragging');
    };
    handle.ondblclick = () => {
      panel.preferred = undefined;
      layout();
    };
    handle.onkeydown = (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      e.stopPropagation();
      resize(node.offsetWidth + (e.key === 'ArrowLeft' ? -16 : 16));
    };
  }
  new ResizeObserver(layout).observe(main);
  return (n, reveal = false) => {
    count = n;
    if (reveal) panels[1].collapsed = false;
    layout();
  };
}
