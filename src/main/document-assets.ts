import { parse, postprocess, preprocess } from 'micromark';
import { decodeString } from 'micromark-util-decode-string';
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { isMarkdownDocument, splitFrontmatter } from '../shared/markdown';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.heic', '.tiff', '.bmp']);
export async function storeImage(documentPath: string, bytes: Uint8Array, extension: string): Promise<string> {
  if (!IMAGE_EXTENSIONS.has(extension.toLowerCase()) || bytes.length === 0 || bytes.length > 25_000_000) throw new Error('Ungültiges Bild (maximal 25 MB).');
  const assetDirectory = path.join(path.dirname(documentPath), `${path.basename(documentPath)}.assets`);
  await fs.mkdir(assetDirectory, { recursive: true });
  if ((await fs.lstat(assetDirectory)).isSymbolicLink()) throw new Error('Unsicherer Bildordner.');
  const filename = `${createHash('sha256').update(bytes).digest('hex').slice(0, 20)}${extension.toLowerCase()}`;
  const destination = path.join(assetDirectory, filename);
  // Exclusive creation also prevents symlink replacement.
  await fs.writeFile(destination, bytes, { flag: 'wx', mode: 0o600 }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
  if ((await fs.lstat(destination)).isSymbolicLink()) throw new Error('Unsicherer Bildpfad.');
  const existing = await fs.readFile(destination);
  if (!existing.equals(Buffer.from(bytes))) throw new Error('Der Bildname ist bereits belegt.');
  return path.relative(path.dirname(documentPath), destination).split(path.sep).map(encodeURIComponent).join('/');
}

type ImageReference = { start: number; end: number; value: string };

// Use source spans to leave alt text, quotes, whitespace and examples untouched.
function* htmlImages(html: string, offset = 0): Generator<ImageReference> {
  const fragment = parseFragment(html, { sourceCodeLocationInfo: true });
  const pending: DefaultTreeAdapterTypes.ChildNode[] = [...fragment.childNodes].reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (!('tagName' in node)) continue;
    for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]!);
    if (node.tagName !== 'img') continue;
    const src = node.attrs.find(attr => attr.name === 'src');
    const location = node.sourceCodeLocation?.attrs?.src;
    if (!src?.value || !location) continue;
    const attribute = html.slice(location.startOffset, location.endOffset);
    const opening = attribute.match(/^src\s*=\s*(["']?)/i);
    if (!opening) continue;
    yield { start: offset + location.startOffset + opening[0].length,
      end: offset + location.endOffset - opening[1]!.length, value: src.value };
  }
}

function* markdownImages(content: string): Generator<ImageReference> {
  const { body } = splitFrontmatter(content);
  // The tokenizer discards a leading BOM before computing offsets.
  const text = body.replace(/^\uFEFF/, '');
  const offset = content.length - text.length;
  const events = postprocess(parse().document().write(preprocess()(text, undefined, true)));
  let imageDepth = 0;
  for (const [kind, token] of events) {
    if (token.type === 'image') imageDepth += kind === 'enter' ? 1 : -1;
    if (kind !== 'enter') continue;
    const start = offset + token.start.offset;
    const end = offset + token.end.offset;
    if ((imageDepth && token.type === 'resourceDestinationString') || token.type === 'definitionDestinationString') {
      yield { start, end, value: decodeString(content.slice(start, end)) };
    } else if (token.type === 'htmlText' || token.type === 'htmlFlow') {
      yield* htmlImages(content.slice(start, end), start);
    }
  }
}

async function rewriteImages(content: string, references: Iterable<ImageReference>, resolve: (value: string) => Promise<string | undefined>) {
  const replacements = new Map<string, string | undefined>();
  const parts: string[] = [];
  let position = 0;
  for (const { start, end, value } of Array.from(references).sort((a, b) => a.start - b.start)) {
    if (!replacements.has(value)) replacements.set(value, await resolve(value));
    const replacement = replacements.get(value);
    if (!replacement) continue;
    parts.push(content.slice(position, start), replacement);
    position = end;
  }
  return parts.join('') + content.slice(position);
}

export async function relocateImages(content: string, source: string, destination: string, allow: (path: string) => Promise<string>): Promise<string> {
  if (path.dirname(source) === path.dirname(destination) || !/(?:!\[|<img\b|\]:)/i.test(content)) return content;
  const isHtml = /\.html?$/i.test(source);
  if (!isHtml && (!path.extname(source) || !isMarkdownDocument(source))) return content;
  return rewriteImages(content, isHtml ? htmlImages(content) : markdownImages(content), async value => {
    if (/^(?!file:)(?:[a-z][\w+.-]*:|#|\/\/)/i.test(value)) return;
    const suffix = value.match(/[?#].*$/)?.[0] ?? '';
    if (/["'<>\s]/.test(suffix)) return;
    let decoded: string;
    try { decoded = /^file:/i.test(value) ? fileURLToPath(value) : decodeURIComponent(value.slice(0, value.length - suffix.length)); }
    catch { return; }
    if (!IMAGE_EXTENSIONS.has(path.extname(decoded).toLowerCase())) return;
    const original = await allow(path.resolve(path.dirname(source), decoded));
    if ((await fs.stat(original)).size > 25_000_000) throw new Error('Ungültiges Bild (maximal 25 MB).');
    return (await storeImage(destination, await fs.readFile(original), path.extname(original))) + suffix;
  });
}

export async function embedPrintImages(html: string, allow: (path: string) => Promise<string>): Promise<string> {
  return rewriteImages(html, htmlImages(html), async value => {
    if (!value.startsWith('file:')) return;
    const safe = await allow(fileURLToPath(value));
    const extension = path.extname(safe).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(extension) || (await fs.stat(safe)).size > 25_000_000) throw new Error('Das Druckbild ist ungültig.');
    const mime = extension === '.jpg' || extension === '.jpeg' ? 'image/jpeg' : `image/${extension.slice(1)}`;
    return `data:${mime};base64,${(await fs.readFile(safe)).toString('base64')}`;
  });
}
