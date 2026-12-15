// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { markdownPreview, presentationHtml } from '../src/renderer/markdown-preview';

it('renders localized footnotes and escapes inline HTML', () => {
  const source = '# Test\n\nText[^one]\n\n<span>Example</span>\n\n[^one]: More information.';
  const result = markdownPreview(source, 'de');
  expect(result).toContain('Fußnoten');
  expect(result).toContain('More information.');
  expect(result).toContain('&lt;span&gt;Example&lt;/span&gt;');
  expect(result).not.toContain('<span>');
  expect(markdownPreview(source, 'en')).toContain('Footnotes');
});

it('keeps escaped block text on the page and resolves only local image files', () => {
  const source = '<div>Example</div>\n\n![Local](photo.png) and ![Remote](https://example.org/image.png)';
  const html = presentationHtml(markdownPreview(source, 'en'), '/Example folder/Test.md');
  const page = document.createElement('template');
  page.innerHTML = html;
  expect(page.content.querySelector('pre')?.textContent?.trim()).toBe('<div>Example</div>');
  expect(page.content.querySelectorAll('img')).toHaveLength(1);
  expect(page.content.querySelector('img')?.src).toBe('file:///Example%20folder/photo.png');
  expect(page.content.textContent).toContain('Remote');
});
