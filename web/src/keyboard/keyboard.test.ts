import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '../i18n/translate';
import {
  adoptStyle,
  deleteBackward,
  insertText,
  isTextField,
  KEYBOARD_HEIGHT,
  keyboardHeight,
  keyLabel,
  start
} from './keyboard';

// jsdom has no editing commands. Chromium does, and then the fallback that sets the value is not used.
function mockEditing(isSupported: boolean) {
  const canRunCommand = vi.fn(() => isSupported);
  Object.defineProperty(document, 'execCommand', { value: canRunCommand, configurable: true, writable: true });
  return canRunCommand;
}

// The keyboard's host is the last element of the page once it has shown.
function host(): HTMLElement {
  return document.documentElement.lastElementChild as HTMLElement;
}

function board(): HTMLElement {
  const found = host().shadowRoot?.querySelector<HTMLElement>('.board');
  if (!found) throw new Error('no keyboard');
  return found;
}

function isShown(): boolean {
  return host().style.display !== 'none';
}

function tap(label: string): void {
  const key = [...board().querySelectorAll('button')].find(
    button => button.textContent === label || button.getAttribute('aria-label') === label
  );
  if (!key) throw new Error(`no key ${label}`);
  key.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
}

function input(type = 'text'): HTMLInputElement {
  const field = document.createElement('input');
  field.type = type;
  document.body.append(field);
  return field;
}

describe('isTextField', () => {
  it('accepts text fields and text areas', () => {
    expect(isTextField(input('email'))).toBe(true);
    expect(isTextField(input('password'))).toBe(true);
    expect(isTextField(document.createElement('textarea'))).toBe(true);
  });

  it('rejects other elements and fields that cannot be typed in', () => {
    expect(isTextField(null)).toBe(false);
    expect(isTextField(document.createElement('button'))).toBe(false);
    expect(isTextField(input('checkbox'))).toBe(false);
    const disabled = input();
    disabled.disabled = true;
    expect(isTextField(disabled)).toBe(false);
    const readOnly = input();
    readOnly.readOnly = true;
    expect(isTextField(readOnly)).toBe(false);
  });
});

describe('keyLabel', () => {
  it('shows capitals while shifted', () => {
    expect(keyLabel({ kind: 'char', text: 'q' }, false)).toBe('q');
    expect(keyLabel({ kind: 'char', text: 'q' }, true)).toBe('Q');
    expect(keyLabel({ kind: 'page', page: 'symbols', label: '?123' }, true)).toBe('?123');
  });
});

describe('typing', () => {
  beforeEach(() => {
    mockEditing(false);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it('inserts at the caret and tells the page', () => {
    const field = input();
    field.value = 'ac';
    field.setSelectionRange(1, 1);
    const onInput = vi.fn();
    field.addEventListener('input', onInput);
    insertText(field, 'b');
    expect(field.value).toBe('abc');
    expect(field.selectionStart).toBe(2);
    expect(onInput).toHaveBeenCalledOnce();
  });

  it('uses the editing command when the browser has it', () => {
    const canRunCommand = mockEditing(true);
    const field = input();
    insertText(field, 'x');
    expect(canRunCommand).toHaveBeenCalledWith('insertText', false, 'x');
    expect(field.value).toBe('');
  });

  it('deletes the character before the caret, or the selection', () => {
    const field = input();
    field.value = 'abcd';
    field.setSelectionRange(2, 2);
    deleteBackward(field);
    expect(field.value).toBe('acd');
    field.setSelectionRange(1, 3);
    deleteBackward(field);
    expect(field.value).toBe('a');
    field.setSelectionRange(0, 0);
    deleteBackward(field);
    expect(field.value).toBe('a');
  });
});

describe('start', () => {
  let stop: () => void;
  const scrollIntoView = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    mockEditing(false);
    Element.prototype.scrollIntoView = scrollIntoView;
    stop = start(document);
  });

  afterEach(() => {
    stop();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it('shows while a text field has focus and makes room for itself', () => {
    const field = input('email');
    field.focus();
    expect(isShown()).toBe(true);
    expect(document.body).toHaveStyle({ paddingBottom: `${KEYBOARD_HEIGHT}px` });
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe(`${KEYBOARD_HEIGHT}px`);
    expect(scrollIntoView).toHaveBeenCalled();

    field.blur();
    vi.runAllTimers();
    expect(isShown()).toBe(false);
    expect(document.body).not.toHaveStyle({ paddingBottom: `${KEYBOARD_HEIGHT}px` });
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('');
  });

  it('types letters, a capital after Shift, symbols and spaces', () => {
    const field = input();
    field.focus();
    tap('Shift');
    tap('H');
    tap('i');
    tap('space');
    tap('?123');
    tap('1');
    tap('#+=');
    tap('%');
    tap('ABC');
    tap('@');
    tap('Delete');
    expect(field.value).toBe('Hi 1%');
    expect(field).toHaveFocus();
  });

  it('stays up when focus moves to another field', () => {
    const first = input();
    const second = input('password');
    first.focus();
    second.focus();
    vi.runAllTimers();
    expect(isShown()).toBe(true);
    tap('k');
    expect(second.value).toBe('k');
  });

  it('hides on Done', () => {
    const field = input();
    field.focus();
    tap('Done');
    expect(isShown()).toBe(false);
    expect(field).not.toHaveFocus();
  });

  it('keeps a row of digits above the letters and the symbols when asked to', () => {
    stop();
    stop = start(document, { hasNumberRow: true });
    const field = input('password');
    field.focus();
    expect(board().querySelectorAll('.row')).toHaveLength(5);
    expect(keyboardHeight(4)).toBe(KEYBOARD_HEIGHT);
    expect(document.body).toHaveStyle({ paddingBottom: `${keyboardHeight(5)}px` });
    tap('7');
    tap('a');
    tap('#+=');
    tap('3');
    tap('~');
    tap('\\');
    tap('ABC');
    tap('0');
    expect(field.value).toBe('7a3~\\0');
  });

  it('shows and types capitals only, with no Shift key, when asked to', () => {
    stop();
    stop = start(document, { hasNumberRow: true, isUppercase: true });
    const field = input();
    field.focus();
    const labels = [...board().querySelectorAll('button')].map(button => button.textContent);
    expect(labels).toContain('Q');
    expect(labels).not.toContain('q');
    expect(board().querySelector('[aria-label="Shift"]')).toBeNull();
    tap('S');
    tap('W');
    tap('1');
    tap('#+=');
    tap('-');
    tap('ABC');
    tap('A');
    expect(field.value).toBe('SW1-A');
  });

  it('adds æ, ø and å to the letters, and speaks Norwegian, when the tablet does', () => {
    stop();
    stop = start(document, { language: 'nb' });
    const field = input();
    field.focus();
    expect(board()).toHaveAttribute('aria-label', translate('keyboard.label', 'nb'));
    tap(translate('keyboard.shift', 'nb'));
    tap('Å');
    tap('ø');
    tap('æ');
    tap(translate('keyboard.space', 'nb'));
    tap(translate('keyboard.delete', 'nb'));
    expect(field.value).toBe('Åøæ');
    tap(translate('common.done', 'nb'));
    expect(isShown()).toBe(false);
  });

  it('has the Norwegian letters in the layout with a number row and in capitals too', () => {
    stop();
    stop = start(document, { language: 'nb', hasNumberRow: true, isUppercase: true });
    input().focus();
    const labels = [...board().querySelectorAll('button')].map(button => button.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Æ', 'Ø', 'Å', '1']));
  });

  it('leaves no timer behind once stopped', () => {
    const field = input();
    field.focus();
    field.blur();
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('goes in the element it is given', () => {
    stop();
    const mount = document.createElement('div');
    document.body.append(mount);
    stop = start(document, { mount });
    const field = input();
    field.focus();
    expect(mount.lastElementChild?.shadowRoot?.querySelector('.board')).not.toBeNull();
    mount.remove();
  });
});

describe('adoptStyle', () => {
  it('gives the shadow root a constructed style sheet, which needs no inline style in the Content-Security-Policy', () => {
    const replaceSync = vi.fn();
    class FakeSheet {
      replaceSync(css: string): void {
        replaceSync(css);
      }
    }
    const root = {
      adoptedStyleSheets: [] as unknown[],
      append: vi.fn(),
      ownerDocument: { defaultView: { CSSStyleSheet: FakeSheet } }
    };
    adoptStyle(root as unknown as ShadowRoot, '.board { color: red; }');
    expect(replaceSync).toHaveBeenCalledWith('.board { color: red; }');
    expect(root.adoptedStyleSheets).toEqual([expect.any(FakeSheet)]);
    expect(root.append).not.toHaveBeenCalled();
  });

  it('falls back to a <style> where constructed style sheets are missing', () => {
    const style = { textContent: '' };
    const root = {
      append: vi.fn(),
      ownerDocument: { defaultView: {}, createElement: vi.fn(() => style) }
    };
    adoptStyle(root as unknown as ShadowRoot, '.board { color: red; }');
    expect(root.ownerDocument.createElement).toHaveBeenCalledWith('style');
    expect(style).toEqual({ textContent: '.board { color: red; }' });
    expect(root.append).toHaveBeenCalledWith(style);
  });
});
