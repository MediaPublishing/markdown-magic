import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import type { Transaction } from '@milkdown/kit/prose/state';

import { createTextSearch, type FindOptions, type TextMatch } from './text-search';

export type DocumentTextMatch = TextMatch;

/** Search across marks, but never across inline objects or paragraph boundaries. */
export function findDocumentTextMatches(doc: ProseMirrorNode, query: string, options?: FindOptions): DocumentTextMatch[] {
  if (!query) return [];
  const search = createTextSearch(query, options);
  const matches: DocumentTextMatch[] = [];
  doc.descendants((node, position) => {
    if (!node.isTextblock) return;
    let text = '';
    let start = 0;
    const flush = () => {
      if (!text) return;
      for (const match of search(text, start)) matches.push(match);
      text = '';
    };
    node.forEach((child, offset) => {
      if (!child.isText || !child.text) { flush(); return; }
      if (!text) start = position + 1 + offset;
      text += child.text;
    });
    flush();
    return false;
  });
  return matches;
}

/** Applies all replacements as one transaction, which makes them one undo step. */
export function replaceDocumentTextMatches(
  transaction: Transaction,
  matches: DocumentTextMatch[],
  replacement: string,
): Transaction {
  for (const match of matches.toReversed()) {
    transaction.insertText(replacement, match.from, match.to);
  }
  return transaction;
}
