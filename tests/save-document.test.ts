import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registerDocumentIpc } from '../src/main/document-ipc';
import { HistoryStore } from '../src/main/history-store';
import { WorkspaceStore } from '../src/main/workspace-store';
import type { OperationResult, SaveDocumentRequest } from '../src/shared/types';

type DocumentHandler = (event: unknown, request: SaveDocumentRequest) => Promise<OperationResult>;
const { handlers, saveDialog, trash } = vi.hoisted(() => ({
  handlers: new Map<string, DocumentHandler>(),
  saveDialog: vi.fn(),
  trash: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: { on: vi.fn(), handle: (name: string, handler: DocumentHandler) => handlers.set(name, handler) },
  dialog: { showSaveDialog: saveDialog },
  shell: { trashItem: trash },
}));

let root: string;
let source: string;
let destination: string;
const sender = { mainFrame: {} };
const event = { sender, senderFrame: sender.mainFrame };
const save = (operation: SaveDocumentRequest['operation']) =>
  handlers.get('documents:save-as')!(event, { tabId: 'test', sourcePath: source, operation, content: 'local edits' });

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'mm-save-'));
  source = path.join(root, 'opened.md');
  destination = path.join(root, 'target.md');
  await fs.writeFile(source, 'original');
  const mtimeMs = Math.round((await fs.stat(source)).mtimeMs);
  const history = new HistoryStore(path.join(root, 'history'));
  const store = new WorkspaceStore(path.join(root, 'workspace.json'));
  const pass = async (value: string) => value;
  saveDialog.mockResolvedValue({ canceled: false, filePath: destination });
  registerDocumentIpc({
    window: () => ({ webContents: sender }) as unknown as BrowserWindow, userData: root,
    store: () => store, history: () => history, requireDocument: pass, requireExisting: pass,
    allowDirectory: pass, rememberSaved: vi.fn(),
    loadedVersion: () => ({ mtimeMs, hash: createHash('sha256').update('original').digest('hex') }),
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

it('does not trash a file changed outside the editor while choosing the new name', async () => {
  await fs.writeFile(source, 'external');
  expect((await save('move')).ok).toBe(false);
  expect(trash).not.toHaveBeenCalled();
  expect(await fs.readFile(source, 'utf8')).toBe('external');
  await expect(fs.stat(destination)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('keeps a copy available for recovery when the original changed', async () => {
  await fs.writeFile(source, 'external');
  expect((await save('duplicate')).ok).toBe(true);
  expect(await fs.readFile(source, 'utf8')).toBe('external');
  expect(await fs.readFile(destination, 'utf8')).toBe('local edits');
  expect(trash).not.toHaveBeenCalled();
});

it('does not overwrite a non-UTF-8 target or trash its source', async () => {
  const bytes = Buffer.from([0xff, 0xfe, 0x61, 0x00]);
  await fs.writeFile(destination, bytes);
  expect(await save('move')).toMatchObject({ ok: false, error: expect.stringContaining('UTF-8') });
  expect(await fs.readFile(destination)).toEqual(bytes);
  expect(trash).not.toHaveBeenCalled();
});

it('completes an ordinary move after creating a durable copy', async () => {
  expect((await save('move')).ok).toBe(true);
  expect(await fs.readFile(destination, 'utf8')).toBe('local edits');
  expect(trash).toHaveBeenCalledWith(source);
});

it('leaves an edit made during the history transfer in place and reports both files', async () => {
  vi.spyOn(HistoryStore.prototype, 'relocate').mockImplementationOnce(async () => {
    await fs.writeFile(source, 'edited during transfer');
  });
  expect(await save('move')).toMatchObject({ ok: true, originalKept: true });
  expect(await fs.readFile(source, 'utf8')).toBe('edited during transfer');
  expect(await fs.readFile(destination, 'utf8')).toBe('local edits');
  expect(trash).not.toHaveBeenCalled();
});

it('keeps a completed copy when Finder cannot move the original to Trash', async () => {
  trash.mockRejectedValueOnce(new Error('unavailable'));
  expect(await save('move')).toMatchObject({ ok: true, originalKept: true });
  expect(await fs.readFile(destination, 'utf8')).toBe('local edits');
});
