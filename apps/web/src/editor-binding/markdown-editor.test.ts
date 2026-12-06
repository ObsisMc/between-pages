import { afterEach, describe, expect, it } from 'vitest';
import { TextSelection } from 'prosemirror-state';
import { createMarkdownEditor, type MarkdownEditor } from './markdown-editor.ts';
import { posOf } from './schema.ts';

let editor: MarkdownEditor | undefined;
afterEach(() => {
  editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
});

function setup(value = '', maxLength = 200) {
  const place = document.createElement('div');
  document.body.append(place);
  const values: string[] = [];
  editor = createMarkdownEditor(place, {
    value,
    onChange: (text) => values.push(text),
    label: '备注',
    maxLength,
    placeholder: '写点什么',
  });
  const { view } = editor;
  return {
    view,
    values,
    value: () => values.at(-1) ?? value,
    select(from: number, to = from) {
      const { doc } = view.state;
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(doc, posOf(doc, from), posOf(doc, to))),
      );
    },
    type(content: string) {
      for (const char of content) view.dispatch(view.state.tr.insertText(char));
    },
    press(key: string, init: KeyboardEventInit = {}) {
      view.dom.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
      );
    },
    paste(content: string) {
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { getData: () => content } });
      view.dom.dispatchEvent(event);
    },
  };
}

describe('createMarkdownEditor', () => {
  it('[adr:markdown-formatting#2] keeps the value as the Markdown typed: Enter continues a list, shortcuts add and take away markers', () => {
    const field = setup();
    field.type('- 围巾');
    field.press('Enter');
    field.type('手套');
    expect(field.value()).toBe('- 围巾\n- 手套');
    expect(field.view.dom.querySelectorAll('.editor-line')).toHaveLength(2);

    field.select(7, 9);
    field.press('b', { ctrlKey: true });
    expect(field.value()).toBe('- 围巾\n- **手套**');
    field.press('b', { ctrlKey: true });
    expect(field.value()).toBe('- 围巾\n- 手套');

    // An empty item ends the list, and Shift+Enter is a plain line break.
    field.select(9);
    field.press('Enter');
    field.press('Enter');
    field.type('尺码');
    field.press('Enter', { shiftKey: true });
    field.type('M');
    expect(field.value()).toBe('- 围巾\n- 手套\n尺码\nM');
  });

  it('[adr:markdown-formatting#13] joins and splits lines as one line break, undoes across them, and pastes clipboard text as typed', () => {
    const field = setup('第一行\n第二行');
    field.select(4);
    field.press('Backspace');
    expect(field.value()).toBe('第一行第二行');
    expect(field.view.dom.querySelectorAll('.editor-line')).toHaveLength(1);
    field.press('z', { ctrlKey: true });
    expect(field.value()).toBe('第一行\n第二行');
    field.press('z', { ctrlKey: true, shiftKey: true });
    expect(field.value()).toBe('第一行第二行');

    field.select(3);
    field.paste('甲  \r\n乙\u0007');
    expect(field.value()).toBe('第一行甲\n乙第二行');
  });

  it('stops at the field’s cap as an input does, cutting a paste to what fits', () => {
    const field = setup('一二三', 5);
    field.select(3);
    field.paste('四五六');
    expect(field.value()).toBe('一二三四五');
    field.type('七');
    expect(field.value()).toBe('一二三四五');
  });

  it('shows the placeholder only while empty, and takes a new value from outside', () => {
    const field = setup();
    expect(field.view.dom.dataset.placeholder).toBe('写点什么');
    expect(field.view.dom.hasAttribute('data-empty')).toBe(true);
    editor!.setText('**新**的');
    expect(field.view.dom.hasAttribute('data-empty')).toBe(false);
    expect(field.view.dom.textContent).toBe('**新**的');
    // Not focused: the markers are hidden.
    expect(field.view.dom.querySelectorAll('.md-hidden')).toHaveLength(2);
  });
});
