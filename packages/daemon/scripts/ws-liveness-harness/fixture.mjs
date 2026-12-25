// Deterministic synthetic PNG for the MEDIA and SIM rows. Gradients, blocks and
// seeded noise make JPEG sizes repeatable without shipping a binary fixture.
// usage: node fixture.mjs <out.png> <width> <height> <noiseAmplitude> [seed] [grainPx]
// grainPx > 1 adds block noise of that size at the same amplitude: unlike
// per-pixel noise it survives downscaling, so small ladder rungs stay large
// the way photographic or detailed UI content does.
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const [out, wArg, hArg, ampArg, seedArg, grainArg] = process.argv.slice(2)
const grain = Math.max(1, Math.floor(Number(grainArg) || 1))
const width = Number(wArg), height = Number(hArg), amp = Number(ampArg)
if (!out || !(width > 0) || !(height > 0) || !(amp >= 0)) { console.error('usage: node fixture.mjs <out.png> <w> <h> <noise> [seed]'); process.exit(2) }
let state = (Number(seedArg) || 720) >>> 0
const rand = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296 }

const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

const blocks = Array.from({ length: 24 }, () => ({ x: rand() * width, y: rand() * height, w: 40 + rand() * width / 3, h: 20 + rand() * height / 6, c: [rand() * 255, rand() * 255, rand() * 255] }))
const gw = Math.ceil(width / grain), gh = Math.ceil(height / grain)
const grainField = grain > 1 ? Float32Array.from({ length: gw * gh * 3 }, () => (rand() - 0.5) * amp) : null
const raw = Buffer.alloc((width * 3 + 1) * height)
for (let y = 0; y < height; y++) {
  const row = y * (width * 3 + 1)
  raw[row] = 0
  for (let x = 0; x < width; x++) {
    let r = 255 * x / width, g = 255 * y / height, b = 128 + 127 * Math.sin((x + y) / 97)
    for (const k of blocks) if (x >= k.x && x < k.x + k.w && y >= k.y && y < k.y + k.h) { r = k.c[0]; g = k.c[1]; b = k.c[2] }
    const n = (rand() - 0.5) * amp
    const gi = grainField ? ((Math.floor(y / grain) * gw + Math.floor(x / grain)) * 3) : -1
    const gr = gi >= 0 ? grainField[gi] : 0, gg = gi >= 0 ? grainField[gi + 1] : 0, gb = gi >= 0 ? grainField[gi + 2] : 0
    const i = row + 1 + x * 3
    raw[i] = Math.max(0, Math.min(255, r + n + gr)); raw[i + 1] = Math.max(0, Math.min(255, g + n + gg)); raw[i + 2] = Math.max(0, Math.min(255, b + n + gb))
  }
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
writeFileSync(out, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]))
