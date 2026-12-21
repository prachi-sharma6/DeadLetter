import { useSyncExternalStore } from 'react';

export type ThemeChoice = 'light' | 'dark' | 'system';
const KEY = 'dl-theme';
const media = () => window.matchMedia('(prefers-color-scheme: dark)');

function read(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'dark' || v === 'system' ? v : 'light';
  } catch {
    return 'light'; // storage blocked (private mode): the default light theme
  }
}

function apply(choice: ThemeChoice) {
  const dark = choice === 'dark' || (choice === 'system' && media().matches);
  document.documentElement.classList.toggle('dark', dark);
}

const subscribers = new Set<() => void>();

/** Call once before rendering, so the first paint already has the right theme. */
export function initTheme() {
  apply(read());
  media().addEventListener('change', () => {
    if (read() === 'system') apply('system');
  });
}

export function setTheme(choice: ThemeChoice) {
  try {
    if (choice === 'light') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // not persisted; still applied for this visit
  }
  apply(choice);
  for (const s of subscribers) s();
}

export function useTheme(): ThemeChoice {
  return useSyncExternalStore(
    (cb) => {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
    read,
    () => 'light',
  );
}
