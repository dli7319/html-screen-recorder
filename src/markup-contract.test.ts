import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { RECORD_LABEL } from './ui-manager';

const ROOT = process.cwd();
const html = readFileSync(join(ROOT, 'dist', 'index.html'), 'utf8');

/**
 * Every element the bundle looks up must exist in the markup.
 *
 * This exists because of a bug that rendered perfectly and did nothing. The
 * gallery mounted on `document.querySelector('main')`; a layout rewrite dropped
 * the <main> element, so GalleryView threw during boot and the entire app
 * stopped wiring up - no event listeners, no codec list, no drawer. The static
 * markup still painted, so a screenshot looked flawless while every control was
 * dead.
 *
 * Unit tests could not catch it: they build their own DOM fixture, which kept
 * containing the element. Only the real markup and the real bundle disagree.
 */
describe('markup contract', () => {
  const sources = readdirSync(join(ROOT, 'src'))
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => ({
      file: f,
      text: readFileSync(join(ROOT, 'src', f), 'utf8'),
    }));

  it('has an id for every getElementById in the sources', () => {
    const missing: string[] = [];
    for (const { file, text } of sources) {
      for (const m of text.matchAll(/getElementById\(\s*'([^']+)'\s*\)/g)) {
        const id = m[1];
        if (!new RegExp(`id="${id}"`).test(html))
          missing.push(`${file} -> #${id}`);
      }
    }
    expect(
      missing,
      'ids referenced from TS but missing from dist/index.html'
    ).toEqual([]);
  });

  it('has an id for every require("#…") in the sources', () => {
    // GalleryView.require() resolves selectors against its own root, so a
    // missing id throws mid-render rather than at boot.
    const missing: string[] = [];
    for (const { file, text } of sources) {
      for (const m of text.matchAll(/require\(\s*'#([^']+)'\s*\)/g)) {
        if (!new RegExp(`id="${m[1]}"`).test(html))
          missing.push(`${file} -> #${m[1]}`);
      }
    }
    expect(
      missing,
      'ids required from TS but missing from dist/index.html'
    ).toEqual([]);
  });

  it('never mounts on a bare tag name off the document', () => {
    // querySelector('main') is the shape that caused the bug: it silently
    // depends on a tag surviving every layout rewrite.
    //
    // Scoped lookups like `recordBtn.querySelector('svg')` are fine - they
    // resolve inside an element the bundle already holds by id. It is the
    // document-rooted, tag-only lookup that couples boot to the layout.
    //
    // Comments are stripped first. The fix for this very bug is documented in
    // index.ts in prose that names the old selector, and without stripping
    // the guard reports the comment that explains it - the same failure the
    // font-CDN guard had before it was taught to ignore prose.
    const offenders: string[] = [];
    for (const { file, text } of sources) {
      const code = text
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|\s)\/\/.*$/gm, '$1');
      for (const m of code.matchAll(
        /document\.querySelector(?:All)?\(\s*'(?!#|\.)([^']+)'\s*\)/g
      )) {
        offenders.push(`${file} -> ${m[1]}`);
      }
    }
    expect(
      offenders,
      'document-rooted tag selectors couple boot to the layout'
    ).toEqual([]);
  });

  it('keeps .hidden authoritative over any display rule', () => {
    // Tailwind defines `.hidden` inside `@layer utilities`, and a layered rule
    // loses to any unlayered rule of equal specificity regardless of source
    // order. Every `display` in styles.css therefore overrode it, and the 3-2-1
    // countdown overlay stayed painted over the preview at 50% black while
    // carrying `class="hidden"` - a permanent dark scrim before any capture.
    //
    // The unlayered `!important` rule in styles.css is what restores the
    // contract. This asserts it survived the Tailwind 4 migration, which is
    // exactly how it was lost once already.
    const styles = readFileSync(join(ROOT, 'dist', 'styles.css'), 'utf8');
    const hiddenRule = /(^|\n)\s*\.hidden\s*\{([^}]*)\}/.exec(styles);
    expect(hiddenRule, 'styles.css must define a .hidden rule').toBeTruthy();
    expect(
      /display\s*:\s*none\s*!important/.test(hiddenRule?.[2] ?? ''),
      '.hidden must be display:none !important, or unlayered display rules win'
    ).toBe(true);
    // styles.css must stay unlayered: a rule of ours inside an @layer would
    // lose to Tailwind's unlayered reset, and the trap re-arms from the other
    // direction.
    //
    // Comments are stripped before looking, because the explanation above this
    // rule discusses the cascade layer by name. That has now happened three
    // times - a guard matching the prose that documents the very bug it guards.
    const stylesCode = styles
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|\s)\/\/.*$/gm, '$1');
    expect(
      /@layer/.test(stylesCode),
      'styles.css must not declare @layer blocks'
    ).toBe(false);
  });

  it('announces the countdown and says how to stop it', () => {
    // The 3-2-1 used to tick silently: the number is written every second by
    // showCountdown(), and a span with no live region announces none of it - a
    // screen reader user had no warning a capture was about to start. And
    // nothing on the overlay itself said the count could be cancelled; the
    // only hints were a settings tooltip and the Record button's label swap.
    //
    // Both halves are markup contracts: an ARIA attribute silently dropped in
    // a rewrite re-arms the first bug, and a hint deleted for tidiness re-arms
    // the second - neither would fail any behaviour test.
    expect(
      /id="countdownNumber"[^>]*aria-live="polite"/.test(html),
      'the countdown number must be a polite live region, or its ticks are silent'
    ).toBe(true);
    expect(
      /id="countdownOverlay"[\s\S]*?class="countdown-hint"[\s\S]*?Esc/.test(
        html
      ),
      'the countdown overlay must say on itself how to stop the count'
    ).toBe(true);
  });

  it('announces errors when they appear', () => {
    // showError() writes a message into #error and reveals it - "Please share
    // your screen first", a denied picker, a refused microphone - and the
    // strip carried no live-region semantics, so every one of those fired
    // silently: a screen reader user was told nothing when a capture failed to
    // start. role="alert" is the assertive live region for errors (it
    // interrupts, unlike the toast's polite status), and the node must be in
    // the markup from load or the reveal announces nothing. An ARIA attribute
    // dropped in a rewrite re-arms the bug without failing any behaviour test,
    // so it is pinned here - same shape as the countdown contract above.
    expect(
      /id="error"[^>]*role="alert"/.test(html),
      'the error strip must be an alert live region, or failures are silent'
    ).toBe(true);
  });

  it('announces which take the preview is showing', () => {
    // The preview dialog pages by swapping media, caption and counter in
    // place, and that used to fire silently - a screen-reader user stepping
    // with the arrows never heard that the take changed. TakePreview writes
    // the take into #previewAnnounce, which must be a polite live region in
    // the shipped markup: an ARIA attribute dropped in a rewrite re-arms the
    // bug without failing any behaviour test (the write still happens, the
    // announcement does not), so both halves are pinned here.
    expect(
      /id="previewAnnounce"[^>]*role="status"/.test(html) &&
        /id="previewAnnounce"[^>]*aria-live="polite"/.test(html),
      'the preview must carry a polite status live region or paging is silent'
    ).toBe(true);
  });

  it('hides the disabled pause button without hiding the preview chevrons', () => {
    // The preview dialog's prev/next chevrons go disabled at the ends of the
    // list, where the design keeps them visible but faded. A generic
    // `.icon-btn[disabled] { display: none }` - written for the header Pause
    // button, which must hide at rest - also caught the chevrons and made them
    // vanish at exactly the ends where their faded state is the affordance.
    // The hide is scoped to the pause button; this pins both halves of that
    // split so neither drifts back into the other's job.
    //
    // Comments are stripped first for the same reason as the rule above: the
    // prose discusses the selectors by name.
    const styles = readFileSync(join(ROOT, 'dist', 'styles.css'), 'utf8');
    const stylesCode = styles
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|\s)\/\/.*$/gm, '$1');
    expect(
      /\.icon-btn\[disabled\]\s*\{[^}]*display\s*:\s*none/.test(stylesCode),
      'a generic .icon-btn[disabled] hide swallows the chevrons fade'
    ).toBe(false);
    expect(
      /#pauseBtn\[disabled\]\s*\{[^}]*display\s*:\s*none/.test(stylesCode),
      'the disabled pause button must still hide itself'
    ).toBe(true);
    expect(
      /\.preview-nav\[disabled\]\s*\{[^}]*opacity/.test(stylesCode),
      'the chevrons must fade at the ends, not vanish'
    ).toBe(true);
  });

  it('gives every form control an accessible name', () => {
    // The six settings switches (Record on share, Mouse cursor, Crop to a
    // region, and the three mic-processing toggles) rendered their visible
    // text in plain
    // <div>s next to an unnamed checkbox: a screen reader announced "checkbox,
    // checked" with nothing to say what it switches. A control's name must
    // come from a <label for=…>, an aria-label, or aria-labelledby - never
    // from a sibling that looks like a label to a sighted reader.
    //
    // The check is every id-carrying input/select/textarea in the markup, not
    // a hand-picked list: the next unnamed control added must fail here too.
    const unnamed: string[] = [];
    for (const m of html.matchAll(
      /<(input|select|textarea)\b[^>]*\bid="([^"]+)"[^>]*>/g
    )) {
      const [tag, id] = [m[0], m[2]];
      const named =
        new RegExp(`<label\\b[^>]*\\bfor="${id}"`).test(html) ||
        /aria-label="/.test(tag) ||
        /aria-labelledby="/.test(tag);
      if (!named) unnamed.push(`#${id}`);
    }
    expect(
      unnamed,
      'form controls with no label/aria-label are silent to screen readers'
    ).toEqual([]);
  });

  it('keeps a button aria-label containing its visible label', () => {
    // The gallery's sort toggle shows the order the rows are in - "Newest
    // first" / "Oldest first" - but wore aria-label="Toggle sort order". An
    // aria-label REPLACES the content in the accessibility tree (the CDP AX
    // name computation marks the contents source superseded), so the one bit
    // of state the button exists to convey - which order is active - was
    // never announced, in either state. WCAG 2.5.3 (Label in Name) wants the
    // opposite of what happened here: an overriding name must still contain
    // the visible label, so "Toggle sort order (Newest first)" is the shape
    // that keeps both the action and the state.
    //
    // The check is every button that carries both an aria-label and visible
    // text, so the next label that overrides its own text fails here too.
    // Icon-only buttons (aria-label over an svg) have no text and skip it.
    const offenders: string[] = [];
    for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
      const [, attrs, inner] = m;
      const label = /aria-label="([^"]*)"/.exec(attrs)?.[1];
      if (!label) continue;
      const text = inner
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!text) continue;
      if (!label.toLowerCase().includes(text.toLowerCase()))
        offenders.push(`"${text}" not in aria-label "${label}"`);
    }
    expect(
      offenders,
      'an aria-label that drops the visible label hides it from screen readers'
    ).toEqual([]);
  });

  it('ships the Record button with the copy the state machine writes', () => {
    // The Record button's text is rewritten by the app: "Cancel" while a
    // countdown runs, the running clock while a take records, and
    // RECORD_LABEL everywhere a recording can be started. The shipped markup
    // used to open the session reading "Record" - the one write that disagreed
    // with ui-manager.ts - so the primary control renamed itself from "Record"
    // to "Start Recording" the moment the first take stopped. The initial copy
    // must already be the canonical copy, pinned here to the exact strings
    // ui-manager.ts writes (label and tooltip), so markup and state machine
    // can never drift apart again.
    const label = /id="recordBtnText">([^<]*)</.exec(html)?.[1] ?? '';
    expect(
      label,
      'the Record button must ship the label the state machine restores'
    ).toBe(RECORD_LABEL);
    const buttonTag = /<button id="recordBtn"[^>]*>/.exec(html)?.[0] ?? '';
    expect(
      buttonTag,
      'the Record button must ship the tooltip the countdown restores'
    ).toContain(`title="${RECORD_LABEL} (R)"`);
  });

  it('keeps the preview chrome readable over bright media', () => {
    // The close button and the prev/next chevrons float over the viewer, and
    // at narrow and short viewports the media (capped at 92vw) runs right
    // under them. Their chip used to be 8% white under a 90% white glyph -
    // over a white screenshot the whole 44px button measured pure white: a
    // navigation control that was simply not there. The chip now carries its
    // own dark backing, and this pins it, so a revert to a translucent light
    // chip fails here instead of disappearing on somebody's phone.
    //
    // Comments are stripped first for the same reason as the rules above: the
    // prose discusses the fix by name.
    const styles = readFileSync(join(ROOT, 'dist', 'styles.css'), 'utf8');
    const stylesCode = styles
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|\s)\/\/.*$/gm, '$1');
    for (const [name, sel] of [
      ['close button', '\\.preview-close'],
      ['chevrons', '\\.preview-nav'],
    ] as const) {
      const body = new RegExp(`${sel}\\s*\\{([^}]*)\\}`).exec(stylesCode)?.[1];
      expect(body, `styles.css must define a ${sel} rule`).toBeTruthy();
      expect(
        /background\s*:\s*rgba\(\s*24,\s*25,\s*28/.test(body ?? ''),
        `the preview ${name} must carry its own dark backing`
      ).toBe(true);
      expect(
        /box-shadow/.test(body ?? ''),
        `the preview ${name} must keep its hairline so the chip reads as a control`
      ).toBe(true);
    }
  });

  it('makes the crop region reachable and shaped from the keyboard', () => {
    // The crop box is a control, not just a rectangle: it moved only by mouse
    // drag, so a keyboard user could turn Crop on and then never set the
    // region. Cropper.onCropBoxKeyDown does the work, but only for an element
    // the markup makes focusable - drop tabindex and the keys silently do
    // nothing, which no behaviour test built on its own fixture would see.
    // Same for the hint: the drawer is where the box's controls are explained,
    // so the pointer-only wording is exactly what misleads.
    const tag = /<div id="cropBox"[^>]*>/.exec(html)?.[0] ?? '';
    expect(
      /tabindex="0"/.test(tag),
      'the crop box must be tab-reachable, or it is mouse-only'
    ).toBe(true);
    expect(
      /aria-label="/.test(tag),
      'a focusable region with no accessible name is a blank to screen readers'
    ).toBe(true);
    expect(
      /class="sub"[^>]*>[^<]*arrow keys/.test(html),
      'the Crop settings row must say the arrow keys shape the region'
    ).toBe(true);
  });
});
