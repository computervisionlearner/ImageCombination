import { $, tag } from './editor.js';
import { browseTree, desktop } from './storage.js';
import { decorate } from './ui.js';

// Static hosting cannot open a filesystem path. Build the same tree from
// files explicitly granted through the browser directory chooser.
function fromFiles(files) {
  const root = { name: files[0].webkitRelativePath.split('/')[0], folders: new Map(), entries: [] };
  for (const file of files) {
    let node = root;
    const parts = file.webkitRelativePath.split('/');
    for (const part of parts.slice(1, -1)) {
      if (!node.folders.has(part))
        node.folders.set(part, { name: part, folders: new Map(), entries: [] });
      node = node.folders.get(part);
    }
    node.entries.push(file);
  }
  const get = (rel) => (rel ? rel.split('/').reduce((node, k) => node.folders.get(k), root) : root);
  const children = (rel) => [...get(rel).folders.keys()];
  return {
    name: root.name,
    path: root.name,
    children: children(''),
    list: children,
    source(rel) {
      const dir = get(rel);
      const offset = rel ? (root.name + '/' + rel).lastIndexOf('/') + 1 : 0;
      const entries = [];
      function collect(node) {
        for (const file of node.entries)
          entries.push({ file, path: file.webkitRelativePath.slice(offset) });
        for (const child of node.folders.values()) collect(child);
      }
      collect(dir);
      return { name: dir.name, files: entries };
    },
  };
}

export function setupTree(sources, run, add, reveal, notify) {
  const tree = $('tree'),
    menu = $('treeMenu'),
    action = $('compareFolder'),
    input = $('rootPath');
  const close = () => {
    menu.hidden = true;
    action.onclick = null;
  };
  document.addEventListener('pointerdown', (e) => {
    if (!menu.contains(e.target)) close();
  });
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  // A queued scroll event from revealing the row can arrive after contextmenu.
  // Only dismiss the menu if the tree actually moved since it opened.
  let menuScroll;
  tree.addEventListener('scroll', () => {
    if (!menu.hidden && (tree.scrollTop !== menuScroll.top || tree.scrollLeft !== menuScroll.left))
      close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
  function refresh() {
    const indices = new Map(sources.map((s, i) => [s.treeKey, i]));
    for (const row of tree.querySelectorAll('.folderRow')) {
      const index = indices.get(row.treeKey) ?? -1;
      if (row.sourceIndex === index) continue;
      row.sourceIndex = index;
      row.classList.toggle('included', index >= 0);
      const button = row.querySelector('.treeAdd');
      button.textContent = index < 0 ? '+' : tag(index);
      button.title = index < 0 ? '加入对比' : '定位到中栏';
    }
  }
  function display(root) {
    close();
    tree.replaceChildren();
    input.value = root.path;
    input.title = root.path;
    // Browser directory uploads have no absolute path and two distinct
    // uploads may have identical names. Keep each grant independent.
    const rootKey = desktop
      ? (root.path.startsWith('/') ? root.path : root.path.replaceAll('\\', '/')).replace(/\/$/, '')
      : crypto.randomUUID();
    function make(parent, name, rel, initial) {
      const node = document.createElement('div');
      node.className = 'folderNode';
      node.innerHTML =
        '<div class="folderRow"><button class="treeToggle" aria-expanded="false"><span class="chevron">›</span><span data-icon="folder"></span></button><button class="treeAdd">+</button></div><div class="branches" hidden></div>';
      const row = node.firstElementChild,
        toggle = row.firstElementChild,
        children = node.lastElementChild;
      row.treeKey = rel ? rootKey + '/' + rel : rootKey;
      toggle.lastElementChild.textContent = name;
      toggle.title = rel || root.path;
      decorate(toggle);
      let loaded = false;
      function fill(names) {
        loaded = true;
        names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        for (const part of names) make(children, part, rel ? rel + '/' + part : part);
        if (!names.length) {
          children.textContent = '没有子目录';
          children.classList.add('leaf');
        }
        children.hidden = false;
        toggle.setAttribute('aria-expanded', 'true');
        refresh();
      }
      toggle.onclick = async () => {
        if (loaded) {
          children.hidden = !children.hidden;
          toggle.setAttribute('aria-expanded', String(!children.hidden));
          return;
        }
        toggle.disabled = true;
        toggle.setAttribute('aria-busy', 'true');
        try {
          const names = await root.list(rel);
          if (node.isConnected) fill(names);
        } catch (e) {
          notify(e.message);
        } finally {
          toggle.disabled = false;
          toggle.removeAttribute('aria-busy');
        }
      };
      function compare() {
        close();
        const found = sources.find((s) => s.treeKey === row.treeKey);
        if (found) return reveal(found, true);
        run('正在读取 ' + name + '…', async () => {
          const group = await root.source(rel);
          await add([{ ...group, treeKey: row.treeKey, treePath: rel || root.name }]);
          const added = sources.find((s) => s.treeKey === row.treeKey);
          if (added) reveal(added, true);
          if (group.skipped) notify('已跳过 ' + group.skipped + ' 个无法访问的项目');
        });
      }
      row.lastElementChild.onclick = compare;
      function show(x, y) {
        action.textContent = row.classList.contains('included')
          ? '定位到中栏'
          : 'Add to Compare · 加入对比';
        action.onclick = compare;
        menuScroll = { top: tree.scrollTop, left: tree.scrollLeft };
        menu.hidden = false;
        menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 6)) + 'px';
        menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 6)) + 'px';
        action.focus({ preventScroll: true });
      }
      row.oncontextmenu = (e) => {
        e.preventDefault();
        show(e.clientX, e.clientY);
      };
      toggle.onkeydown = (e) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault();
          const rect = row.getBoundingClientRect();
          show(rect.left + 20, rect.bottom);
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.stopPropagation();
          e.preventDefault();
          if ((e.key === 'ArrowRight') === children.hidden) toggle.click();
        }
      };
      parent.append(node);
      if (initial) fill(initial);
    }
    make(tree, root.name, '', root.children);
    tree.scrollTo(0, 0);
  }
  function open(pick) {
    if (!desktop) return $('rootFiles').click();
    if (!pick && !input.value.trim()) return input.focus();
    run('正在打开根目录…', async () => {
      const root = await browseTree(pick ? 'pick' : 'open', '', input.value);
      if (!root) return;
      display({
        ...root,
        list: async (rel) => (await browseTree('children', root.id, rel)).children,
        source: (rel) => browseTree('source', root.id, rel),
      });
    });
  }
  input.onfocus = () => input.select();
  $('rootForm').hidden = !desktop;
  $('rootForm').onsubmit = (e) => {
    e.preventDefault();
    open(false);
  };
  $('chooseRoot').onclick = () => open(true);
  $('rootFiles').onchange = (e) => {
    const files = Array.from(e.target.files);
    e.target.value = '';
    if (files.length) display(fromFiles(files));
  };
  return refresh;
}
