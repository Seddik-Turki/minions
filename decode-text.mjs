import {createReadStream} from 'node:fs';
import {Readable} from 'node:stream';

function textDecoder(bytes) {
  const bom = bytes.length >= 2 ? bytes.readUInt16BE(0) : 0;
  const encoding = bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding);
}

export function decodeText(bytes) {
  return textDecoder(bytes).decode(bytes);
}

export function createTextReadStream(file) {
  async function* chunks() {
    let decoder;
    let prefix = Buffer.alloc(0);
    for await (let bytes of createReadStream(file)) {
      if (!decoder) {
        if (prefix.length) bytes = Buffer.concat([prefix, bytes]);
        if (bytes.length < 2) {
          prefix = bytes;
          continue;
        }
        decoder = textDecoder(bytes);
      }
      yield decoder.decode(bytes, {stream: true});
    }
    yield decoder ? decoder.decode() : decodeText(prefix);
  }
  return Readable.from(chunks(), {objectMode: false});
}
