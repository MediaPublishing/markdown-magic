// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createFindBar } from '../src/renderer/find-bar';
import { createDocumentEditor } from '../src/renderer/document-editor';

afterEach(() => document.body.replaceChildren());

async function openSearch(locale: 'de' | 'en') {
  const editor = await createDocumentEditor(document.body, 'İ ROT rot rotbrot rot.\r\n', vi.fn(), '/notes/plain.txt');
  const bar = createFindBar(editor, locale);
  document.body.prepend(bar);
  const input = bar.querySelector<HTMLInputElement>('[type=search]')!;
  const replacement = bar.querySelector<HTMLInputElement>('[data-testid=replace-input]')!;
  const result = bar.querySelector('[role=status]')!;
  const source = document.querySelector('textarea')!;
  input.focus();
  input.value = 'rot';
  input.dispatchEvent(new Event('input'));
  return { editor, bar, input, replacement, result, source };
}

it('navigates in both directions, refines and replaces only the requested words as a single undo step', async () => {
  const { editor, bar, input, replacement, result, source } = await openSearch('de');
  expect(result.textContent).toBe('1 / 5');
  const word = bar.querySelector<HTMLButtonElement>('[data-find-word]')!;
  expect(word.getAttribute('aria-label')).toBe('Nur ganze Wörter');
  word.click();
  expect(word.getAttribute('aria-pressed')).toBe('true');
  expect(result.textContent).toBe('1 / 3');
  bar.querySelector<HTMLButtonElement>('[data-find-case]')!.click();
  expect(result.textContent).toBe('1 / 2');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
  expect(result.textContent).toBe('2 / 2');
  expect(source.selectionStart).toBe(18);
  bar.querySelector<HTMLButtonElement>('[data-find-next]')!.click();
  expect(result.textContent).toBe('1 / 2');
  replacement.value = 'blau';
  bar.querySelector<HTMLButtonElement>('[data-action=replace-all]')!.click();
  expect(editor.getMarkdown()).toBe('İ ROT blau rotbrot blau.\r\n');
  expect(result.textContent).toBe('0 / 0');
  source.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }));
  expect(editor.getMarkdown()).toBe('İ ROT rot rotbrot rot.\r\n');
  await editor.destroy();
});

it('respects composition, permits a literal replacement from the keyboard and restores focus on Escape', async () => {
  const { editor, bar, replacement, source } = await openSearch('en');
  expect(bar.querySelector('[data-find-previous]')?.getAttribute('aria-label')).toBe('Previous match');
  replacement.focus();
  replacement.value = '$1';
  replacement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
  expect(editor.getMarkdown()).toBe('İ ROT rot rotbrot rot.\r\n');
  replacement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(editor.getMarkdown()).toBe('İ $1 rot rotbrot rot.\r\n');
  replacement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(bar.isConnected).toBe(false);
  expect(document.activeElement).toBe(source);
  await editor.destroy();
});
