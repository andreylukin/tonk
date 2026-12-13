// Restore the browser preference before the stylesheet paints.
function applyTheme(light) {
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  document.querySelector('meta[name="theme-color"]').content = light ? '#fafbf8' : '#191b1a';
}
applyTheme(localStorage.getItem('tonk.theme') === 'light');
document.addEventListener('DOMContentLoaded', () => {
  const toggle = document.getElementById('theme-toggle');
  const sync = () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    toggle.setAttribute('aria-pressed', String(dark));
    toggle.textContent = dark ? 'Dark mode ✓' : 'Dark mode';
  };
  sync();
  toggle.addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'dark');
    localStorage.setItem('tonk.theme', document.documentElement.dataset.theme);
    sync();
  });
});
