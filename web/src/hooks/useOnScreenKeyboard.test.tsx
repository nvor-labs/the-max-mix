import { render, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LanguageContext } from '../i18n/language';
import { translate } from '../i18n/translate';
import { useOnScreenKeyboard } from './useOnScreenKeyboard';

vi.mock('../utils/kiosk', () => ({ isKiosk: () => true }));

function Search() {
  const fieldRef = useRef<HTMLInputElement>(null);
  useOnScreenKeyboard(fieldRef);
  return <input ref={fieldRef} />;
}

Element.prototype.scrollIntoView = vi.fn();

afterEach(() => {
  document.body.replaceChildren();
});

describe('useOnScreenKeyboard', () => {
  it('shows the keyboard in the tablet’s language', async () => {
    render(
      <LanguageContext value="nb">
        <Search />
      </LanguageContext>
    );
    await waitFor(() => {
      const board = document.body.lastElementChild?.shadowRoot?.querySelector('.board');
      expect(board).toHaveAttribute('aria-label', translate('keyboard.label', 'nb'));
    });
  });
});
