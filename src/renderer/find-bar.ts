import type { DocumentEditor } from './document-editor';
import { translate, type Locale, type TranslationKey } from './i18n';
import matchCaseIcon from 'lucide-static/icons/case-sensitive.svg?raw';
import wholeWordIcon from 'lucide-static/icons/whole-word.svg?raw';
import previousIcon from 'lucide-static/icons/arrow-up.svg?raw';
import nextIcon from 'lucide-static/icons/arrow-down.svg?raw';
import closeIcon from 'lucide-static/icons/x.svg?raw';

// Each bar belongs to a single editor. The owner removes it on a tab or mode
// change so a pending replacement can never target a different document.
export function createFindBar(editor: DocumentEditor, locale: Locale): HTMLElement {
  const t = (key: TranslationKey) => translate(locale, key);
  const bar = document.createElement('div');
  bar.className = 'find-bar';
  bar.setAttribute('role', 'search');
  bar.setAttribute('aria-label', t('findDocument'));
  const iconButton = (name: string, label: TranslationKey, svg: string) =>
    `<button type="button" class="icon-action" data-find-${name} title="${t(label)}" aria-label="${t(label)}">${svg}</button>`;
  bar.innerHTML = `
    <div class="find-group">
      <input type="search" data-testid="find-input" aria-label="${t('findDocument')}" placeholder="${t('findDocument')}">
      ${iconButton('case', 'matchCase', matchCaseIcon)}
      ${iconButton('word', 'wholeWord', wholeWordIcon)}
      <span class="find-count" role="status" aria-atomic="true"></span>
      ${iconButton('previous', 'findPrevious', previousIcon)}
      ${iconButton('next', 'findNext', nextIcon)}
    </div>
    <div class="find-group">
      <input data-testid="replace-input" aria-label="${t('replaceWith')}" placeholder="${t('replaceWith')}">
      <button type="button" class="ghost-action" data-action="replace-one">${t('replace')}</button>
      <button type="button" class="ghost-action" data-action="replace-all">${t('replaceAll')}</button>
      ${iconButton('close', 'close', closeIcon)}
    </div>`;
  const input = bar.querySelector<HTMLInputElement>('[data-testid="find-input"]')!;
  const replacement = bar.querySelector<HTMLInputElement>('[data-testid="replace-input"]')!;
  const counter = bar.querySelector<HTMLElement>('.find-count')!;
  const caseButton = bar.querySelector<HTMLButtonElement>('[data-find-case]')!;
  const wordButton = bar.querySelector<HTMLButtonElement>('[data-find-word]')!;
  const options = () => ({
    matchCase: caseButton.getAttribute('aria-pressed') === 'true',
    wholeWord: wordButton.getAttribute('aria-pressed') === 'true',
  });
  const find = (backwards = false, refining = false) => {
    const result = editor.find?.(input.value, backwards, options(), refining);
    counter.textContent = input.value && result ? `${result.index} / ${result.count}` : '';
  };
  const replace = (all: boolean) => {
    if (!input.value) return;
    editor.replace?.(input.value, replacement.value, all, options());
    find();
  };
  const close = () => { bar.remove(); editor.focus?.(); };

  for (const button of [caseButton, wordButton]) {
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => {
      button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
      find(false, true);
    });
  }
  input.addEventListener('input', () => find(false, true));
  bar.querySelector('[data-find-close]')!.addEventListener('click', close);
  bar.querySelector('[data-find-previous]')!.addEventListener('click', () => find(true));
  bar.querySelector('[data-find-next]')!.addEventListener('click', () => find());
  bar.querySelector('[data-action="replace-one"]')!.addEventListener('click', () => replace(false));
  bar.querySelector('[data-action="replace-all"]')!.addEventListener('click', () => replace(true));
  bar.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    if (event.target === replacement && !event.shiftKey) replace(false);
    else find(event.shiftKey);
  });
  return bar;
}
