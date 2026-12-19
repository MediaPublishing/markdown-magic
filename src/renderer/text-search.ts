export type TextMatch = { from: number; to: number };
export type FindOptions = { matchCase?: boolean; wholeWord?: boolean };

// Match on the original string. Lowercasing a copy can change its UTF-16
// length (e.g. İ), shifting all subsequent selections and replacements.
export function createTextSearch(query: string, options: FindOptions = {}) {
  const literal = query.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  const word = String.raw`[\p{L}\p{N}\p{M}\p{Pc}]`;
  const pattern = options.wholeWord ? '(?<!' + word + ')' + literal + '(?!' + word + ')' : literal;
  const regex = query ? new RegExp(pattern, options.matchCase ? 'gu' : 'giu') : null;
  return (text: string, offset = 0): TextMatch[] => {
    if (!regex) return [];
    const matches: TextMatch[] = [];
    for (const match of text.matchAll(regex)) {
      const from = offset + match.index;
      matches.push({ from, to: from + match[0].length });
    }
    return matches;
  };
}

export function findTextMatches(text: string, query: string, options?: FindOptions): TextMatch[] {
  return createTextSearch(query, options)(text);
}

// Incremental search should stay on a match as the user finishes typing.
// Previous includes a match ending exactly where the current one starts.
export function nextMatchIndex(
  matches: TextMatch[], start: number, end: number, backwards: boolean, refining: boolean,
): number {
  const index = backwards
    ? matches.findLastIndex(match => match.to <= start)
    : matches.findIndex(match => match.from >= (refining ? start : end));
  return index >= 0 ? index : backwards ? matches.length - 1 : 0;
}

export function replaceTextMatches(text: string, matches: TextMatch[], replacement: string): string {
  // One pass even for thousands of hits. Keep dollar signs literal.
  const parts: string[] = [];
  let offset = 0;
  for (const match of matches) {
    parts.push(text.slice(offset, match.from), replacement);
    offset = match.to;
  }
  parts.push(text.slice(offset));
  return parts.join('');
}
