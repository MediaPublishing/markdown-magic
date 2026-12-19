import { parse, postprocess, preprocess } from 'micromark';
import { gfm } from 'micromark-extension-gfm';
import type { DocumentHeading } from './document-editor';

import { isMarkdownDocument, splitFrontmatter } from '../shared/markdown';
export { isMarkdownDocument, splitFrontmatter };

const unsupportedMarkdownPatterns: RegExp[] = [
  /<!--[\s\S]*?-->|<\/?[A-Za-z][A-Za-z0-9:._-]*(?:\s[^>]*|\/?)>/,
  /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/,
  /^\uFEFF?\+\+\+[ \t]*\r?\n[\s\S]*?\r?\n\+\+\+[ \t]*(?:\r?\n|$)/,
  /^(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"][^'"]+['"];?[ \t]*$/m,
  /^\s*<\/?[A-Z][A-Za-z0-9._-]*(?:\s|>|\/)/m,
  /!?\[\[[^\]\n]+\]\]/,
  /^\[\^[^\]\n]+\]:/m,
  /\[\^[^\]\n]+\]/,
  /^\s*\$\$\s*$/m,
  /\$[^\n$]+\$/,
  /^\s*:{2,}[A-Za-z{]/m,
  /(?:\{\{|\{%)[\s\S]*?(?:\}\}|%\})/,
  /\{(?:#[-\w]+|\.[-\w]+)(?:\s+[-\w]+=[^}]+)?\}/,
];

export function hasUnsupportedMarkdown(markdown: string): boolean {
  return unsupportedMarkdownPatterns.some((pattern) => pattern.test(markdown));
}

export function shouldUseSourceEditor(content: string, documentPath?: string): boolean {
  return !isMarkdownDocument(documentPath) || hasUnsupportedMarkdown(splitFrontmatter(content).body);
}

export { findTextMatches, type TextMatch } from './text-search';

export type SourceHeading = DocumentHeading & { from: number; to: number };

// Use the same parser as the read-only preview. YAML headers, indented
// examples, long fences and HTML blocks must never appear in the outline.
export function getSourceHeadings(markdown: string): SourceHeading[] {
  const source = splitFrontmatter(markdown).body.replace(/^\uFEFF/, '');
  const offset = markdown.length - source.length;
  const headings: SourceHeading[] = [];
  let heading: SourceHeading | undefined;
  const events = postprocess(parse({ extensions: [gfm()] }).document().write(preprocess()(source, undefined, true)));
  for (const [kind, token] of events) {
    const from = offset + token.start.offset;
    const to = offset + token.end.offset;
    if (token.type === 'atxHeading' || token.type === 'setextHeading') {
      if (kind === 'enter') heading = { from, to, text: '', level: 0 };
      else {
        if (heading?.text && heading.level) headings.push(heading);
        heading = undefined;
      }
    } else if (kind === 'enter' && heading) {
      if (token.type === 'atxHeadingSequence' && !heading.level) heading.level = to - from;
      if (token.type === 'setextHeadingLineSequence') heading.level = markdown[from] === '=' ? 1 : 2;
      if (token.type === 'atxHeadingText' || token.type === 'setextHeadingText') {
        heading.text = markdown.slice(from, to).trim().replace(/\s+/g, ' ');
        if (token.type === 'setextHeadingText') heading.to = to;
      }
    }
  }
  return headings;
}
