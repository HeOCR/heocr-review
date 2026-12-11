const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

function chunk(type: string, data: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(data.length + 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  bytes.set(encoder.encode(type), 4);
  bytes.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < bytes.length - 4; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]!) & 255]!;
  view.setUint32(bytes.length - 4, crc ^ 0xffffffff);
  return bytes;
}

/** A grayscale PNG with native 2-bit samples (0 background, 1 extra, 2 missing). No resampling or color conversion. */
export async function paintPng(width: number, height: number, mask: Uint8Array): Promise<ArrayBuffer> {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 2;
  // Each scanline has a zero filter byte, followed by four pixels per byte, most significant first.
  const stride = 1 + Math.ceil(width / 4);
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * stride + 1 + (x >> 2);
      raw[at] = raw[at]! | (mask[y * width + x]! << (6 - 2 * (x & 3)));
    }
  }
  const compressed = await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer();
  const chunks = [SIGNATURE, chunk("IHDR", header), chunk("IDAT", new Uint8Array(compressed)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(chunks.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of chunks) { out.set(part, offset); offset += part.length; }
  return out.buffer;
}
