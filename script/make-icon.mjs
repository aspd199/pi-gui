// 三色方笔 π 图标（32bpp DIB，超采样，无外部依赖）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SIZES = [16, 32, 48, 64, 128, 256];
const SS = 4;

const BACKDROP = [0xeb, 0xe7, 0xe4];
const CORAL = [0xf0, 0x90, 0x82];
const BLUE = [0x4d, 0x9a, 0xbf];
const YELLOW = [0xf1, 0xbe, 0x58];

const SCALE = 1.36;
const CX = 0.5;
const CY = 0.5175;

function grow([x0, y0, x1, y1]) {
  return [
    CX + (x0 - CX) * SCALE,
    0.5 + (y0 - CY) * SCALE,
    CX + (x1 - CX) * SCALE,
    0.5 + (y1 - CY) * SCALE,
  ];
}

const RECTS = [
  { color: CORAL, rect: grow([0.185, 0.3, 0.815, 0.415]) },
  { color: BLUE, rect: grow([0.29, 0.415, 0.42, 0.735]) },
  { color: YELLOW, rect: grow([0.58, 0.415, 0.71, 0.665]) },
  { color: YELLOW, rect: grow([0.58, 0.665, 0.765, 0.735]) },
];

function insideRect(x, y, [x0, y0, x1, y1]) {
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

function sampleAt(x, y) {
  for (const item of RECTS) if (insideRect(x, y, item.rect)) return item.color;
  if (x >= 0 && x <= 1 && y >= 0 && y <= 1) return BACKDROP;
  return null;
}

function render(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const andStride = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(andStride * size);
  const step = 1 / (size * SS);
  const crisp = size <= 32;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let hits = 0;
      let transparent = 0;
      const votes = new Map();
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const px = (x * SS + sx + 0.5) * step;
          const py = (y * SS + sy + 0.5) * step;
          const color = sampleAt(px, py);
          if (!color) {
            transparent += 1;
            continue;
          }
          r += color[0];
          g += color[1];
          b += color[2];
          hits += 1;
          if (crisp) {
            const key = color.join(',');
            votes.set(key, (votes.get(key) ?? 0) + 1);
          }
        }
      }
      const total = SS * SS;
      const i = (y * size + x) * 4;
      if (crisp) {
        let winner = null;
        let best = 0;
        for (const [key, count] of votes) {
          if (count > best) {
            best = count;
            winner = key;
          }
        }
        if (winner && best >= transparent) {
          const [cr, cg, cb] = winner.split(',').map(Number);
          pixels[i] = cb;
          pixels[i + 1] = cg;
          pixels[i + 2] = cr;
          pixels[i + 3] = 255;
        } else {
          const rowOffset = (size - 1 - y) * andStride;
          mask[rowOffset + (x >> 3)] |= 0x80 >> (x & 7);
        }
        continue;
      }
      if (hits > 0) {
        pixels[i] = Math.round(b / hits);
        pixels[i + 1] = Math.round(g / hits);
        pixels[i + 2] = Math.round(r / hits);
        pixels[i + 3] = Math.round((hits / total) * 255);
      }
      if (hits === 0) {
        const rowOffset = (size - 1 - y) * andStride;
        mask[rowOffset + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return { pixels, mask, andStride };
}

function dib(size) {
  const { pixels, mask, andStride } = render(size);
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const xorSize = size * size * 4;
  const andSize = andStride * size;
  header.writeUInt32LE(xorSize + andSize, 20);

  const flipped = Buffer.alloc(xorSize);
  for (let y = 0; y < size; y += 1) {
    pixels.copy(flipped, y * size * 4, (size - 1 - y) * size * 4, (size - y) * size * 4);
  }
  return Buffer.concat([header, flipped, mask]);
}

function writeIco(file, sizes) {
  const images = sizes.map((size) => ({ size, data: dib(size) }));
  const dir = Buffer.alloc(6 + images.length * 16);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(images.length, 4);

  let offset = dir.length;
  images.forEach((image, index) => {
    const base = 6 + index * 16;
    dir.writeUInt8(image.size >= 256 ? 0 : image.size, base);
    dir.writeUInt8(image.size >= 256 ? 0 : image.size, base + 1);
    dir.writeUInt8(0, base + 2);
    dir.writeUInt8(0, base + 3);
    dir.writeUInt16LE(1, base + 4);
    dir.writeUInt16LE(32, base + 6);
    dir.writeUInt32LE(image.data.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += image.data.length;
  });

  fs.writeFileSync(file, Buffer.concat([dir, ...images.map((i) => i.data)]));
}

function writeBmp(file, size) {
  const { pixels } = render(size);
  const header = Buffer.alloc(14);
  const info = Buffer.alloc(40);
  const xorSize = size * size * 4;
  header.write('BM', 0);
  header.writeUInt32LE(14 + 40 + xorSize, 2);
  header.writeUInt32LE(14 + 40, 10);
  info.writeUInt32LE(40, 0);
  info.writeInt32LE(size, 4);
  info.writeInt32LE(size, 8);
  info.writeUInt16LE(1, 12);
  info.writeUInt16LE(32, 14);
  info.writeUInt32LE(xorSize, 20);

  const flipped = Buffer.alloc(xorSize);
  for (let y = 0; y < size; y += 1) {
    pixels.copy(flipped, y * size * 4, (size - 1 - y) * size * 4, (size - y) * size * 4);
  }
  fs.writeFileSync(file, Buffer.concat([header, info, flipped]));
}

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'src-tauri', 'icons');
fs.mkdirSync(outDir, { recursive: true });

const icoFile = path.join(outDir, 'icon.ico');
writeIco(icoFile, SIZES);
console.log('written ' + icoFile + ' ' + fs.statSync(icoFile).size + ' bytes');

const previewDir = path.join(os.tmpdir(), '_pi-gui');
fs.mkdirSync(previewDir, { recursive: true });
const previewFile = path.join(previewDir, 'icon-preview.bmp');
writeBmp(previewFile, 256);
console.log('preview ' + previewFile);
