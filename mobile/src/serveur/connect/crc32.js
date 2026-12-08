// crc32() de PHP (CRC-32 IEEE 802.3), sur le texte encodé en UTF-8.
const TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; TABLE[n] = c >>> 0; }
export function crc32(texte) {
  const o = typeof texte === 'string' ? new TextEncoder().encode(texte) : texte;
  let c = 0xFFFFFFFF;
  for (let i = 0; i < o.length; i++) c = TABLE[(c ^ o[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
