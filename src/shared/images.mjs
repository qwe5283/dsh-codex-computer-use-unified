export const DEFAULT_MAX_IMAGE_BYTES = 24 * 1024 * 1024;
export const DEFAULT_MAX_IMAGES_PER_CALL = 8;

const SUPPORTED_MEDIA_TYPES = new Map([
  ['image/jpeg', 'jpg'],
  ['image/jpg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
]);

export function detectImageMediaType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF87a / GIF89a
  if (
    buffer.length >= 6
    && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38
    && (buffer[4] === 0x37 || buffer[4] === 0x39) && buffer[5] === 0x61
  ) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12
    && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

/** Read encoded dimensions without decoding pixels. */
export function getImageDimensions(buffer) {
  let width, height;
  switch (detectImageMediaType(buffer)) {
    case 'image/png':
      if (buffer.length < 24 || buffer.readUInt32BE(8) !== 13 || buffer.toString('latin1', 12, 16) !== 'IHDR') return null;
      width = buffer.readUInt32BE(16);
      height = buffer.readUInt32BE(20);
      break;
    case 'image/jpeg': {
      let offset = 2;
      while (buffer[offset] === 0xff) {
        while (buffer[offset] === 0xff) offset++;
        const marker = buffer[offset++];
        if (!marker || marker === 0xd9 || marker === 0xda) break;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (offset + 2 > buffer.length) break;
        const length = buffer.readUInt16BE(offset);
        if (length < 2 || offset + length > buffer.length) break;
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          if (length < 8) break;
          height = buffer.readUInt16BE(offset + 3);
          width = buffer.readUInt16BE(offset + 5);
          break;
        }
        offset += length;
      }
      break;
    }
    case 'image/webp': {
      if (buffer.toString('latin1', 0, 4) !== 'RIFF' || buffer.toString('latin1', 8, 12) !== 'WEBP') return null;
      const end = 8 + buffer.readUInt32LE(4);
      if (end > buffer.length) return null;
      for (let offset = 12; offset + 8 <= end;) {
        const tag = buffer.toString('latin1', offset, offset + 4);
        const size = buffer.readUInt32LE(offset + 4);
        const data = offset + 8;
        if (data + size > end) break;
        if (tag === 'VP8X' && size >= 10) {
          width = buffer.readUIntLE(data + 4, 3) + 1;
          height = buffer.readUIntLE(data + 7, 3) + 1;
          break;
        }
        if (tag === 'VP8L' && size >= 5 && buffer[data] === 0x2f) {
          const bits = buffer.readUInt32LE(data + 1);
          width = (bits & 0x3fff) + 1;
          height = ((bits >>> 14) & 0x3fff) + 1;
          break;
        }
        if (tag === 'VP8 ' && size >= 10 && buffer.readUIntBE(data + 3, 3) === 0x9d012a) {
          width = buffer.readUInt16LE(data + 6) & 0x3fff;
          height = buffer.readUInt16LE(data + 8) & 0x3fff;
          break;
        }
        offset = data + size + (size & 1);
      }
      break;
    }
    case 'image/gif':
      if (buffer.length < 10) return null;
      width = buffer.readUInt16LE(6);
      height = buffer.readUInt16LE(8);
      break;
  }
  return width > 0 && height > 0 ? { width, height } : null;
}

export function isBinaryData(value) {
  return Buffer.isBuffer(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer;
}

export function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) {
    return Buffer.from(value);
  }
  return null;
}

function decodeBase64(value, maxImageBytes) {
  const encoded = value.replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 === 1) {
    throw new Error('无效的 Base64 图片数据。');
  }
  const bytes = Math.floor(encoded.replace(/=+$/, '').length * 3 / 4);
  if (bytes > maxImageBytes) throw new Error(`单张截图体积（${bytes} bytes）超过上限（${maxImageBytes} bytes）。`);
  return Buffer.from(encoded, 'base64');
}

/** Normalize image bytes or data URLs into a validated { buffer, mediaType, ext, bytes }. */
export function normalizeImageInput(input, { maxImageBytes = DEFAULT_MAX_IMAGE_BYTES } = {}) {
  let buffer = null;
  let declaredType = null;

  if (typeof input === 'string') {
    const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(input.trim());
    if (!match) {
      throw new Error('不支持的图片字符串格式，需要 data:image/(jpeg|png|webp|gif);base64,...');
    }
    declaredType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    buffer = decodeBase64(match[2], maxImageBytes);
  } else if (isBinaryData(input)) {
    buffer = toBuffer(input);
  } else if (input && typeof input === 'object') {
    const raw = input.data ?? input.bytes ?? input.buffer;
    if (typeof raw === 'string') {
      if (/^data:/i.test(raw.trim())) {
        return normalizeImageInput(raw, { maxImageBytes });
      }
      buffer = decodeBase64(raw, maxImageBytes);
    } else if (isBinaryData(raw)) {
      buffer = toBuffer(raw);
    }
    const hint = input.mediaType ?? input.mimeType ?? input.type;
    if (typeof hint === 'string' && SUPPORTED_MEDIA_TYPES.has(hint.toLowerCase())) {
      declaredType = hint.toLowerCase() === 'image/jpg' ? 'image/jpeg' : hint.toLowerCase();
    }
  }

  if (!buffer || buffer.length === 0) {
    throw new Error('图片数据为空或不是受支持的二进制格式。');
  }
  if (buffer.length > maxImageBytes) {
    throw new Error(`单张截图体积（${buffer.length} bytes）超过上限（${maxImageBytes} bytes）。`);
  }

  const detectedType = detectImageMediaType(buffer);
  if (detectedType && declaredType && detectedType !== declaredType) {
    throw new Error('图片格式与声明的媒体类型不一致。');
  }
  const mediaType = detectedType || declaredType;
  if (!mediaType || !SUPPORTED_MEDIA_TYPES.has(mediaType)) {
    throw new Error('无法识别截图的图片格式（仅支持 JPEG、PNG、WebP、GIF）。');
  }

  return {
    buffer,
    mediaType,
    ext: SUPPORTED_MEDIA_TYPES.get(mediaType),
    bytes: buffer.length,
  };
}

export function normalizeImageInputs(inputs, {
  maxImageBytes = DEFAULT_MAX_IMAGE_BYTES, maxImages = DEFAULT_MAX_IMAGES_PER_CALL,
} = {}) {
  if (!Array.isArray(inputs)) throw new TypeError('截图必须是数组。');
  if (inputs.length > maxImages) throw new RangeError(`单次调用最多返回 ${maxImages} 张截图。`);
  return Array.from(inputs, input => normalizeImageInput(input, { maxImageBytes }));
}
