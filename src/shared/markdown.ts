const markdownExtensions = new Set(['md', 'markdown', 'mdown', 'mkd']);

function pathExtension(documentPath?: string): string | null {
  if (!documentPath) return null;
  const name = documentPath.replaceAll('\\', '/').split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : null;
}

export function splitFrontmatter(markdown: string): { prefix: string; body: string } {
  const match = markdown.match(/^\uFEFF?(---|\+\+\+)[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*(?:\r?\n|$)/);
  return match && /^\s*[A-Za-z_][\w.-]*\s*[:=]/m.test(match[2] ?? '')
    ? { prefix: match[0], body: markdown.slice(match[0].length) }
    : { prefix: '', body: markdown };
}

export function isMarkdownDocument(documentPath?: string): boolean {
  const extension = pathExtension(documentPath);
  return extension === null || markdownExtensions.has(extension);
}
