// The device's packed 48-byte record; layout shared with firmware/onyx_logger/storage.h.
export const SIZE = 48, MAGIC = 0xA6;
export const GAP = 253, CLOCK = 254;

export function crc16(b, n) {
  let c = 0xFFFF;
  for (let i = 0; i < n; i++) {
    c ^= b[i] << 8;
    for (let k = 0; k < 8; k++) c = (c & 0x8000 ? c << 1 ^ 0x1021 : c << 1) & 0xFFFF;
  }
  return c;
}
// Returns null for a record that was damaged, for example by a power cut while writing.
export function decode(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, SIZE);
  if (v.getUint8(0) !== MAGIC || v.getUint16(46, true) !== crc16(bytes, 46)) return null;
  const wave = new Int16Array(15);
  for (let i = 0; i < 15; i++) wave[i] = v.getInt16(16 + i * 2, true);
  return { state: v.getUint8(1), flags: v.getUint8(2), posture: v.getUint8(3), t: v.getUint32(4, true), motion: v.getUint16(8, true),
    resp: v.getUint16(10, true), snore: v.getUint16(12, true), sound: v.getUint8(14), batt: v.getUint8(15) * 20, wave,
    number: v.getUint32(16, true) };
}
export function encode(r, bytes = new Uint8Array(SIZE)) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, SIZE);
  v.setUint8(0, MAGIC); v.setUint8(1, r.state); v.setUint8(2, r.flags ?? 0); v.setUint8(3, r.posture ?? 0); v.setUint32(4, r.t, true);
  v.setUint16(8, r.motion ?? 0, true); v.setUint16(10, r.resp ?? 0, true); v.setUint16(12, r.snore ?? 0, true);
  v.setUint8(14, r.sound ?? 0); v.setUint8(15, Math.round((r.batt ?? 0) / 20));
  if (r.wave) for (let i = 0; i < 15; i++) v.setInt16(16 + i * 2, r.wave[i], true);
  if (r.number != null) v.setUint32(16, r.number, true);
  v.setUint16(46, crc16(bytes, 46), true);
  return bytes;
}
export const fromBase64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
export const toBase64 = b => btoa(String.fromCharCode(...b));
