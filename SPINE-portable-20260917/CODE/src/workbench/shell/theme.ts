import { useCallback, useState } from 'react';

export type ThemeName = 'dark' | 'light';
const STORAGE_KEY = 'spine-studio-theme';

/** Professional dark studio is the default; user preference is remembered per browser. */
export function readTheme(): ThemeName {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyTheme(theme: ThemeName) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

export function useTheme(): [ThemeName, () => void] {
  const [theme, setTheme] = useState<ThemeName>(readTheme);
  const toggle = useCallback(() => {
    setTheme((current) => {
      const next: ThemeName = current === 'dark' ? 'light' : 'dark';
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        /* ignore storage restrictions */
      }
      applyTheme(next);
      return next;
    });
  }, []);
  return [theme, toggle];
}
