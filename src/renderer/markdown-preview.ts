import { micromark } from 'micromark';
import { gfm, gfmHtml } from 'micromark-extension-gfm';
import { splitFrontmatter } from '../shared/markdown';
import { resolveDocumentImageUrl } from './local-media';
import type { Locale } from './i18n';

// One-way presentation only. HTML stays escaped. Never parse this back into the editor.
export function markdownPreview(markdown: string, locale: Locale): string {
  const { body } = splitFrontmatter(markdown);
  return micromark(body, {
    extensions: [gfm()],
    htmlExtensions: [gfmHtml(locale === 'de' ? { label: 'Fußnoten', backLabel: 'Zurück zum Verweis' } : {})],
    allowDangerousHtml: false,
    allowDangerousProtocol: false,
  });
}

// HTML blocks escaped by micromark can be bare text between paragraphs.
// Give these nodes a box so pagination includes them just like other blocks.
export function presentationHtml(html: string, path: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const child of Array.from(template.content.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) {
      const pre = document.createElement('pre');
      pre.textContent = child.textContent;
      child.replaceWith(pre);
    }
  }
  for (const image of template.content.querySelectorAll('img[src]')) {
    const src = image.getAttribute('src')!;
    const url = resolveDocumentImageUrl(src, path);
    if (url) image.setAttribute('src', url);
    else if (!src.startsWith('file:') && !src.startsWith('data:image/')) {
      image.replaceWith(document.createTextNode(image.getAttribute('alt') || ''));
    }
  }
  return template.innerHTML;
}
