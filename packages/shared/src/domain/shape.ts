import { REDACTED } from './redact';

/** JSON type name used for shape comparisons: object, array, string, number, boolean or null. */
export const jsonType = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

/**
 * Differences between an original payload and a replacement, top level only: missing keys, new keys and changed
 * value types. Used to stop a replay from running with a payload the job's code does not expect.
 */
export function shapeMismatches(original: unknown, candidate: unknown): string[] {
  if (jsonType(original) !== jsonType(candidate)) {
    return [`payload is ${jsonType(candidate)}, the original was ${jsonType(original)}`];
  }
  if (jsonType(original) !== 'object') return [];
  const a = original as Record<string, unknown>;
  const b = candidate as Record<string, unknown>;
  const out: string[] = [];
  for (const k of Object.keys(a)) {
    if (!(k in b)) out.push(`missing "${k}"`);
    else if (a[k] !== null && b[k] !== null && jsonType(a[k]) !== jsonType(b[k])) {
      out.push(`"${k}" is ${jsonType(b[k])}, was ${jsonType(a[k])}`);
    }
  }
  for (const k of Object.keys(b)) if (!(k in a)) out.push(`new key "${k}"`);
  return out;
}

/** True if redaction replaced any value, so the stored copy is not the original payload. */
export const containsRedacted = (v: unknown): boolean => JSON.stringify(v ?? null).includes(`"${REDACTED}"`);
