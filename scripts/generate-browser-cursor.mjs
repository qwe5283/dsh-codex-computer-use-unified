import { writeFile } from 'node:fs/promises'
import { crc32, deflateSync } from 'node:zlib'

const width = 46
const height = 48
const stride = width * 4 + 1
const pixels = Buffer.alloc(stride * height)
const outline = [[1.4, 0.9], [31.3, 21.7], [19.9, 23.9], [25.8, 36.2], [18.5, 39.9], [12.3, 27.8], [2.1, 36.1]]
const fill = [[3.6, 4.7], [26.1, 20.6], [16.8, 22.3], [22.9, 35.3], [19.5, 37], [13.1, 24.3], [4.2, 31.6]]

function contains(polygon, x, y) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ax, ay] = polygon[i]
    const [bx, by] = polygon[j]
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside
  }
  return inside
}

const samples = 8
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    let covered = 0
    let ink = 0
    for (let dy = 0; dy < samples; dy++) {
      for (let dx = 0; dx < samples; dx++) {
        const sx = x + (dx + 0.5) / samples
        const sy = y + (dy + 0.5) / samples
        if (contains(outline, sx, sy)) {
          covered++
          if (contains(fill, sx, sy)) ink++
        }
      }
    }
    if (!covered) continue
    const offset = y * stride + 1 + x * 4
    const white = covered - ink
    pixels[offset] = Math.round((white * 255 + ink * 27) / covered)
    pixels[offset + 1] = Math.round((white * 255 + ink * 30) / covered)
    pixels[offset + 2] = Math.round((white * 255 + ink * 37) / covered)
    pixels[offset + 3] = Math.round(255 * covered / (samples * samples))
  }
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const length = Buffer.alloc(4)
  const checksum = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  checksum.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, checksum])
}

const header = Buffer.alloc(13)
header.writeUInt32BE(width, 0)
header.writeUInt32BE(height, 4)
header[8] = 8
header[9] = 6
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(pixels, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
])
await writeFile(new URL('../assets/browser-cursor.png', import.meta.url), png)
