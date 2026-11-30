import assert from 'node:assert/strict'
import test from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { decodePng, encodePng, pixelmatch, rasterizeMaskRects } from '../scripts/visual/pixelmatch.mjs'

const signature = Buffer.from('89504e470d0a1a0a', 'hex')

function chunk(type, body = Buffer.alloc(0)) {
  const payload = Buffer.concat([Buffer.from(type), body])
  const size = Buffer.alloc(4)
  const crc = Buffer.alloc(4)
  size.writeUInt32BE(body.length)
  crc.writeUInt32BE(crc32(payload))
  return Buffer.concat([size, payload, crc])
}

function fixturePng(width, height, channels, data, filterRows = [0, 1, 2, 3, 4], extra = []) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = channels === 3 ? 2 : 6
  const rowBytes = width * channels
  const filtered = Buffer.alloc((rowBytes + 1) * height)
  for (let y = 0; y < height; y++) {
    const filter = filterRows[y % filterRows.length]
    const scanline = y * (rowBytes + 1)
    filtered[scanline] = filter
    for (let i = 0; i < rowBytes; i++) {
      const offset = y * rowBytes + i
      const a = i < channels ? 0 : data[offset - channels]
      const b = y ? data[offset - rowBytes] : 0
      const c = y && i >= channels ? data[offset - rowBytes - channels] : 0
      const paethEstimate = a + b - c
      const paeth = [a, b, c].sort((p, q) => Math.abs(p - paethEstimate) - Math.abs(q - paethEstimate))[0]
      const prediction = [0, a, b, (a + b) >> 1, paeth][filter] ?? 0
      filtered[scanline + i + 1] = data[offset] - prediction
    }
  }
  const packed = deflateSync(filtered)
  return Buffer.concat([signature, chunk('IHDR', header), ...extra,
    chunk('IDAT', packed.subarray(0, 2)), chunk('IDAT', packed.subarray(2)), chunk('IEND')])
}

function pixels(...values) {
  return Uint8Array.from(values.flatMap(value => Array.isArray(value) ? value : [value, value, value, 255]))
}

for (const channels of [3, 4]) {
  test(`decodes all five PNG row filters across split ${channels === 3 ? 'RGB' : 'RGBA'} IDAT chunks`, () => {
    const width = 513
    const height = 257
    const input = Uint8Array.from({ length: width * height * channels }, (_, i) => ((i * 131) ^ (i >>> 3) ^ (i >>> 11)) & 255)
    const expected = new Uint8Array(width * height * 4)
    for (let p = 0; p < width * height; p++) {
      expected.set(input.subarray(p * channels, (p + 1) * channels), p * 4)
      if (channels === 3) expected[p * 4 + 3] = 255
    }
    const decoded = decodePng(fixturePng(width, height, channels, input))
    assert.deepEqual(decoded, { width, height, data: expected })
    assert.deepEqual(decodePng(encodePng(decoded)), decoded)
  })
}

test('decodes the RGB transparent color key to RGBA', () => {
  const input = Uint8Array.of(1, 2, 3, 1, 2, 4)
  const key = chunk('tRNS', Buffer.from([0, 1, 0, 2, 0, 3]))
  assert.deepEqual(decodePng(fixturePng(2, 1, 3, input, [0], [key])).data, pixels([1, 2, 3, 0], [1, 2, 4, 255]))
})

test('rejects invalid signatures, PNG chunks, filters and RGBA dimensions', () => {
  const data = pixels(0)
  const png = encodePng({ width: 1, height: 1, data })
  assert.throws(() => decodePng(png.subarray(1)), /signature/)
  assert.throws(() => decodePng(png.subarray(0, 7)), /signature/)
  assert.throws(() => decodePng(Buffer.concat([signature, png.subarray(33)])), /start with IHDR/)
  assert.throws(() => decodePng(Buffer.concat([png.subarray(0, 33), png.subarray(-12)])), /IEND/)
  assert.throws(() => decodePng(png.subarray(0, -12)), /Missing.*IEND/)
  assert.throws(() => decodePng(Buffer.concat([png, Buffer.of(0)])), /IEND/)
  const corrupt = Buffer.from(png)
  corrupt[41] ^= 1
  assert.throws(() => decodePng(corrupt), /IDAT CRC/)
  assert.throws(() => decodePng(fixturePng(1, 1, 4, data, [5])), /row filter/)
  assert.throws(() => encodePng({ width: 2, height: 1, data }), /dimensions/)
  assert.throws(() => pixelmatch(data, data, { width: 0, height: 1 }), /dimensions/)
  assert.throws(() => pixelmatch(data, pixels(0, 0), { width: 1, height: 1 }), /img2 length/)
  assert.throws(() => pixelmatch(data, data, { width: 1, height: 1, diffData: pixels(0, 0) }), /diffData length/)
})

test('uses the YIQ tolerance boundary and composites transparent pixels over white', () => {
  const opts = { width: 1, height: 1, includeAA: true }
  assert.equal(pixelmatch(pixels(120), pixels(146), opts).mismatchPixels, 0)
  assert.equal(pixelmatch(pixels(120), pixels(147), opts).mismatchPixels, 1)
  const red = pixels([255, 0, 0, 255])
  const blue = pixels([0, 0, 255, 255])
  const boundary = Math.sqrt((0.5053 * (0.29889531 - 0.11448223) ** 2 +
    0.299 * (0.59597799 + 0.32180189) ** 2 + 0.1957 * (0.21147017 - 0.31114694) ** 2) * 255 ** 2 / 35215)
  assert.equal(pixelmatch(red, blue, { ...opts, threshold: boundary - 1e-10 }).mismatchPixels, 1)
  assert.equal(pixelmatch(red, blue, { ...opts, threshold: boundary + 1e-10 }).mismatchPixels, 0)
  assert.equal(pixelmatch(pixels([0, 1, 2, 0]), pixels(255), { ...opts, threshold: 0 }).mismatchPixels, 0)
})

test('treats a partially shaded edge as antialiasing unless includeAA is enabled', () => {
  const edge = center => pixels(...Array.from({ length: 25 }, (_, i) => i === 12 ? center : i % 5 < 2 ? 0 : 255))
  const diffData = new Uint8Array(100)
  const opts = { width: 5, height: 5, threshold: 0, diffData }
  assert.equal(pixelmatch(edge(100), edge(180), opts).mismatchPixels, 0)
  assert.deepEqual(diffData.subarray(48, 52), pixels([255, 225, 105, 255]))
  assert.equal(pixelmatch(edge(100), edge(180), { ...opts, includeAA: true }).mismatchPixels, 1)
  // A change surrounded by solid color has no lighter and darker neighbors.
  assert.equal(pixelmatch(edge(255), pixels(...Array.from({ length: 25 }, (_, i) => i === 24 || i % 5 < 2 ? 0 : 255)), opts).mismatchPixels, 1)
})

test('clips and unions padded masks, and counts only unmasked differences', () => {
  const maskRects = [
    { x: -2, y: -1.25, width: 2.5, height: 1.5 },
    { x: 3.5, y: 2.5, width: 3, height: 4 },
    { x: 4, y: 3, width: 2, height: 2 },
    { x: 99, y: 99, width: 2, height: 2 },
    { x: 2, y: 2, width: 0, height: 4 },
  ]
  assert.deepEqual(Array.from(rasterizeMaskRects(5, 4, maskRects, 0.5)), [
    1, 0, 0, 0, 0,
    0, 0, 0, 0, 0,
    0, 0, 0, 1, 1,
    0, 0, 0, 1, 1,
  ])
  const result = pixelmatch(pixels(...Array(20).fill(0)), pixels(...Array(20).fill(255)), {
    width: 5, height: 4, maskRects, maskPadding: 0.5,
  })
  assert.deepEqual(result, { totalPixels: 20, comparedPixels: 15, maskedPixels: 5, mismatchPixels: 15, mismatchRatio: 1 })
  assert.equal(pixelmatch(pixels(0), pixels(255), { width: 1, height: 1, maskRects: [{ x: 0, y: 0, width: 1, height: 1 }] }).mismatchRatio, 0)
})

test('writes a decodable PNG with gray matches, cyan masks and magenta mismatches', () => {
  const width = 3
  const height = 1
  const data = new Uint8Array(12)
  const result = pixelmatch(pixels(0, 0, 0), pixels(0, 255, 255), {
    width, height, diffData: data, maskRects: [{ x: 1, y: 0, width: 1, height: 1 }],
  })
  assert.deepEqual(result, { totalPixels: 3, comparedPixels: 2, maskedPixels: 1, mismatchPixels: 1, mismatchRatio: 0.5 })
  assert.deepEqual(decodePng(encodePng({ width, height, data })), {
    width, height, data: pixels(230, [160, 225, 245, 255], [255, 0, 115, 255]),
  })
})
