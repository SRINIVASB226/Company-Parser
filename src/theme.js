export const THEMES = { system: 'Match system', light: 'Light', dark: 'Dark' };
export const getTheme = () => { try { const t = localStorage.getItem('theme'); return THEMES[t] ? t : 'system'; } catch { return 'system'; } };
export function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('theme', t); } catch { /* private window */ }
}
setTheme(getTheme());
