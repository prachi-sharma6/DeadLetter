// No dependencies: the web app imports this directly (`@deadletter/shared/password`) to tick the rules off live.

/** The password rules, in the order the sign-up form lists them. Shared so the form can tick them off live. */
export const PASSWORD_RULES = [
  { id: 'length', label: 'At least 12 characters', test: (p: string) => p.length >= 12 },
  { id: 'upper', label: 'An uppercase letter', test: (p: string) => /\p{Lu}/u.test(p) },
  { id: 'lower', label: 'A lowercase letter', test: (p: string) => /\p{Ll}/u.test(p) },
  { id: 'number', label: 'A number', test: (p: string) => /\p{Nd}/u.test(p) },
  { id: 'symbol', label: 'A symbol (! @ # $ ...)', test: (p: string) => /[^\p{L}\p{Nd}\s]/u.test(p) },
] as const;

/** Each rule with whether the password meets it, for the live checklist under password fields. */
export const passwordChecklist = (password: string) =>
  PASSWORD_RULES.map((r) => ({ id: r.id, label: r.label, met: r.test(password) }));
