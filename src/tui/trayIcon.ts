import { deflateSync } from 'node:zlib';

type Rgba = [number, number, number, number];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function renderUrlScannerPixels(size: number): Uint8Array {
  const pixels = new Uint8Array(size * size * 4);
  const bg: Rgba = [20, 36, 35, 255]; // Deep slate-teal #142423
  const bgBorder: Rgba = [20, 184, 166, 96];
  const teal: Rgba = [20, 184, 166, 255]; // #14B8A6
  const white: Rgba = [237, 237, 237, 235]; // #EDEDED

  const setPixel = (x: number, y: number, color: Rgba) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const idx = (y * size + x) * 4;
    pixels[idx] = color[0];
    pixels[idx + 1] = color[1];
    pixels[idx + 2] = color[2];
    pixels[idx + 3] = color[3];
  };

  const radius = size * 0.24;
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const half = size / 2 - 1;

  // Rounded-square tile background
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.max(Math.abs(x - cx) - (half - radius), 0);
      const dy = Math.max(Math.abs(y - cy) - (half - radius), 0);
      const dist = Math.hypot(dx, dy);
      if (dist <= radius) {
        if (dist >= radius - 1.2) {
          setPixel(x, y, bgBorder);
        } else {
          setPixel(x, y, bg);
        }
      }
    }
  }

  // Normalized 24x24 coordinate drawing helper
  const s = (v: number) => (v / 24) * size;
  const stroke = Math.max(1.5, size / 14);
  const drawRect = (x1: number, y1: number, x2: number, y2: number, color: Rgba) => {
    const ix1 = Math.floor(s(x1));
    const iy1 = Math.floor(s(y1));
    const ix2 = Math.ceil(s(x2));
    const iy2 = Math.ceil(s(y2));
    for (let y = iy1; y <= iy2; y++) {
      for (let x = ix1; x <= ix2; x++) {
        setPixel(x, y, color);
      }
    }
  };

  // Four scanner corner brackets
  const arm = 4.6;
  const t = 1.9;
  const pad = 4.2;
  // Top-left
  drawRect(pad, pad, pad + arm, pad + t, teal);
  drawRect(pad, pad, pad + t, pad + arm, teal);
  // Top-right
  drawRect(24 - pad - arm, pad, 24 - pad, pad + t, teal);
  drawRect(24 - pad - t, pad, 24 - pad, pad + arm, teal);
  // Bottom-left
  drawRect(pad, 24 - pad - t, pad + arm, 24 - pad, teal);
  drawRect(pad, 24 - pad - arm, pad + t, 24 - pad, teal);
  // Bottom-right
  drawRect(24 - pad - arm, 24 - pad - t, 24 - pad, 24 - pad, teal);
  drawRect(24 - pad - t, 24 - pad - arm, 24 - pad, 24 - pad, teal);

  // Center globe ring
  const ringR = s(4.2);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x - cx, y - cy);
      if (Math.abs(dist - ringR) <= stroke * 0.48) {
        setPixel(x, y, white);
      }
    }
  }

  // Active horizontal scan beam + center node dot
  drawRect(5.2, 11.1, 18.8, 12.9, teal);
  const dotR = s(1.7);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - cx, y - cy) <= dotR) {
        setPixel(x, y, teal);
      }
    }
  }

  return pixels;
}

function buildPngBase64(size = 64): string {
  const rgba = renderUrlScannerPixels(size);
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    Buffer.from(rgba.buffer, y * stride, stride).copy(raw, rowStart + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const compressed = deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

function buildIcoBase64(size = 32): string {
  const rgba = renderUrlScannerPixels(size);
  const pixelBytes = size * size * 4;
  const andMaskRowBytes = Math.ceil(size / 32) * 4;
  const andMaskBytes = andMaskRowBytes * size;
  const imageSize = 40 + pixelBytes + andMaskBytes;

  const out = Buffer.alloc(6 + 16 + imageSize);
  // ICONDIR
  out.writeUInt16LE(0, 0);
  out.writeUInt16LE(1, 2); // 1 = icon
  out.writeUInt16LE(1, 4); // 1 image

  // ICONDIRENTRY
  out[6] = size === 256 ? 0 : size;
  out[7] = size === 256 ? 0 : size;
  out[8] = 0;
  out[9] = 0;
  out.writeUInt16LE(1, 10);
  out.writeUInt16LE(32, 12);
  out.writeUInt32LE(imageSize, 14);
  out.writeUInt32LE(22, 18);

  // BITMAPINFOHEADER (height is 2x for XOR + AND mask)
  const bmpOffset = 22;
  out.writeUInt32LE(40, bmpOffset);
  out.writeInt32LE(size, bmpOffset + 4);
  out.writeInt32LE(size * 2, bmpOffset + 8);
  out.writeUInt16LE(1, bmpOffset + 12);
  out.writeUInt16LE(32, bmpOffset + 14);
  out.writeUInt32LE(0, bmpOffset + 16);
  out.writeUInt32LE(pixelBytes + andMaskBytes, bmpOffset + 20);

  // Bottom-up BGRA pixel rows
  let dst = bmpOffset + 40;
  for (let y = size - 1; y >= 0; y--) {
    for (let x = 0; x < size; x++) {
      const src = (y * size + x) * 4;
      out[dst++] = rgba[src + 2]!; // B
      out[dst++] = rgba[src + 1]!; // G
      out[dst++] = rgba[src]!; // R
      out[dst++] = rgba[src + 3]!; // A
    }
  }

  return out.toString('base64');
}

export const TRAY_ICON_PNG_BASE64 = buildPngBase64(64);
export const TRAY_ICON_ICO_BASE64 = buildIcoBase64(32);

export function getTrayIconForPlatform(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? TRAY_ICON_ICO_BASE64 : TRAY_ICON_PNG_BASE64;
}
