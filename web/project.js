import { validEdit } from './retouch.js';
import { preset, validHarmony } from './harmony.js';
import { color, tag } from './editor.js';
import { readBlob } from './storage.js';

export function describeProject(
  sources,
  strokes,
  overlap,
  feather,
  align,
  legend,
  harmony = preset('classic'),
  edits = [],
) {
  const values = Object.keys(legend);
  return new Blob(
    [
      JSON.stringify(
        {
          format: 'ImageCombination',
          version: edits.length ? 4 : 3,
          edits: edits.length ? edits : undefined,
          harmony,
          base: 'A',
          overlap,
          feather,
          align,
          sources: sources.map(({ name, treePath, files, index, weight, offset, image }, i) => ({
            id: tag(i),
            folder: name,
            treePath,
            path: files[index].path,
            bytes: files[index].file.size,
            width: image.width,
            height: image.height,
            weight,
            offset,
            maskValue: values[i],
          })),
          // Each color lists indices into sources, including all overlapping selections.
          maskRGBToSourceIndices: legend,
          strokes,
        },
        null,
        2,
      ),
    ],
    { type: 'application/json' },
  );
}

function validate(p) {
  const n = p?.sources?.length;
  if (
    p?.format !== 'ImageCombination' ||
    ![1, 2, 3, 4].includes(p.version) ||
    (p.version >= 3 && !validHarmony(p.harmony)) ||
    (p.version === 4 && (!Array.isArray(p.edits) || !p.edits.every(validEdit))) ||
    p.base !== 'A' ||
    !Array.isArray(p.sources) ||
    !n ||
    !Array.isArray(p.strokes) ||
    typeof p.overlap !== 'boolean' ||
    typeof p.align !== 'boolean' ||
    !Number.isInteger(p.feather) ||
    p.feather < 0 ||
    p.feather > 32 ||
    !p.sources.every(
      (s, i) =>
        s?.id === tag(i) &&
        Number.isFinite(s.weight) &&
        s.weight >= 0 &&
        s.weight <= 1000 &&
        Number.isFinite(s.offset?.dx) &&
        Number.isFinite(s.offset.dy) &&
        ((i && p.align) || (!s.offset.dx && !s.offset.dy)),
    ) ||
    !p.strokes.every(
      (s) =>
        Number.isInteger(s?.id) &&
        s.id >= 0 &&
        s.id < n &&
        typeof s.erase === 'boolean' &&
        Number.isFinite(s.size) &&
        s.size > 0 &&
        Array.isArray(s.points) &&
        (s.kind === undefined ||
          (p.version >= 2 && s.kind === 'lasso' && !s.erase && s.points.length >= 3)) &&
        s.points.length &&
        s.points.every((pt) => Array.isArray(pt) && pt.length === 2 && pt.every(Number.isFinite)),
    )
  )
    throw new Error('蒙版记录格式或参数无效');
}

// Never follow paths from a project file. Stage all images before changing the editor.
export async function readProject(files, sources, worker) {
  const json = files.find((f) => /\.json$/i.test(f.name));
  const png = files.find((f) => /\.png$/i.test(f.name));
  if (!json || !png || files.length !== 2) throw new Error('请同时选择 mask 中配套的 PNG 和 JSON');
  const p = JSON.parse(await json.text());
  validate(p);
  if (p.version < 4) p.edits = [];
  if (p.version < 3) p.harmony = preset('classic');
  if (sources.length !== p.sources.length)
    throw new Error('请先只添加这组原始文件夹：' + p.sources.map((s) => s.folder).join('、'));
  const staged = [],
    opened = [];
  let verify;
  try {
    const available = new Set(sources);
    for (const record of p.sources) {
      let matches = [...available].filter(
        (s) =>
          s.name === record.folder &&
          s.files.some((f) => f.path === record.path && f.file.size === record.bytes),
      );
      if (matches.length > 1 && record.treePath)
        matches = matches.filter((s) => s.treePath === record.treePath);
      if (matches.length !== 1) throw new Error('图片缺失、已变化或同名冲突：' + record.path);
      const source = matches[0];
      available.delete(source);
      const index = source.files.findIndex(
        (f) => f.path === record.path && f.file.size === record.bytes,
      );
      let image = source.image;
      if (index !== source.index) {
        image = await createImageBitmap(await readBlob(source.files[index]));
        opened.push(image);
      }
      if (image.width !== record.width || image.height !== record.height)
        throw new Error('图片尺寸不符：' + record.path);
      staged.push({ source, index, image, weight: record.weight, offset: record.offset });
    }
    verify = await createImageBitmap(png);
    const { width, height } = staged[0].image;
    if (verify.width !== width || verify.height !== height) throw new Error('蒙版尺寸与基底不符');
    const legend = await worker('verify', {
      images: staged.map(() => ({ width, height })),
      colors: staged.map((_, i) => color(i)),
      strokes: p.strokes,
      overlap: p.overlap,
      feather: p.feather,
      verify,
    });
    const values = Object.keys(legend);
    if (
      !p.maskRGBToSourceIndices ||
      values.length !== Object.keys(p.maskRGBToSourceIndices).length ||
      !values.every(
        (k) => JSON.stringify(legend[k]) === JSON.stringify(p.maskRGBToSourceIndices[k]),
      ) ||
      !p.sources.every((s, i) => s.maskValue === values[i])
    )
      throw new Error('蒙版颜色记录不匹配');
    return { p, staged };
  } catch (e) {
    for (const image of opened) image.close();
    throw e;
  } finally {
    verify?.close();
  }
}
