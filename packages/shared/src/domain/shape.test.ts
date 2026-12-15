import { describe, expect, it } from 'vitest';
import { containsRedacted, jsonType, shapeMismatches } from './shape';

describe('shapeMismatches', () => {
  it('accepts the same keys and value types', () => {
    expect(shapeMismatches({ to: 'a', n: 1, tags: [] }, { to: 'b', n: 2, tags: ['x'] })).toEqual([]);
    expect(shapeMismatches('a', 'b')).toEqual([]);
    expect(shapeMismatches({ a: null }, { a: 3 })).toEqual([]); // null matches anything
  });
  it('reports missing, new and retyped keys', () => {
    expect(shapeMismatches({ to: 'a', n: 1 }, { n: '1', cc: 'x' })).toEqual([
      'missing "to"',
      '"n" is string, was number',
      'new key "cc"',
    ]);
  });
  it('reports a different top-level type', () => {
    expect(shapeMismatches({ a: 1 }, [1])).toEqual(['payload is array, the original was object']);
  });
});

describe('helpers', () => {
  it('names JSON types and detects redaction', () => {
    expect([null, [], {}, 'x', 1, true].map(jsonType)).toEqual([
      'null',
      'array',
      'object',
      'string',
      'number',
      'boolean',
    ]);
    expect(containsRedacted({ a: { password: '[REDACTED]' } })).toBe(true);
    expect(containsRedacted({ a: 'REDACTED' })).toBe(false);
    expect(containsRedacted(undefined)).toBe(false);
  });
});
