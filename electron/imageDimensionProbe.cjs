/** Header-only image dimensions, checked before any raster decoder allocates pixels. */

const MAX_IMAGE_DIMENSION = 8192;
const MAX_IMAGE_PIXELS = 40_000_000;

function probeImageDimensions(bytes, mime) {
  if (!Buffer.isBuffer(bytes)) return null;
  if (mime === 'image/png') return pngDimensions(bytes);
  if (mime === 'image/jpeg') return jpegDimensions(bytes);
  if (mime === 'image/webp') return webpDimensions(bytes);
  if (mime === 'image/gif') return gifDimensions(bytes);
  if (mime === 'image/bmp') return bmpDimensions(bytes);
  if (mime === 'image/svg+xml') return svgDimensions(bytes);
  return null;
}

function withinImageBounds(dimensions) {
  return (
    dimensions !== null &&
    dimensions.width >= 1 &&
    dimensions.height >= 1 &&
    dimensions.width <= MAX_IMAGE_DIMENSION &&
    dimensions.height <= MAX_IMAGE_DIMENSION &&
    dimensions.width * dimensions.height <= MAX_IMAGE_PIXELS
  );
}

function assertImageDimensions(bytes, mime) {
  const dimensions = probeImageDimensions(bytes, mime);
  if (dimensions === null) throw new Error('The image dimensions could not be verified');
  if (!withinImageBounds(dimensions)) {
    throw new Error('Image dimensions exceed the safe decode limit');
  }
  return dimensions;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngDimensions(bytes) {
  if (
    bytes.length < 33 ||
    !bytes.subarray(0, 8).equals(PNG_SIGNATURE) ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  )
    return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function jpegDimensions(bytes) {
  if (bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset++] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset++];
    if (marker === 0xda || marker === 0xd9) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) return null;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8) return null;
      return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
    }
    offset += length;
  }
  return null;
}

function webpDimensions(bytes) {
  if (bytes.length < 12) return null;
  const end = bytes.readUInt32LE(4) + 8;
  if (end > bytes.length) return null;
  let offset = 12;
  while (offset + 8 <= end) {
    const chunk = bytes.toString('ascii', offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (body + length > end) return null;
    if (chunk === 'VP8X' && length >= 10)
      return {
        width: bytes.readUIntLE(body + 4, 3) + 1,
        height: bytes.readUIntLE(body + 7, 3) + 1,
      };
    if (chunk === 'VP8L' && length >= 5 && bytes[body] === 0x2f) {
      const dimensions = bytes.readUInt32LE(body + 1);
      return { width: (dimensions & 0x3fff) + 1, height: ((dimensions >>> 14) & 0x3fff) + 1 };
    }
    if (
      chunk === 'VP8 ' &&
      length >= 10 &&
      bytes.subarray(body + 3, body + 6).equals(Buffer.from('9d012a', 'hex'))
    )
      return {
        width: bytes.readUInt16LE(body + 6) & 0x3fff,
        height: bytes.readUInt16LE(body + 8) & 0x3fff,
      };
    offset = body + length + (length % 2);
  }
  return null;
}

function gifDimensions(bytes) {
  if (bytes.length < 10 || bytes.toString('ascii', 0, 3) !== 'GIF') return null;
  return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
}

function bmpDimensions(bytes) {
  if (bytes.length < 26 || bytes.toString('ascii', 0, 2) !== 'BM') return null;
  const headerSize = bytes.readUInt32LE(14);
  if (headerSize === 12) {
    return { width: bytes.readUInt16LE(18), height: bytes.readUInt16LE(20) };
  }
  if (headerSize < 40) return null;
  const width = bytes.readInt32LE(18);
  const height = Math.abs(bytes.readInt32LE(22));
  return { width, height };
}

function svgDimensions(bytes) {
  if (bytes.length > 1024 * 1024) return null;
  const text = bytes.toString('utf8', 0, Math.min(bytes.length, 64 * 1024));
  const width = svgLength(text, 'width');
  const height = svgLength(text, 'height');
  if (width !== null && height !== null)
    return { width: Math.ceil(width), height: Math.ceil(height) };
  const match = /\bviewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(text);
  if (!match) return null;
  return { width: Math.ceil(Number(match[1])), height: Math.ceil(Number(match[2])) };
}

function svgLength(text, attribute) {
  const match = new RegExp(`\\b${attribute}\\s*=\\s*["']([\\d.]+)(?:px)?["']`, 'i').exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

module.exports = {
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  assertImageDimensions,
  probeImageDimensions,
  withinImageBounds,
};
