import { spawn } from 'node:child_process';
import { once } from 'node:events';

// Chrome and its extensions need desktop services, not the server's model keys,
// vault sessions or worker configuration.
export function browserEnv(source = process.env) {
  const names = ['HOME','USER','LOGNAME','PATH','TMPDIR','TEMP','TMP','LANG','TZ',
    'DISPLAY','WAYLAND_DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','XDG_RUNTIME_DIR',
    'XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME','XDG_CURRENT_DESKTOP',
    'SYSTEMROOT','USERPROFILE','LOCALAPPDATA','APPDATA'];
  return Object.fromEntries(names.filter(key => source[key]).map(key => [key, source[key]]));
}

export function desktopAvailable() {
  return process.platform !== 'linux' || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

// A regular sandboxed browser, with no Playwright connection or debugging port.
// Only the profile and a static, local welcome page are passed to the process.
export async function openSetup(executable, profile) {
  const welcome = new URL('../docs/browser-setup.html', import.meta.url);
  const child = spawn(executable, [
    '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
    '--disable-background-mode', '--new-window', welcome.href
  ], { env: browserEnv(), stdio: 'ignore' });
  await once(child, 'spawn');
  return child;
}
