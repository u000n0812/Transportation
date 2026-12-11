import { randomBytes } from 'node:crypto';
import { seoulDate } from './clock';

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function shortCode(prefix: string, len = 5): string {
  const bytes = randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[bytes[i]! % ALPHABET.length];
  return `${prefix}-${seoulDate().replace(/-/g, '').slice(2)}-${s}`;
}
