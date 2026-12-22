import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { pwnedPasswordCheck } from './breach';

const sha1 = (p: string) => createHash('sha1').update(p).digest('hex').toUpperCase();

describe('pwned password check', () => {
  it('sends only the 5-character hash prefix and finds the suffix in the answer', async () => {
    const hash = sha1('Summer2024!Summer');
    const urls: string[] = [];
    const check = pwnedPasswordCheck({
      fetchImpl: (url) => {
        urls.push(url instanceof Request ? url.url : url.toString());
        return Promise.resolve(new Response(`0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n${hash.slice(5)}:42\r\nABC:0`));
      },
    });
    expect(await check('Summer2024!Summer')).toBe(true);
    expect(urls).toEqual([`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`]);
    expect(urls[0]).not.toContain('Summer');
  });

  it('ignores padding rows (count 0) and fails open when the service is down', async () => {
    const hash = sha1('Padded pass 1!');
    const padded = pwnedPasswordCheck({ fetchImpl: () => Promise.resolve(new Response(`${hash.slice(5)}:0`)) });
    expect(await padded('Padded pass 1!')).toBe(false);
    const errors: unknown[] = [];
    const down = pwnedPasswordCheck({
      fetchImpl: () => Promise.reject(new Error('offline')),
      onError: (e) => errors.push(e),
    });
    expect(await down('anything')).toBe(false);
    expect(errors).toHaveLength(1);
  });
});
