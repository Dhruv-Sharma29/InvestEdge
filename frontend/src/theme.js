// Theme: 'system' follows the OS setting; 'light' and 'dark' pin it. The choice lives in localStorage and
// resolves to data-theme on <html>, which styles.css reads. Set in main.jsx before the first render.
const KEY = 'ie-theme'
const media = matchMedia('(prefers-color-scheme: dark)')

export function savedTheme() {
  try { return localStorage.getItem(KEY) ?? 'system' } catch { return 'system' }
}

export function applyTheme(choice) {
  const dark = choice === 'dark' || (choice === 'system' && media.matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0f1522' : '#f7f8fa')
}

export function setTheme(choice) {
  try { localStorage.setItem(KEY, choice) } catch { /* private mode: applies for this page only */ }
  applyTheme(choice)
}

media.addEventListener('change', () => applyTheme(savedTheme()))
