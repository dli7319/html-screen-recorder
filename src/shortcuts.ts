/**
 * Keyboard shortcuts for the recorder. The mapping is deliberately pure so it
 * can be reasoned about and tested without a DOM, and the binding is a thin
 * wrapper around it.
 *
 *   R      start recording
 *   P      pause / resume
 *   S      stop recording
 *   Shift+S  capture a still frame
 *   /      focus the takes search box
 *   ?      toggle the keyboard shortcuts sheet
 *
 * Plain keys only - modifiers are ignored so browser and OS shortcuts keep
 * working - and nothing fires while the user is typing in a text field. A
 * control that merely takes focus (a checkbox, a volume fader) is not typing;
 * see isTypingTarget for where that line is drawn.
 *
 * One press, one action: the auto-repeat keydowns a held key delivers are not
 * new presses and never re-fire a command. Every action here is discrete (a
 * toggle or a capture) - none is "hold to repeat" - so the repeats a slow
 * press or a heavy finger produces must fall on the floor.
 *
 * Two things can own the keyboard ahead of these shortcuts: a form control
 * being typed into, and a modal dialog being open. The dialog gate covers the
 * actions that would reach past it - starting something new (record,
 * screenshot) or jumping focus to a control behind it (search) - so a review
 * of an old take cannot fire up a capture or steal focus from behind the
 * dialog; the keys that only steer a capture already in flight (pause, stop,
 * cancel) stay live.
 *
 * Escape is the one key that belongs to the page as much as to the cancel
 * command: a text field clears itself on it, a dialog closes on it. So it is
 * only taken while there is actually something to cancel (see
 * ShortcutOptions.isCancelPending) - a press with nothing pending is left
 * untouched for whatever has focus.
 */

export type ShortcutAction =
  'record' | 'pause' | 'stop' | 'screenshot' | 'search' | 'cancel' | 'help';

/**
 * One row of the keyboard shortcuts sheet: the keys to press, what they do,
 * and the action they must map back to.
 *
 * This table is the single source of truth for the sheet - help-sheet.ts
 * renders its rows from here - and shortcuts.test.ts pins each entry to the
 * key event `matchShortcut` actually answers to, so the sheet cannot drift
 * away from the bindings it documents.
 */
export interface ShortcutDoc {
  /** How the keys are shown to the user, e.g. 'Shift+S'. */
  keys: string;
  action: ShortcutAction;
  /** One line saying what the shortcut does. */
  label: string;
}

export const SHORTCUT_DOCS: readonly ShortcutDoc[] = [
  { keys: 'R', action: 'record', label: 'Start recording' },
  { keys: 'P', action: 'pause', label: 'Pause or resume the recording' },
  { keys: 'S', action: 'stop', label: 'Stop recording' },
  { keys: 'Shift+S', action: 'screenshot', label: 'Capture a screenshot' },
  { keys: '/', action: 'search', label: 'Focus the takes search box' },
  { keys: 'Escape', action: 'cancel', label: 'Cancel a running countdown' },
  { keys: '?', action: 'help', label: 'Show or hide this sheet' },
];

/**
 * Input types that accept typed text. Everything else the DOM calls an
 * `input` - checkboxes, radios, faders, buttons, file and colour pickers -
 * is a control you *operate* rather than type into: a letter key over one
 * of those has no meaning to the control, so it must keep reaching the
 * shortcuts. `input.type` reports `text` for an absent or unrecognised
 * type, so anything this list does not name stays a typing target - the
 * safe failure direction: a shortcut waits, never a keystroke stolen.
 */
const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'number',
  'date',
  'month',
  'week',
  'time',
  'datetime-local',
]);

/** Targets where a bare letter must stay a letter, not a command. */
export function isTypingTarget(target: unknown): boolean {
  if (!(target instanceof HTMLElement)) return false;

  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  // An input counts as typing only when its type takes text. Gating on the
  // tag alone made every session-bar toggle and volume fader a keyboard
  // black hole: click "System audio" (or drag a fader) and R / P / S /
  // Shift+S / ? all went dead until focus moved elsewhere - and the faders
  // are deliberately left live during a recording, exactly when the
  // shortcuts matter most.
  if (tag === 'INPUT')
    return TEXT_INPUT_TYPES.has((target as HTMLInputElement).type);

  // `isContentEditable` is the right signal in a browser, but it is absent in
  // some DOM implementations, so fall back to the attribute. Both spellings are
  // coerced to a real boolean - this must never return undefined.
  if (target.isContentEditable === true) return true;
  const editable = target.getAttribute('contenteditable');
  return editable !== null && editable !== 'false';
}

interface ShortcutEvent {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  /** True on the auto-repeat keydowns a held key delivers. */
  repeat?: boolean;
  target?: unknown;
}

/**
 * Map a key event to an action, or null when it is not a shortcut.
 *
 * Returns null for typing targets and for any chord with a modifier, so
 * Cmd/Ctrl/Alt combinations never trigger a recording.
 */
export function matchShortcut(event: ShortcutEvent): ShortcutAction | null {
  // A held key keeps delivering keydowns marked `repeat`, and re-firing the
  // action on each one is a bug, not a feature: holding R cancels the
  // countdown the first press just started (toggleRecord treats it as a
  // second press), holding P flip-flops pause/resume several times over, and
  // holding Shift+S fills the gallery with duplicate screenshots. Nothing
  // here repeats usefully, so only the first press of a hold acts.
  if (event.repeat) return null;

  if (event.metaKey || event.ctrlKey || event.altKey) return null;

  // Escape is how you abort something already in progress, so unlike the
  // others it has to work even from inside a field. It is still gated behind
  // the modifier check above: Cmd/Ctrl/Escape belongs to the platform.
  if (event.key === 'Escape') return 'cancel';

  if (isTypingTarget(event.target)) return null;

  switch (event.key.toLowerCase()) {
    case 'r':
      return 'record';
    case 'p':
      return 'pause';
    case 's':
      // Shift+S is the still-capture chord; bare S stops the recording.
      return event.shiftKey ? 'screenshot' : 'stop';
    case '?':
      // Shift+/ on most layouts, but read from the resolved key so any layout
      // that produces '?' works. Unlike the letters it is not gated behind the
      // dialog check below: pressing it while the sheet is open is how the
      // sheet gets closed again.
      return 'help';
    case '/':
      // The one-key search convention (GitHub, Gmail): jump straight to the
      // takes filter. Note '?' - Shift+/ on most layouts - is already the help
      // sheet above, so this only takes the unshifted key.
      return 'search';
    default:
      return null;
  }
}

export interface ShortcutHandlers {
  onRecord?: () => void;
  onPause?: () => void;
  onStop?: () => void;
  onScreenshot?: () => void;
  /** Send the keyboard to the takes search box. */
  onSearch?: () => void;
  /** Abort whatever is pending, e.g. a countdown. */
  onCancel?: () => void;
  /** Toggle the keyboard shortcuts sheet. */
  onHelp?: () => void;
}

export interface ShortcutOptions {
  /**
   * True while a modal dialog owns the screen. Record and Screenshot - the
   * shortcuts that would start something new - go inert while it does, and
   * the keystroke is left untouched for the dialog. Pause, Stop and Cancel
   * are deliberately NOT gated: they only act on a capture already in flight
   * (or nothing at all), and a take must stay controllable from the keyboard
   * even while a dialog is up.
   */
  isDialogOpen?: () => boolean;
  /**
   * True while Escape actually has something to cancel (a running countdown).
   * While it answers false the key is left entirely alone - no preventDefault,
   * no onCancel - so Escape keeps its native job in whatever has focus (the
   * gallery search box clearing itself, say) and a dialog keeps its own
   * close-on-Escape. Omitted means "always pending": the press is consumed
   * exactly as before, which is the right answer for callers with no cancel
   * state of their own.
   */
  isCancelPending?: () => boolean;
}

/** The actions that must not fire while a dialog is open. */
const DIALOG_GATED: ReadonlySet<ShortcutAction> = new Set([
  'record',
  'screenshot',
  // Reaches past the dialog to a control behind it: focus must stay with
  // whatever the dialog is showing.
  'search',
]);

/** Bind the shortcuts and return an unsubscribe function. */
export function bindShortcuts(
  handlers: ShortcutHandlers,
  options: ShortcutOptions = {}
): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    const action = matchShortcut(event);
    if (!action) return;

    // Escape is only the cancel key while something is pending. Consuming it
    // blind - preventDefault plus a handler that no-ops with no countdown -
    // swallowed the page's own Escape (the search box's "clear me") at exactly
    // the moment there was nothing to abort. A press with nothing pending is
    // left untouched for whatever has focus.
    if (action === 'cancel' && options.isCancelPending?.() === false) return;

    // A dialog is reviewing something already made; the keys that would make
    // something new belong to it until it closes. Returning before
    // preventDefault() keeps the keystroke behaving normally in the dialog.
    if (DIALOG_GATED.has(action) && options.isDialogOpen?.()) return;

    // The letter must not also end up in a focused control.
    event.preventDefault();

    switch (action) {
      case 'record':
        handlers.onRecord?.();
        break;
      case 'pause':
        handlers.onPause?.();
        break;
      case 'stop':
        handlers.onStop?.();
        break;
      case 'screenshot':
        handlers.onScreenshot?.();
        break;
      case 'search':
        handlers.onSearch?.();
        break;
      case 'cancel':
        handlers.onCancel?.();
        break;
      case 'help':
        handlers.onHelp?.();
        break;
    }
  };

  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
