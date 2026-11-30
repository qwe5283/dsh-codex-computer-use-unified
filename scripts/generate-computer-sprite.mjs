import { mkdir, writeFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'

const frame = 32
const columns = 90
const width = frame * columns
const height = frame * 2
const stride = width * 4 + 1
const pixels = Buffer.alloc(stride * height, 255)

const smooth = (index, start, end) => {
  const t = Math.max(0, Math.min(1, (index - start) / (end - start)))
  return t * t * (3 - 2 * t)
}
const mix = (from, to, t) => from + (to - from) * t

// Signed distance to the edge of a rounded rectangle, in 16px icon coordinates.
function box(x, y, cx, cy, halfWidth, halfHeight, radius) {
  const dx = Math.abs(x - cx) - halfWidth + radius
  const dy = Math.abs(y - cy) - halfHeight + radius
  return Math.hypot(Math.max(0, dx), Math.max(0, dy)) + Math.min(Math.max(dx, dy), 0) - radius
}

function polygonContains(x, y, points) {
  let inside = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[i]
    const [bx, by] = points[j]
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside
  }
  return inside
}

// The pointer travels across two interaction points, then the second row
// shows an input bar filling and a confirmation flash before returning home.
function drawFrame(row, index) {
  const leftward = smooth(index, 0, 37)
  const rightward = smooth(index, 48, 87)
  const returning = smooth(index, 56, 82)
  const x = row === 0 ? mix(mix(6.9, 4.1, leftward), 9.6, rightward) : mix(9.6, 6.9, returning)
  const y = row === 0 ? mix(mix(5.4, 4.3, leftward), 5.2, rightward) : mix(5.2, 5.4, returning)
  const needle = [[0, 0], [2.25, 1.8], [1.18, 1.86], [1.82, 2.88], [1.18, 3.21], [0.55, 2.15], [0, 2.96]]
  const typing = smooth(index, 5, 39) * (1 - smooth(index, 55, 72))
  const confirmation = smooth(index, 37, 49) * (1 - smooth(index, 49, 66))
  const pulse = row === 0 ? smooth(index, 31, 42) * (1 - smooth(index, 48, 60)) : confirmation
  const pulseX = row === 0 ? 4.25 : 11.8
  const pulseY = row === 0 ? 4.45 : 6.15
  const samples = 4
  for (let py = 0; py < frame; py++) {
    for (let px = 0; px < frame; px++) {
      let coverage = 0
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (px + (sx + 0.5) / samples) / 2
          const v = (py + (sy + 0.5) / samples) / 2
          const outline = Math.abs(box(u, v, 8, 6.75, 5.95, 4.35, 1.7)) <= 0.6
          const stand = box(u, v, 8, 12.4, 0.62, 1.45, 0.25) <= 0
          const foot = box(u, v, 8, 13.85, 2.8, 0.58, 0.58) <= 0
          const cursor = polygonContains(u - x, v - y, needle)
          const ring = Math.abs(Math.hypot(u - pulseX, v - pulseY) - (0.65 + pulse * 0.75)) < 0.25
          const bar = row === 1 && typing > 0 && box(u, v, 4.2 + typing * 1.65, 8.8, typing * 1.65, 0.42, 0.38) <= 0
          coverage += Math.max(outline || stand || foot || cursor ? 1 : 0, ring ? pulse * 0.8 : 0, bar ? typing * 0.85 : 0)
        }
      }
      const offset = (row * frame + py) * stride + 1 + (index * frame + px) * 4
      pixels[offset + 3] = Math.round(255 * coverage / (samples * samples))
    }
  }
}

for (let y = 0; y < height; y++) pixels[y * stride] = 0
for (let i = 0; i < columns; i++) {
  drawFrame(0, i)
  drawFrame(1, i)
}

function chunk(type, data) {
  const name = Buffer.from(type, 'ascii')
  const body = Buffer.concat([name, data])
  let crc = 0xffffffff
  for (const byte of body) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  const length = Buffer.alloc(4)
  const checksum = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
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
const assets = new URL('../assets/', import.meta.url)
await mkdir(assets, { recursive: true })
await writeFile(new URL('computer-sprite.png', assets), png)
