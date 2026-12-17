import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bindShortcuts,
  isTypingTarget,
  matchShortcut,
  SHORTCUT_DOCS,
  type ShortcutAction,
} from './shortcuts';

function key(
  key: string,
  opts: Partial<KeyboardEvent> = {}
): Parameters<typeof matchShortcut>[0] {
  return {
    key,
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    ...opts,
  };
}

describe('matchShortcut', () => {
  it('maps each letter to its action', () => {
    expect(matchShortcut(key('r'))).toBe('record');
    expect(matchShortcut(key('p'))).toBe('pause');
    expect(matchShortcut(key('s'))).toBe('stop');
    expect(matchShortcut(key('S', { shiftKey: true }))).toBe('screenshot');
  });

  it('is case insensitive for the plain letters', () => {
    expect(matchShortcut(key('R'))).toBe('record');
    expect(matchShortcut(key('P'))).toBe('pause');
    expect(matchShortcut(key('S'))).toBe('stop');
  });

  it('treats Shift+S as screenshot and bare S as stop', () => {
    expect(matchShortcut(key('s', { shiftKey: true }))).toBe('screenshot');
    expect(matchShortcut(key('s'))).toBe('stop');
    expect(matchShortcut(key('S', { shiftKey: false }))).toBe('stop');
  });

  it('ignores chords carrying a modifier so browser shortcuts survive', () => {
    expect(matchShortcut(key('s', { metaKey: true }))).toBeNull();
    expect(matchShortcut(key('s', { ctrlKey: true }))).toBeNull();
    expect(matchShortcut(key('p', { altKey: true }))).toBeNull();
    expect(matchShortcut(key('r', { ctrlKey: true }))).toBeNull();
  });

  it('ignores keys that are not shortcuts', () => {
    expect(matchShortcut(key('a'))).toBeNull();
    expect(matchShortcut(key('Enter'))).toBeNull();
    expect(matchShortcut(key('ArrowLeft'))).toBeNull();
    expect(matchShortcut(key('F5'))).toBeNull();
    expect(matchShortcut(key(''))).toBeNull();
  });

  it('maps Escape to cancel', () => {
    expect(matchShortcut(key('Escape'))).toBe('cancel');
    expect(matchShortcut(key('Escape', { shiftKey: true }))).toBe('cancel');
  });

  it('maps ? to the help sheet', () => {
    // Shift+/ on most layouts: read from the resolved key, so any layout that
    // produces '?' works, with or without Shift.
    expect(matchShortcut(key('?'))).toBe('help');
    expect(matchShortcut(key('?', { shiftKey: true }))).toBe('help');
  });

  it('maps / to the takes search', () => {
    // The unshifted key only: Shift+/ resolves to '?', which is the help
    // sheet, so the search claim belongs to the bare key alone.
    expect(matchShortcut(key('/'))).toBe('search');
  });

  it('treats the auto-repeats of a held key as no key at all', () => {
    // One press, one action: a held R must not re-fire Record (which would
    // cancel the countdown the first press just started), a held P must not
    // flip-flop pause, and a held Shift+S must not flood the gallery.
    expect(matchShortcut(key('r', { repeat: true }))).toBeNull();
    expect(matchShortcut(key('p', { repeat: true }))).toBeNull();
    expect(matchShortcut(key('s', { repeat: true }))).toBeNull();
    expect(
      matchShortcut(key('s', { shiftKey: true, repeat: true }))
    ).toBeNull();
    expect(matchShortcut(key('Escape', { repeat: true }))).toBeNull();
  });

  it('lets Escape cancel from inside a field, unlike the others', () => {
    // Escape aborts something in progress, so it cannot be swallowed by a
    // focused input the way a recording shortcut must be.
    const input = document.createElement('input');

    expect(matchShortcut(key('Escape', { target: input }))).toBe('cancel');
    expect(matchShortcut(key('r', { target: input }))).toBeNull();
  });

  it('leaves modifier chords to the platform', () => {
    expect(matchShortcut(key('Escape', { metaKey: true }))).toBeNull();
    expect(matchShortcut(key('Escape', { ctrlKey: true }))).toBeNull();
  });

  it('never fires while the user is typing', () => {
    const input = document.createElement('input');
    expect(matchShortcut(key('r', { target: input }))).toBeNull();
    expect(matchShortcut(key('s', { target: input }))).toBeNull();
    expect(matchShortcut(key('?', { target: input }))).toBeNull();
    // A '/' typed into the search box it focuses must stay a '/'.
    expect(matchShortcut(key('/', { target: input }))).toBeNull();

    const textarea = document.createElement('textarea');
    expect(matchShortcut(key('p', { target: textarea }))).toBeNull();

    const select = document.createElement('select');
    expect(matchShortcut(key('r', { target: select }))).toBeNull();
  });

  it('fires over a checkbox or fader that merely has focus', () => {
    // Clicking a session-bar toggle or dragging a volume fader parks focus
    // on an input that cannot be typed into - the keys must still work from
    // there, or the shortcuts die the moment the pointer touches the bar.
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    expect(matchShortcut(key('r', { target: checkbox }))).toBe('record');
    expect(matchShortcut(key('?', { target: checkbox }))).toBe('help');
    expect(matchShortcut(key('/', { target: checkbox }))).toBe('search');

    const fader = document.createElement('input');
    fader.type = 'range';
    expect(matchShortcut(key('s', { target: fader }))).toBe('stop');
    expect(matchShortcut(key('S', { shiftKey: true, target: fader }))).toBe(
      'screenshot'
    );
    expect(matchShortcut(key('p', { target: fader }))).toBe('pause');
  });

  it('still fires when focus is on a button or the page', () => {
    const button = document.createElement('button');
    expect(matchShortcut(key('r', { target: button }))).toBe('record');
    expect(matchShortcut(key('r'))).toBe('record');
  });
});

describe('isTypingTarget', () => {
  it('recognises form controls', () => {
    expect(isTypingTarget(document.createElement('input'))).toBe(true);
    expect(isTypingTarget(document.createElement('textarea'))).toBe(true);
    expect(isTypingTarget(document.createElement('select'))).toBe(true);
    expect(isTypingTarget(document.createElement('button'))).toBe(false);
    expect(isTypingTarget(document.createElement('div'))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(window)).toBe(false);
  });

  it('treats click-only inputs as controls, not as typing', () => {
    // The session bar's audio toggles and volume faders are inputs that take
    // focus on click. A letter over them means nothing to the control, so
    // they must not swallow the shortcuts - gating on the tag alone left
    // every shortcut dead the moment one of them had focus.
    for (const type of [
      'checkbox',
      'radio',
      'range',
      'file',
      'color',
      'button',
    ]) {
      const input = document.createElement('input');
      input.type = type;
      expect(isTypingTarget(input), type).toBe(false);
    }
  });

  it('keeps every text-entry input a typing target', () => {
    for (const type of [
      'text',
      'search',
      'password',
      'number',
      'date',
      'email',
    ]) {
      const input = document.createElement('input');
      input.type = type;
      expect(isTypingTarget(input), type).toBe(true);
    }

    // An unrecognised type reads back as 'text' (the DOM's own fallback), so
    // it stays gated: the safe direction is a shortcut that waits, never a
    // keystroke stolen from a field being typed in.
    const unknown = document.createElement('input');
    unknown.type = 'banana';
    expect(isTypingTarget(unknown)).toBe(true);
  });

  it('treats a contenteditable region as typing', () => {
    const div = document.createElement('div');
    div.setAttribute('contenteditable', 'true');
    document.body.appendChild(div);
    expect(isTypingTarget(div)).toBe(true);

    // the empty spelling means editable too
    const plain = document.createElement('div');
    plain.setAttribute('contenteditable', '');
    expect(isTypingTarget(plain)).toBe(true);
  });

  it('honours an explicit contenteditable="false"', () => {
    const div = document.createElement('div');
    div.setAttribute('contenteditable', 'false');
    expect(isTypingTarget(div)).toBe(false);
  });
});

describe('bindShortcuts', () => {
  // Every binding is tracked and torn down: these bind to `window`, and a
  // leaked listener from an earlier test would fire (and preventDefault) in a
  // later one, making the assertions lie about which handler did what.
  const bound: Array<() => void> = [];
  const bind = (
    handlers: Parameters<typeof bindShortcuts>[0],
    options?: Parameters<typeof bindShortcuts>[1]
  ) => {
    const off = bindShortcuts(handlers, options);
    bound.push(off);
    return off;
  };

  afterEach(() => {
    while (bound.length) bound.pop()?.();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  function press(init: Partial<KeyboardEventInit>) {
    window.dispatchEvent(new KeyboardEvent('keydown', init));
  }

  it('dispatches to the matching handler', () => {
    const handlers = {
      onRecord: vi.fn(),
      onPause: vi.fn(),
      onStop: vi.fn(),
      onScreenshot: vi.fn(),
    };
    bind(handlers);

    press({ key: 'r' });
    press({ key: 'p' });
    press({ key: 's' });
    press({ key: 'S', shiftKey: true });

    expect(handlers.onRecord).toHaveBeenCalledOnce();
    expect(handlers.onPause).toHaveBeenCalledOnce();
    expect(handlers.onStop).toHaveBeenCalledOnce();
    expect(handlers.onScreenshot).toHaveBeenCalledOnce();
  });

  it('prevents default so the letter is not typed into the page', () => {
    bind({ onRecord: vi.fn() });
    const event = new KeyboardEvent('keydown', { key: 'r', cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('fires each shortcut once per press, not once per auto-repeat', () => {
    const handlers = {
      onRecord: vi.fn(),
      onPause: vi.fn(),
      onScreenshot: vi.fn(),
    };
    bind(handlers);

    press({ key: 'r' });
    press({ key: 'r', repeat: true });
    press({ key: 'r', repeat: true });
    press({ key: 'p' });
    press({ key: 'p', repeat: true });
    press({ key: 'S', shiftKey: true });
    press({ key: 'S', shiftKey: true, repeat: true });

    expect(handlers.onRecord).toHaveBeenCalledOnce();
    expect(handlers.onPause).toHaveBeenCalledOnce();
    expect(handlers.onScreenshot).toHaveBeenCalledOnce();

    // The ignored repeats keep their default behaviour, same as any other
    // keystroke that is not one of ours.
    const repeat = new KeyboardEvent('keydown', {
      key: 'r',
      repeat: true,
      cancelable: true,
    });
    window.dispatchEvent(repeat);
    expect(repeat.defaultPrevented).toBe(false);
    expect(handlers.onRecord).toHaveBeenCalledOnce();
  });

  it('ignores a modifier chord entirely', () => {
    const handlers = { onRecord: vi.fn(), onStop: vi.fn() };
    bind(handlers);

    press({ key: 'r', ctrlKey: true });
    press({ key: 's', metaKey: true });

    expect(handlers.onRecord).not.toHaveBeenCalled();
    expect(handlers.onStop).not.toHaveBeenCalled();
  });

  it('tolerates handlers that were not supplied', () => {
    expect(() => {
      bind({ onRecord: vi.fn() });
      press({ key: 'p' });
      press({ key: 's' });
      press({ key: 'S', shiftKey: true });
    }).not.toThrow();
  });

  it('stops listening once unsubscribed', () => {
    const onRecord = vi.fn();
    const off = bind({ onRecord });

    press({ key: 'r' });
    expect(onRecord).toHaveBeenCalledOnce();

    off();
    press({ key: 'r' });
    expect(onRecord).toHaveBeenCalledOnce();
  });

  it('goes inert for Record and Screenshot while a dialog is open', () => {
    const handlers = { onRecord: vi.fn(), onScreenshot: vi.fn() };
    let dialogOpen = true;
    bind(handlers, { isDialogOpen: () => dialogOpen });

    press({ key: 'r' });
    press({ key: 'S', shiftKey: true });
    expect(handlers.onRecord).not.toHaveBeenCalled();
    expect(handlers.onScreenshot).not.toHaveBeenCalled();

    // ...and picks right back up once the dialog is gone.
    dialogOpen = false;
    press({ key: 'r' });
    press({ key: 'S', shiftKey: true });
    expect(handlers.onRecord).toHaveBeenCalledOnce();
    expect(handlers.onScreenshot).toHaveBeenCalledOnce();
  });

  it('keeps the in-flight transport keys live while a dialog is open', () => {
    // Pause, Stop and Cancel only steer a capture that is already running (or
    // do nothing at all), so a dialog must not cut the user off from it.
    const handlers = { onPause: vi.fn(), onStop: vi.fn(), onCancel: vi.fn() };
    bind(handlers, { isDialogOpen: () => true });

    press({ key: 'p' });
    press({ key: 's' });
    press({ key: 'Escape' });
    expect(handlers.onPause).toHaveBeenCalledOnce();
    expect(handlers.onStop).toHaveBeenCalledOnce();
    expect(handlers.onCancel).toHaveBeenCalledOnce();
  });

  it('leaves a declined keystroke untouched for the dialog', () => {
    // The dialog still needs the key (and its default) - swallowing it here
    // would break whatever the dialog itself binds.
    bind({ onRecord: vi.fn() }, { isDialogOpen: () => true });
    const event = new KeyboardEvent('keydown', { key: 'r', cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('works with no dialog gate supplied', () => {
    // The single-argument call shape must keep behaving exactly as before.
    const onRecord = vi.fn();
    bind({ onRecord });

    press({ key: 'r' });
    expect(onRecord).toHaveBeenCalledOnce();
  });

  it('leaves Escape to the page when there is nothing to cancel', () => {
    // Escape is only the cancel key while something is pending. Consuming it
    // blind killed the browser's own Escape - the gallery search box clearing
    // itself - whenever no countdown was running to cancel.
    const onCancel = vi.fn();
    bind({ onCancel }, { isCancelPending: () => false });

    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
    });
    window.dispatchEvent(event);

    expect(onCancel).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('cancels a pending countdown even from inside a field', () => {
    // When a count IS on, Escape keeps reaching it from anywhere - a text
    // field included - so the 3-2-1 can always be aborted.
    const onCancel = vi.fn();
    bind({ onCancel }, { isCancelPending: () => true });

    const input = document.createElement('input');
    document.body.append(input);
    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(event);

    expect(onCancel).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it('consumes Escape as before when no cancel gate is supplied', () => {
    // Callers with no cancel state of their own keep the old always-consume
    // behaviour.
    const onCancel = vi.fn();
    bind({ onCancel });

    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
    });
    window.dispatchEvent(event);

    expect(onCancel).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it('dispatches help on ?', () => {
    const onHelp = vi.fn();
    bind({ onHelp });

    press({ key: '?' });
    expect(onHelp).toHaveBeenCalledOnce();
  });

  it('dispatches search on /', () => {
    const onSearch = vi.fn();
    bind({ onSearch });

    press({ key: '/' });
    expect(onSearch).toHaveBeenCalledOnce();
  });

  it('does not reach past a dialog to the search box', () => {
    // Search is dialog-gated like Record and Screenshot: it moves focus to a
    // control behind the dialog, and the dialog owns the keyboard until it
    // closes.
    const onSearch = vi.fn();
    let dialogOpen = true;
    bind({ onSearch }, { isDialogOpen: () => dialogOpen });

    press({ key: '/' });
    expect(onSearch).not.toHaveBeenCalled();

    dialogOpen = false;
    press({ key: '/' });
    expect(onSearch).toHaveBeenCalledOnce();
  });

  it('lets the help toggle work while a dialog is open', () => {
    // The sheet must be closable from the keyboard while it is up - it is a
    // dialog itself - so unlike Record and Screenshot the key is never
    // gated; what the handler does with the press is the caller's call.
    const onHelp = vi.fn();
    bind({ onHelp }, { isDialogOpen: () => true });

    press({ key: '?' });
    expect(onHelp).toHaveBeenCalledOnce();
  });
});

describe('SHORTCUT_DOCS', () => {
  /** The key event a display string like 'Shift+S' stands for. */
  function docEvent(keys: string) {
    const parts = keys.split('+');
    return {
      key: parts.filter((p) => p !== 'Shift').join('+'),
      shiftKey: parts.includes('Shift'),
      metaKey: false,
      ctrlKey: false,
      altKey: false,
    };
  }

  it('documents every action exactly once', () => {
    const actions = SHORTCUT_DOCS.map((d) => d.action);
    expect(new Set(actions).size).toBe(actions.length);
    expect([...actions].sort()).toEqual(
      (
        [
          'record',
          'pause',
          'stop',
          'screenshot',
          'search',
          'cancel',
          'help',
        ] as ShortcutAction[]
      ).sort()
    );
  });

  it('keys that really map to the documented action', () => {
    // The sheet is rendered from this table; if a row stops matching the
    // binding it documents, the sheet would be lying about what a key does.
    for (const doc of SHORTCUT_DOCS) {
      expect(matchShortcut(docEvent(doc.keys)), doc.keys).toBe(doc.action);
    }
  });

  it('carries a one-line label for every row', () => {
    for (const doc of SHORTCUT_DOCS) {
      expect(doc.label.length, doc.keys).toBeGreaterThan(0);
    }
  });
});
