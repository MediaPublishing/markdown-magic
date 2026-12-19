import { describe, expect, it } from 'vitest';
import { Schema } from '@milkdown/kit/prose/model';
import { history, undo } from '@milkdown/kit/prose/history';
import { EditorState } from '@milkdown/kit/prose/state';
import { findDocumentTextMatches, replaceDocumentTextMatches } from '../src/renderer/editor-operations';

const schema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'text*' },
    text: { group: 'inline' },
  },
  marks: {
    strong: {},
  },
});

describe('visual editor text replacement', () => {
  it('finds an ordinary phrase across a formatting boundary', () => {
    const strong = schema.marks.strong.create();
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('Alpha', [strong]),
        schema.text(' and beta'),
      ]),
    ]);

    expect(findDocumentTextMatches(doc, 'alpha and')).toEqual([{ from: 1, to: 10 }]);
  });

  it('preserves marks and groups replace-all into one undo step', () => {
    const strong = schema.marks.strong.create();
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('Alpha', [strong]),
        schema.text(' and '),
        schema.text('Alpha', [strong]),
      ]),
    ]);
    let state = EditorState.create({ doc, schema, plugins: [history()] });
    const matches = findDocumentTextMatches(state.doc, 'alpha');

    state = state.apply(replaceDocumentTextMatches(state.tr, matches, 'Gamma'));

    expect(state.doc.textContent).toBe('Gamma and Gamma');
    expect(state.doc.firstChild?.child(0).marks[0]?.type.name).toBe('strong');
    expect(state.doc.firstChild?.child(2).marks[0]?.type.name).toBe('strong');

    expect(undo(state, (transaction) => { state = state.apply(transaction); })).toBe(true);
    expect(state.doc.textContent).toBe('Alpha and Alpha');
  });
});

it('keeps original offsets across marked text and Unicode case expansion', () => {
  const doc = schema.node('doc', null, [schema.node('paragraph', null, [
    schema.text('İ '), schema.text('Red', [schema.marks.strong.create()]), schema.text(' socks!'),
  ])]);
  const matches = findDocumentTextMatches(doc, 'RED socks');
  expect(matches).toEqual([{ from: 3, to: 12 }]);
  expect(replaceDocumentTextMatches(EditorState.create({ doc }).tr, matches, 'blue').doc.textContent).toBe('İ blue!');
});

it('checks whole words across formatting boundaries and escapes literal queries', () => {
  const doc = schema.node('doc', null, [schema.node('paragraph', null, [
    schema.text('Haus', [schema.marks.strong.create()]), schema.text('tür Haus HAUS a[b].*'),
  ])]);
  expect(findDocumentTextMatches(doc, 'Haus', { wholeWord: true, matchCase: true })).toEqual([{ from: 9, to: 13 }]);
  expect(findDocumentTextMatches(doc, 'a[b].*')).toHaveLength(1);
});
