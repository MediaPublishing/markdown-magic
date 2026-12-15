// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const { version } = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8'));
const release = 'https://github.com/MediaPublishing/markdown-magic/releases';

it.each([
  ['index.html', 'de', 'Dein Markdown-Editor.', 'https://markdown-magic.pages.dev/'],
  ['en/index.html', 'en', 'Your Markdown editor.', 'https://markdown-magic.pages.dev/en/'],
])('serves %s with localized content and metadata before JavaScript', (file, language, heading, canonical) => {
  const document = new DOMParser().parseFromString(readFileSync(path.resolve('site', file), 'utf8'), 'text/html');
  expect(document.documentElement.lang).toBe(language);
  expect(document.querySelector('h1')?.textContent).toContain(heading);
  expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(canonical);
  expect(document.querySelector('meta[property="og:title"]')?.getAttribute('content')).toContain(language === 'en' ? 'your Markdown editor' : 'dein Markdown-Editor');
  expect(document.querySelector('meta[property="og:description"]')?.getAttribute('content')).toContain(language === 'en' ? 'Share your work' : 'Gib deine Arbeit');
  const downloads = [...document.querySelectorAll('a[href$=".dmg"]')];
  expect(downloads).toHaveLength(3);
  for (const link of downloads) expect(link.getAttribute('href')).toBe(`${release}/download/v${version}/Markdown-Magic-${version}-arm64.dmg`);
  expect(document.querySelector('a[href*="/releases/tag/"]')?.getAttribute('href')).toBe(`${release}/tag/v${version}`);
  const preview = document.querySelector('#files img')?.getAttribute('src');
  expect(preview).toBe(`/assets/screenshots/preview-${language}.png`);
  expect(readFileSync(path.resolve('site' + preview)).length).toBeGreaterThan(0);
  expect(document.querySelector('#files h2')?.textContent).toContain('PDF');
  for (const image of document.images) expect(image.alt || image.closest('.brand')).toBeTruthy();
});
