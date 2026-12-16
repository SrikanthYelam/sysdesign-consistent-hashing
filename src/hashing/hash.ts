/**
 * 32-bit hashing for ring positions.
 *
 * MurmurHash3 (x86, 32-bit) is fast, well distributed and has published test
 * vectors, so a backend in another language can reproduce identical positions.
 * It is NOT cryptographic: don't use it where an attacker picks the keys.
 */

/** Size of the hash space: positions are integers in [0, 2^32 - 1]. */
export const HASH_SPACE = 2 ** 32;

const encoder = new TextEncoder();
const rotl = (x: number, r: number) => (x << r) | (x >>> (32 - r));

function mixBlock(k: number): number {
  return Math.imul(rotl(Math.imul(k, 0xcc9e2d51), 15), 0x1b873593);
}

/** MurmurHash3_x86_32 over the UTF-8 bytes of `input`, as an unsigned integer. */
export function murmur3(input: string, seed = 0): number {
  const bytes = encoder.encode(input);
  const tailStart = bytes.length & ~3;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let h = seed;

  for (let i = 0; i < tailStart; i += 4) {
    h ^= mixBlock(view.getInt32(i, true));
    h = (Math.imul(rotl(h, 13), 5) + 0xe6546b64) | 0;
  }

  // 1-3 leftover bytes, little-endian.
  let tail = 0;
  for (let i = bytes.length - 1; i >= tailStart; i--) tail = (tail << 8) | bytes[i]!;
  if (tailStart < bytes.length) h ^= mixBlock(tail);

  // Final avalanche: every input bit affects every output bit.
  h ^= bytes.length;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The hash used for both keys and virtual nodes. Swap it here to experiment. */
export const hashKey = (value: string): number => murmur3(value);
