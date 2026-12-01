import { normalizeImageInputs } from '../shared/images.mjs';

const cleanName = (value, fallback) => String(value ?? fallback).replace(/[^\w.-]/g, '_').slice(0, 96) || fallback;

export async function storeScreenshots(value, attachments, { surface = 'computer' } = {}) {
  if (!Array.isArray(value?.screenshots) || value.screenshots.length === 0) return value;
  if (typeof attachments?.saveImages !== 'function') throw new Error('DSH 图片附件服务不可用。');
  const normalized = normalizeImageInputs(value.screenshots.map(shot => {
    const data = surface === 'browser' ? shot?.base64 : shot?.url ?? shot?.base64;
    if (typeof data !== 'string' || !data) throw new Error('返回的截图数据不完整。');
    return { data, mediaType: shot?.mediaType ?? shot?.mimeType };
  }));
  const images = normalized.map((image, index) => ({
    data: image.buffer,
    mediaType: image.mediaType,
    name: `${surface === 'browser' ? 'codex-browser' : 'computer-use'}-${cleanName(value.screenshots[index]?.id, index)}.${image.ext}`,
  }));
  const refs = await attachments.saveImages(images);
  if (!Array.isArray(refs) || refs.length !== images.length) throw new Error('DSH 未返回完整的截图附件引用。');
  return {
    ...value,
    screenshots: value.screenshots.map((shot, index) => {
      const { url: _url, base64: _base64, data: _data, ...safe } = shot;
      return {
        ...safe,
        mediaType: normalized[index].mediaType,
        bytes: normalized[index].bytes,
        attachment: refs[index],
      };
    }),
  };
}

export function buildFrameRef(screenshots, { surface } = {}) {
  if (!Array.isArray(screenshots)) return undefined;
  const valid = screenshots.flatMap(shot => {
    const ref = shot?.attachment;
    if (!ref || typeof ref.attachmentId !== 'string' || !ref.attachmentId
      || !['image/png', 'image/jpeg', 'image/webp'].includes(ref.mediaType)
      || !Number.isSafeInteger(ref.bytes) || ref.bytes <= 0
      || !Number.isFinite(ref.width) || ref.width <= 0
      || !Number.isFinite(ref.height) || ref.height <= 0) return [];
    return [{ shot, ref }];
  });
  if (!valid.length) return undefined;

  let selected = valid.at(-1);
  if (surface === 'computer') {
    const area = ({ shot, ref }) => {
      const width = Number.isFinite(shot?.width) && shot.width > 0 ? shot.width : ref.width;
      const height = Number.isFinite(shot?.height) && shot.height > 0 ? shot.height : ref.height;
      return width * height;
    };
    const main = valid.filter(({ shot }) => shot?.zIndex === 0);
    const candidates = main.length || valid.every(({ shot }) => !Object.hasOwn(shot ?? {}, 'zIndex')) ? (main.length ? main : valid) : [];
    if (candidates.length) selected = candidates.reduce((best, item) => area(item) > area(best) ? item : best);
  }

  const { ref } = selected;
  return {
    attachmentId: ref.attachmentId,
    mediaType: ref.mediaType,
    bytes: ref.bytes,
    width: ref.width,
    height: ref.height,
    ...(typeof ref.name === 'string' && ref.name ? { name: ref.name.slice(0, 160) } : {}),
  };
}
