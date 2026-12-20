import { EventEmitter } from 'node:events';
import type { AutoUpdater, MenuItemConstructorOptions, MessageBoxOptions } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { macUpdates } from '../src/main/mac-updates';

function click(item: MenuItemConstructorOptions, checked = false) {
  if (item.enabled === false) throw Error('Disabled');
  item.click!({ checked } as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
}
function setup(supported = true) {
  const updater = Object.assign(new EventEmitter(), {
    setFeedURL: vi.fn(), checkForUpdates: vi.fn(), quitAndInstall: vi.fn(),
  });
  const message = vi.fn(async (_options: MessageBoxOptions) => 1);
  const requestClose = vi.fn();
  const restartFailed = vi.fn();
  const savePreference = vi.fn(async (_value: boolean) => {});
  const openReleases = vi.fn();
  const updates = macUpdates({
    supported, version: '1.0.0', updater: updater as unknown as AutoUpdater,
    message, savePreference, restartFailed, refreshMenu: vi.fn(), requestClose, openReleases,
  });
  return { updater, updates, message, requestClose, restartFailed, savePreference, openReleases };
}

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

it('keeps automatic downloads off until opted in and stops future checks when disabled', async () => {
  vi.useFakeTimers();
  const { updates, updater, savePreference, message } = setup();
  updates.start(false);
  await vi.advanceTimersByTimeAsync(86_400_000);
  expect(updater.checkForUpdates).not.toHaveBeenCalled();
  click(updates.automaticItem(), true);
  await vi.advanceTimersByTimeAsync(1);
  expect(savePreference).toHaveBeenCalledWith(true);
  expect(updates.automaticItem().checked).toBe(true);
  expect(updater.setFeedURL).toHaveBeenCalledWith(expect.objectContaining({
    url: 'https://markdown-magic.pages.dev/updates/mac-arm64/releases.json', serverType: 'json',
  }));
  updater.emit('update-not-available');
  expect(message).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(86_400_000);
  updater.emit('error', new Error('offline'));
  expect(message).toHaveBeenCalledOnce();
  click(updates.automaticItem(), false);
  await vi.advanceTimersByTimeAsync(2 * 86_400_000);
  expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  expect(savePreference).toHaveBeenLastCalledWith(false);
});

it('shares the startup download with a manual check and offers a retry after failure', async () => {
  vi.useFakeTimers();
  const { updates, updater, message } = setup();
  updates.start(true);
  await vi.advanceTimersByTimeAsync(30_000);
  updater.emit('update-available');
  click(updates.checkItem());
  expect(updates.checkItem().enabled).toBe(false);
  expect(updater.checkForUpdates).toHaveBeenCalledOnce();
  updater.emit('error', new Error('signature rejected'));
  expect(message).toHaveBeenCalledOnce();
  expect(updates.installAfterSave()).toBe(false);
  click(updates.checkItem());
  expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
});

it('defers installation, respects a failed save and restarts only after a successful retry', async () => {
  const { updates, updater, requestClose, message } = setup();
  click(updates.checkItem());
  updater.emit('update-downloaded', {}, '', '1.0.1');
  await Promise.resolve();
  expect(requestClose).not.toHaveBeenCalled();
  expect(message.mock.calls[0]?.[0].message).toContain('1.0.1');
  message.mockResolvedValue(0);
  click(updates.checkItem());
  await Promise.resolve();
  expect(requestClose).toHaveBeenCalledOnce();
  updates.cancelRestart();
  expect(updates.installAfterSave()).toBe(false);
  click(updates.checkItem());
  await Promise.resolve();
  expect(updater.quitAndInstall).not.toHaveBeenCalled();
  expect(updates.installAfterSave()).toBe(true);
  expect(updates.installAfterSave()).toBe(false);
  expect(updater.quitAndInstall).toHaveBeenCalledOnce();
  expect(updater.checkForUpdates).toHaveBeenCalledOnce();
});

it('keeps development builds offline and offers the release page for manual installation', () => {
  const { updates, updater, message } = setup(false);
  updates.start(true);
  expect(updates.automaticItem().enabled).toBe(false);
  click(updates.checkItem());
  expect(message).toHaveBeenCalledOnce();
  expect(updater.setFeedURL).not.toHaveBeenCalled();
});

it('restores normal close handling when macOS cannot restart', async () => {
  const { updates, updater, message, restartFailed } = setup();
  message.mockResolvedValue(0);
  click(updates.checkItem());
  updater.emit('update-downloaded', {}, '', '1.0.1');
  await Promise.resolve();
  updater.quitAndInstall.mockImplementation(() => { throw Error('restart failed'); });
  expect(updates.installAfterSave()).toBe(true);
  expect(restartFailed).toHaveBeenCalledOnce();
  expect(updates.installAfterSave()).toBe(false);
});

it('does not enable downloads if the preference could not be saved', async () => {
  const { updates, updater, savePreference, message } = setup();
  savePreference.mockRejectedValue(new Error('disk full'));
  click(updates.automaticItem(), true);
  await vi.waitFor(() => expect(message).toHaveBeenCalledOnce());
  expect(updates.automaticItem().checked).toBe(false);
  expect(updater.checkForUpdates).not.toHaveBeenCalled();
});
