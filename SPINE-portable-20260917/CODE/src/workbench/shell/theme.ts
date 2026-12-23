import { useCallback, useState } from 'react';

export type ThemeName = 'light' | 'dark';
const STORAGE_KEY = 'spine-theme';

/** Light is the default; the choice is remembered per browser. */
export function readTheme(): ThemeName {
  try { return window.localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
}

export function applyTheme(theme: ThemeName) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

export function useTheme(): [ThemeName, () => void] {
  const [theme, setTheme] = useState<ThemeName>(readTheme);
  const toggle = useCallback(() => {
    setTheme((current) => {
      const next: ThemeName = current === 'light' ? 'dark' : 'light';
      try { window.localStorage.setItem(STORAGE_KEY, next); } catch { /* the choice just won't be remembered */ }
      applyTheme(next);
      return next;
    });
  }, []);
  return [theme, toggle];
}
