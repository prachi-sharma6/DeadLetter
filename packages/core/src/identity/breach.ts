import { createHash } from 'node:crypto';

/**
 * "Has this password appeared in a data breach?" via Have I Been Pwned's Pwned Passwords range API, using
 * k-anonymity: only the first 5 hex characters of the password's SHA-1 leave the server, never the password or its
 * full hash. Padding is requested so the response size does not hint at the answer.
 *
 * Fails open: if the service is slow or down, sign-up and password changes still work (the other rules still apply).
 */
export function pwnedPasswordCheck(
  opts: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    onError?: (err: unknown) => void;
  } = {},
): (password: string) => Promise<boolean> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 2500;
  return async (password) => {
    const sha1 = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
    const prefix = sha1.slice(0, 5);
    const suffix = sha1.slice(5);
    try {
      const res = await fetchImpl(`https://api.pwnedpasswords.com/range/${prefix}`, {
        headers: { 'add-padding': 'true', 'user-agent': 'DeadLetter-password-check' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`pwned passwords answered ${res.status}`);
      const body = await res.text();
      for (const line of body.split('\n')) {
        const [hashSuffix, count] = line.trim().split(':');
        if (hashSuffix === suffix && Number(count) > 0) return true; // padding rows have a count of 0
      }
      return false;
    } catch (err) {
      opts.onError?.(err);
      return false;
    }
  };
}
