import { constants as bufferLimits } from 'node:buffer'
import { crc32, deflateSync, inflateSync } from 'node:zlib'

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function pixelCount(width, height) {
  const count = width * height
  if (!Number.isInteger(width) || width < 1 || width > 0x7fffffff ||
      !Number.isInteger(height) || height < 1 || height > 0x7fffffff ||
      !Number.isSafeInteger(count * 4 + height) || count * 4 + height > bufferLimits.MAX_LENGTH) {
    throw new RangeError('Invalid image dimensions')
  }
  return count
}

function checkPixels(data, count, name) {
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray) || data.length !== count * 4) {
    throw new RangeError(`${name} length does not match the RGBA image dimensions`)
  }
}

function paeth(left, up, topLeft) {
  const guess = left + up - topLeft
  const a = Math.abs(guess - left)
  const b = Math.abs(guess - up)
  const c = Math.abs(guess - topLeft)
  if (a <= b && a <= c) return left
  return b <= c ? up : topLeft
}

export function decodePng(buffer) {
  if (!(buffer instanceof Uint8Array)) throw new TypeError('PNG must be a byte array')
  const png = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  if (!png.subarray(0, signature.length).equals(signature)) throw new Error('Invalid PNG signature')

  let width, height, channels, count, palette, transparent
  let ended = false
  let idatEnded = false
  const compressed = []
  let offset = signature.length
  while (offset + 12 <= png.length) {
    const size = png.readUInt32BE(offset)
    const end = offset + 8 + size
    if (size > 0x7fffffff || end + 4 > png.length) throw new Error('Truncated or oversized PNG chunk')
    const type = png.toString('latin1', offset + 4, offset + 8)
    const body = png.subarray(offset + 8, end)
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)) throw new Error('Invalid PNG chunk type')
    if (crc32(png.subarray(offset + 4, end)) !== png.readUInt32BE(end)) throw new Error(`Invalid PNG ${type} CRC`)
    if (offset === signature.length && type !== 'IHDR') throw new Error('PNG must start with IHDR')
    offset = end + 4
    if (compressed.length && type !== 'IDAT') idatEnded = true

    switch (type) {
      case 'IHDR':
        if (channels || size !== 13) throw new Error('Invalid PNG IHDR')
        width = body.readUInt32BE(0)
        height = body.readUInt32BE(4)
        count = pixelCount(width, height)
        if (body[8] !== 8 || ![2, 6].includes(body[9]) || body[10] || body[11] || body[12]) {
          throw new Error('Expected an 8-bit non-interlaced RGB or RGBA PNG')
        }
        channels = body[9] === 2 ? 3 : 4
        break
      case 'PLTE':
        if (palette || transparent || compressed.length || !size || size > 768 || size % 3) throw new Error('Invalid PNG PLTE')
        palette = true
        break
      case 'tRNS':
        if (transparent || compressed.length || channels !== 3 || size !== 6) throw new Error('Invalid PNG tRNS')
        transparent = [body.readUInt16BE(0), body.readUInt16BE(2), body.readUInt16BE(4)]
        if (transparent.some(channel => channel > 255)) throw new Error('Invalid PNG tRNS sample')
        break
      case 'IDAT':
        if (idatEnded) throw new Error('PNG IDAT chunks must be consecutive')
        compressed.push(body)
        break
      case 'IEND':
        if (size || !compressed.length || offset !== png.length) throw new Error('Invalid PNG IEND')
        ended = true
        break
      default:
        if (/^[A-Z]/.test(type)) throw new Error(`Unsupported critical PNG chunk ${type}`)
    }
  }
  if (!ended) throw new Error('Missing PNG IHDR, IDAT or IEND, or truncated PNG')

  const stride = width * channels + 1
  const stream = Buffer.concat(compressed)
  const { buffer: rows, engine } = inflateSync(stream, { maxOutputLength: stride * height, info: true })
  if (rows.length !== stride * height || engine.bytesWritten !== stream.length) throw new Error('Invalid PNG image data length')

  const data = new Uint8Array(count * 4)
  let pixel = 0
  for (let row = 0; row < rows.length; row += stride) {
    const filter = rows[row]
    if (filter > 4) throw new Error(`Unsupported PNG row filter ${filter}`)
    for (let i = row + 1; i < row + stride; i++) {
      const left = i - row > channels ? rows[i - channels] : 0
      const up = row ? rows[i - stride] : 0
      const topLeft = row && i - row > channels ? rows[i - stride - channels] : 0
      if (filter === 1) rows[i] += left
      if (filter === 2) rows[i] += up
      if (filter === 3) rows[i] += Math.floor((left + up) / 2)
      if (filter === 4) rows[i] += paeth(left, up, topLeft)
    }
    for (let i = row + 1; i < row + stride; i += channels) {
      const [r, g, b] = [rows[i], rows[i + 1], rows[i + 2]]
      data[pixel++] = r
      data[pixel++] = g
      data[pixel++] = b
      data[pixel++] = channels === 4 ? rows[i + 3]
        : transparent && r === transparent[0] && g === transparent[1] && b === transparent[2] ? 0 : 255
    }
  }
  return { width, height, data }
}

function pngChunk(type, body) {
  const chunk = Buffer.allocUnsafe(body.length + 12)
  chunk.writeUInt32BE(body.length, 0)
  chunk.write(type, 4, 'ascii')
  chunk.set(body, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return chunk
}

export function encodePng({ width, height, data }) {
  checkPixels(data, pixelCount(width, height), 'PNG data')
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  const stride = width * 4 + 1
  const rows = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) rows.set(data.subarray(y * (stride - 1), (y + 1) * (stride - 1)), y * stride + 1)
  return Buffer.concat([
    signature, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0)),
  ])
}

export function rasterizeMaskRects(width, height, rects, padding = 0) {
  const mask = new Uint8Array(pixelCount(width, height))
  if (!Number.isFinite(padding) || padding < 0) throw new RangeError('Mask padding must be a nonnegative finite number')
  for (const rect of rects) {
    const { x, y, width: w, height: h } = rect
    if (![x, y, w, h].every(Number.isFinite)) throw new RangeError('Mask rectangles must have finite coordinates and sizes')
    if (w <= 0 || h <= 0) continue
    const left = Math.max(0, Math.floor(x - padding))
    const top = Math.max(0, Math.floor(y - padding))
    const right = Math.min(width, Math.ceil(x + w + padding))
    const bottom = Math.min(height, Math.ceil(y + h + padding))
    if (right <= left || bottom <= top) continue
    for (let row = top; row < bottom; row++) mask.fill(1, row * width + left, row * width + right)
  }
  return mask
}

// Pixelmatch's YIQ distance, with translucent pixels composited over white.
function colorDelta(img1, img2, a, b, luminanceOnly = false) {
  const alpha1 = img1[a + 3] / 255
  const alpha2 = img2[b + 3] / 255
  const r = (img1[a] - 255) * alpha1 - (img2[b] - 255) * alpha2
  const g = (img1[a + 1] - 255) * alpha1 - (img2[b + 1] - 255) * alpha2
  const bDelta = (img1[a + 2] - 255) * alpha1 - (img2[b + 2] - 255) * alpha2
  const y = 0.29889531 * r + 0.58662247 * g + 0.11448223 * bDelta
  if (luminanceOnly) return y
  const i = 0.59597799 * r - 0.27417610 * g - 0.32180189 * bDelta
  const q = 0.21147017 * r - 0.52261711 * g + 0.31114694 * bDelta
  return 0.5053 * y * y + 0.299 * i * i + 0.1957 * q * q
}

function samePixel(img1, img2, a, b) {
  return img1[a] === img2[b] && img1[a + 1] === img2[b + 1] && img1[a + 2] === img2[b + 2] && img1[a + 3] === img2[b + 3]
}

function hasManySiblings(img, x, y, width, height) {
  const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1
  let same = edge ? 1 : 0
  const center = (y * width + x) * 4
  for (let xx = Math.max(0, x - 1); xx <= Math.min(width - 1, x + 1); xx++) {
    for (let yy = Math.max(0, y - 1); yy <= Math.min(height - 1, y + 1); yy++) {
      if ((xx !== x || yy !== y) && samePixel(img, img, center, (yy * width + xx) * 4) && ++same > 2) return true
    }
  }
  return false
}

function antialiased(img, other, x, y, width, height) {
  const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1
  let same = edge ? 1 : 0
  let min = 0, max = 0, darkest, lightest
  const center = (y * width + x) * 4
  for (let xx = Math.max(0, x - 1); xx <= Math.min(width - 1, x + 1); xx++) {
    for (let yy = Math.max(0, y - 1); yy <= Math.min(height - 1, y + 1); yy++) {
      if (xx === x && yy === y) continue
      const delta = colorDelta(img, img, center, (yy * width + xx) * 4, true)
      if (delta === 0 && ++same > 2) return false
      if (delta < min) { min = delta; darkest = [xx, yy] }
      if (delta > max) { max = delta; lightest = [xx, yy] }
    }
  }
  if (!darkest || !lightest) return false
  return [darkest, lightest].some(([xx, yy]) => hasManySiblings(img, xx, yy, width, height) && hasManySiblings(other, xx, yy, width, height))
}

export function pixelmatch(img1, img2, {
  width, height, threshold = 0.1, maskRects = [], maskPadding = 0, includeAA = false, diffData = null,
}) {
  const totalPixels = pixelCount(width, height)
  checkPixels(img1, totalPixels, 'img1')
  checkPixels(img2, totalPixels, 'img2')
  if (diffData !== null) checkPixels(diffData, totalPixels, 'diffData')
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw new RangeError('YIQ threshold must be between 0 and 1')
  const mask = rasterizeMaskRects(width, height, maskRects, maskPadding)
  const maxDelta = 35215 * threshold * threshold
  let maskedPixels = 0
  let mismatchPixels = 0
  for (let p = 0; p < totalPixels; p++) {
    const i = p * 4
    if (mask[p]) {
      maskedPixels++
      diffData?.set([160, 225, 245, 255], i)
    } else if (!samePixel(img1, img2, i, i) && colorDelta(img1, img2, i, i) > maxDelta) {
      const x = p % width
      const y = Math.floor(p / width)
      if (!includeAA && (antialiased(img1, img2, x, y, width, height) || antialiased(img2, img1, x, y, width, height))) {
        diffData?.set([255, 225, 105, 255], i)
      } else {
        mismatchPixels++
        diffData?.set([255, 0, 115, 255], i)
      }
    } else if (diffData) {
      const luminance = 0.29889531 * img1[i] + 0.58662247 * img1[i + 1] + 0.11448223 * img1[i + 2]
      const gray = Math.round(255 + (luminance - 255) * (0.1 * img1[i + 3] / 255))
      diffData.set([gray, gray, gray, 255], i)
    }
  }
  const comparedPixels = totalPixels - maskedPixels
  return { totalPixels, comparedPixels, maskedPixels, mismatchPixels, mismatchRatio: comparedPixels ? mismatchPixels / comparedPixels : 0 }
}
