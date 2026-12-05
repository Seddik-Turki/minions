// Synthetic visual probe image: a six-digit code drawn in a scaled 5x7 bitmap font on a white canvas.
// visionPng('') returns a blank control with the same dimensions. Pure Node stdlib; nothing is written to
// disk, and the PNG carries only IHDR, IDAT and IEND, so the code exists only as pixels.
import {readJsonPointer} from '../json-pointer.mjs';
import {deflateSync} from 'node:zlib';

// PNG chunk CRC (ISO 3309, reflected polynomial 0xEDB88320). zlib.crc32 only exists from Node 22.2,
// and the package supports Node >=22, so the fixture carries its own table-driven version.
const CRC_TABLE = Array.from({length: 256}, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const GLYPHS = {
  '0': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};

const DIGITS = 6;
const SCALE = 12;                 // each font cell becomes a 12x12 block
const GLYPH_W = 5 * SCALE, GLYPH_H = 7 * SCALE;
const GAP = 3 * SCALE;            // clear space between digits
const MARGIN = 4 * SCALE;
export const WIDTH = 2 * MARGIN + DIGITS * GLYPH_W + (DIGITS - 1) * GAP;
export const HEIGHT = 2 * MARGIN + GLYPH_H;
const PAPER = 255, INK = 24;      // 8-bit grayscale

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

export function visionPng(code) {
  if (typeof code !== 'string' || !(code === '' || /^[0-9]{6}$/.test(code))) {
    throw new TypeError('Expected six decimal digits, or an empty string for the blank control');
  }
  const stride = WIDTH + 1; // one filter byte (0 = none) per scanline
  const raw = Buffer.alloc(stride * HEIGHT, PAPER);
  for (let y = 0; y < HEIGHT; y++) raw[y * stride] = 0;
  [...code].forEach((digit, index) => {
    const left = MARGIN + index * (GLYPH_W + GAP);
    GLYPHS[digit].forEach((row, gy) => {
      for (let gx = 0; gx < 5; gx++) {
        if (row[gx] !== '1') continue;
        for (let dy = 0; dy < SCALE; dy++) {
          const offset = (MARGIN + gy * SCALE + dy) * stride + 1 + left + gx * SCALE;
          raw.fill(INK, offset, offset + SCALE);
        }
      }
    });
  });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 0;  // grayscale
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}


export function scoreVisionPair(answer, expected) {
  if (typeof answer !== 'string') return {format: null, attributionCorrect: null, schemaCorrect: null};
  // Only space, tab, CR and LF may surround a JSON value.
  const text = answer.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  if (!text) return {format: null, attributionCorrect: null, schemaCorrect: null};
  const wrapper = /^(`{3,}|~{3,})(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n(`{3,}|~{3,})$/i.exec(text);
  const fenced = wrapper && wrapper[3].startsWith(wrapper[1]);
  let mapping;
  try {
    mapping = readJsonPointer(fenced ? wrapper[2] : text, '');
  } catch {
    return {format: 'unscorable', attributionCorrect: null, schemaCorrect: null};
  }
  const names = Object.keys(expected);
  const object = mapping !== null && typeof mapping === 'object' && !Array.isArray(mapping) && !JSON.isRawJSON(mapping);
  const schemaCorrect = object && Object.keys(mapping).length === names.length &&
    names.every(name => Object.hasOwn(mapping, name) && typeof mapping[name] === 'string');
  const attributionCorrect = object && names.every(name => {
    if (!Object.hasOwn(mapping, name)) return false;
    const value = mapping[name];
    return (JSON.isRawJSON(value) ? value.rawJSON : value) === expected[name];
  });
  return {format: fenced ? 'fencedJson' : 'rawJson', attributionCorrect, schemaCorrect};
}
