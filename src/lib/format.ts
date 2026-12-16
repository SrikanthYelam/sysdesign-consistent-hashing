import { HASH_SPACE } from '../hashing';

export const hex = (hash: number) => `0x${hash.toString(16).toUpperCase().padStart(8, '0')}`;
export const degrees = (hash: number) => `${((hash / HASH_SPACE) * 360).toFixed(2)}°`;
export const percent = (part: number, total: number, digits = 1) =>
  `${(total === 0 ? 0 : (part / total) * 100).toFixed(digits)}%`;
export const plural = (n: number, noun: string) => `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;
