import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';

const THEME_KEY = 'capacityswap-theme';
const HOME_THEME_KEY = `${THEME_KEY}-home`;
const ThemeContext = createContext(null);

function getThemeScope(pathname) {
  if (pathname === '/') return 'home';
  if (pathname === '/login') return 'login';
  if (pathname === '/register') return 'register';
  return 'app';
}

function getThemeKey(scope) {
  if (scope === 'home') return HOME_THEME_KEY;
  if (scope !== 'app') return `${THEME_KEY}-${scope}`;
  return THEME_KEY;
}

function getDefaultTheme(scope) {
  return scope === 'home' ? 'dark' : 'light';
}

function readTheme(pathname) {
  const scope = getThemeScope(pathname);
  const savedTheme = window.localStorage.getItem(getThemeKey(scope));
  return savedTheme === 'dark' || savedTheme === 'light'
    ? savedTheme
    : getDefaultTheme(scope);
}

export function ThemeProvider({ children }) {
  const { pathname } = useLocation();
  const scope = getThemeScope(pathname);
  const [activeTheme, setActiveTheme] = useState(() => ({
    scope,
    theme: readTheme(pathname),
  }));
  const theme = activeTheme.scope === scope
    ? activeTheme.theme
    : readTheme(pathname);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const toggleTheme = useCallback(() => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    window.localStorage.setItem(getThemeKey(scope), nextTheme);
    setActiveTheme({ scope, theme: nextTheme });
  }, [scope, theme]);

  const value = useMemo(() => ({
    theme,
    toggleTheme,
  }), [theme, toggleTheme]);

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within ThemeProvider');
  }
  return context;
}
