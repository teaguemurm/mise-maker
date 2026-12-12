import { useCallback, useEffect, useState } from 'react';

export type StudioTheme = 'dark' | 'light';

const STORAGE_KEY = 'mise-maker:theme';
const THEME_EVENT = 'mise-theme-change';

function readTheme(): StudioTheme {
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light') {
    return 'light';
  }
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    if (saved === 'light') return 'light';
  } catch {
    // ignore storage errors
  }
  return 'dark';
}

export function applyStudioTheme(theme: StudioTheme): void {
  if (typeof document !== 'undefined') {
    if (theme === 'light') {
      document.documentElement.dataset.theme = 'light';
    } else {
      delete document.documentElement.dataset.theme;
    }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, theme);
    }
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<StudioTheme>(THEME_EVENT, { detail: theme }));
  }
}

export function useTheme(): {
  theme: StudioTheme;
  isLight: boolean;
  setTheme: (next: StudioTheme) => void;
  toggleTheme: () => void;
} {
  const [theme, setThemeState] = useState<StudioTheme>(() => readTheme());

  useEffect(() => {
    const onThemeChange = (ev: Event) => {
      const detail = (ev as CustomEvent<StudioTheme>).detail;
      if (detail === 'dark' || detail === 'light') {
        setThemeState(detail);
      } else {
        setThemeState(readTheme());
      }
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEY) {
        const next: StudioTheme = ev.newValue === 'light' ? 'light' : 'dark';
        if (next === 'light') document.documentElement.dataset.theme = 'light';
        else delete document.documentElement.dataset.theme;
        setThemeState(next);
      }
    };
    window.addEventListener(THEME_EVENT, onThemeChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(THEME_EVENT, onThemeChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setTheme = useCallback((next: StudioTheme) => {
    setThemeState(next);
    applyStudioTheme(next);
  }, []);

  const toggleTheme = useCallback(() => {
    const next: StudioTheme = readTheme() === 'light' ? 'dark' : 'light';
    setThemeState(next);
    applyStudioTheme(next);
  }, []);

  return {
    theme,
    isLight: theme === 'light',
    setTheme,
    toggleTheme,
  };
}
