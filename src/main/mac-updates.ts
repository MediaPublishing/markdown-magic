import type { AutoUpdater, MenuItemConstructorOptions, MessageBoxOptions } from 'electron';
import { nativeText as t } from './native-language';

const feed = 'https://markdown-magic.pages.dev/updates/mac-arm64/releases.json';
const interval = 24 * 60 * 60 * 1000;
type Options = {
  updater: AutoUpdater;
  supported: boolean;
  version: string;
  message: (options: MessageBoxOptions) => Promise<number>;
  savePreference: (enabled: boolean) => Promise<void>;
  refreshMenu: () => void;
  requestClose: () => void;
  restartFailed: () => void;
  openReleases: () => void;
};

export function macUpdates(options: Options) {
  const { updater, message } = options;
  let automatic = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let state: 'idle' | 'checking' | 'downloading' | 'ready' = 'idle';
  let foreground = false;
  let prompting = false;
  let restartRequested = false;
  let nextVersion = '';
  let installing = false;

  function schedule(delay: number) {
    clearTimeout(timer);
    if (!automatic || !options.supported) return;
    timer = setTimeout(() => { check(false); schedule(interval); }, delay);
    timer.unref();
  }

  async function reportProblem() {
    const result = await message({
      type: 'warning',
      message: t('Update nicht möglich', 'Unable to update'),
      detail: t('Prüfe deine Internetverbindung und öffne Markdown Magic aus dem Ordner „Programme“. Du kannst auch die signierte Version von GitHub laden.',
        'Check your connection and open Markdown Magic from Applications. You can also download the signed version from GitHub.'),
      buttons: [t('Schließen', 'Close'), t('Downloads öffnen', 'Open downloads')], cancelId: 0,
    });
    if (result === 1) options.openReleases();
  }

  async function offerRestart() {
    if (prompting || restartRequested || installing) return;
    prompting = true;
    try {
      const result = await message({
        type: 'info',
        message: t(`Markdown Magic${nextVersion} ist bereit.`, `Markdown Magic${nextVersion} is ready.`),
        detail: t('Du kannst weiterschreiben. Das Update wird beim nächsten Beenden installiert. Beim Neustart sichert die App zuerst deine Änderungen.',
          'Keep writing and the update will install when you quit. Restarting saves your changes first.'),
        buttons: [t('Jetzt neu starten', 'Restart now'), t('Später', 'Later')], defaultId: 1, cancelId: 1,
      });
      if (result === 0 && state === 'ready') {
        restartRequested = true;
        options.requestClose();
      }
    } finally { prompting = false; }
  }

  function failed() {
    if (installing) options.restartFailed();
    installing = false;
    const notify = foreground || state === 'ready';
    state = 'idle';
    foreground = false;
    restartRequested = false;
    options.refreshMenu();
    if (notify) void reportProblem();
  }

  function check(manual: boolean) {
    if (!options.supported) {
      if (manual) void reportProblem();
      return;
    }
    if (state === 'ready') { if (manual) void offerRestart(); return; }
    foreground ||= manual;
    if (state !== 'idle') return;
    state = 'checking';
    options.refreshMenu();
    try {
      updater.setFeedURL({ url: feed, serverType: 'json', headers: { 'Cache-Control': 'no-cache' } });
      if (state === 'checking') updater.checkForUpdates();
    } catch { failed(); }
  }

  updater.on('error', failed);
  updater.on('update-available', () => { state = 'downloading'; options.refreshMenu(); });
  updater.on('update-not-available', () => {
    state = 'idle';
    options.refreshMenu();
    if (foreground) void message({
      type: 'info', message: t('Du bist auf dem neuesten Stand.', 'You’re up to date.'),
      detail: 'Markdown Magic ' + options.version,
    });
    foreground = false;
  });
  updater.on('update-downloaded', (_event, _notes, name) => {
    state = 'ready';
    nextVersion = /^\d+\.\d+\.\d+$/.test(name) ? ' ' + name : '';
    options.refreshMenu();
    void offerRestart();
  });

  async function setAutomatic(enabled: boolean) {
    try {
      await options.savePreference(enabled);
      automatic = enabled;
      schedule(interval);
      if (enabled) check(true);
    } catch {
      await message({ type: 'warning', message: t('Die Einstellung konnte nicht gespeichert werden.', 'Could not save the preference.') });
    } finally { options.refreshMenu(); }
  }

  return {
    start(enabled: boolean) { automatic = enabled; schedule(30_000); },
    cancelRestart() { restartRequested = false; },
    installAfterSave() {
      if (!restartRequested || state !== 'ready') return false;
      restartRequested = false;
      installing = true;
      try { updater.quitAndInstall(); } catch { failed(); }
      return true;
    },
    checkItem(): MenuItemConstructorOptions {
      const label = {
        idle: t('Nach Updates suchen…', 'Check for Updates…'),
        checking: t('Suche nach Updates…', 'Checking for Updates…'),
        downloading: t('Update wird geladen…', 'Downloading Update…'),
        ready: t('Update installieren…', 'Install Update…'),
      }[state];
      return { label, enabled: state === 'idle' || state === 'ready' || !foreground, click: () => check(true) };
    },
    automaticItem(): MenuItemConstructorOptions {
      return {
        type: 'checkbox', checked: automatic, enabled: options.supported,
        label: t('Updates automatisch laden', 'Automatically Download Updates'),
        click: (item) => { void setAutomatic(item.checked); },
      };
    },
  };
}
