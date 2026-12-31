import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GalleryView, downloadAll } from './gallery-view';
import { TakePersistence, TakeStore } from './takes';
import { TAKE_TTL_MS } from './take-cache';
import { hideToast } from './toast';

const GALLERY_MARKUP = `
  <main>
    <div id="takeList"></div>
    <div id="takesEmpty">
      <p id="takesEmptyMessage"></p>
      <button id="takesEmptyAction" type="button"></button>
    </div>
    <span id="takeCount"></span>
    <button id="downloadAllBtn" disabled></button>
    <button id="clearTakesBtn" disabled></button>
    <div class="takes-tools">
      <div class="filter-group">
        <button type="button" class="filter-chip is-active" data-filter="all"><span class="chip-count"></span></button>
        <button type="button" class="filter-chip" data-filter="recording"><span class="chip-count"></span></button>
        <button type="button" class="filter-chip" data-filter="screenshot"><span class="chip-count"></span></button>
      </div>
      <input id="takeSearch" type="search" />
      <button id="sortTakesBtn" type="button">Newest first</button>
    </div>
    <div id="previewScrim"></div>
    <div id="previewModal">
      <strong id="previewTitle"></strong>
      <p id="previewMeta"></p>
      <input id="previewRenameInput" />
      <button id="previewCopy"></button>
      <button id="previewFrame"></button>
      <button id="previewDownload"></button>
      <button id="previewRename"></button>
      <button id="previewRemove"></button>
      <button id="previewClose"></button>
      <button id="previewPrev"></button>
      <button id="previewNext"></button>
      <p id="previewCounter"></p>
      <p id="previewAnnounce"></p>
      <div id="previewMedia"></div>
    </div>
    <div id="toastHost"><span id="toastText"></span><button id="toastAction"></button></div>
  </main>
`;

let store: TakeStore;
let view: GalleryView;

function render(cache?: TakePersistence) {
  document.body.innerHTML = GALLERY_MARKUP;
  store = new TakeStore(cache);
  view = new GalleryView(document.querySelector('main') as HTMLElement, store);
  view.bind();
  return { root: document.querySelector('main') as HTMLElement };
}

beforeEach(() => {
  // The gallery restores its filter and sort from localStorage, so tests must
  // start from an empty store like a fresh visitor would.
  localStorage.clear();
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => `blob:test/${Math.random()}`),
    revokeObjectURL: vi.fn(),
  });
});

afterEach(() => {
  view?.unbind();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const $ = (id: string) => document.getElementById(id) as HTMLElement;

describe('GalleryView empty state', () => {
  it('shows the empty message and disables the bulk actions', () => {
    render();

    expect($('takesEmpty').classList.contains('hidden')).toBe(false);
    expect(($('downloadAllBtn') as HTMLButtonElement).disabled).toBe(true);
    expect(($('clearTakesBtn') as HTMLButtonElement).disabled).toBe(true);
    expect($('takeCount').textContent).toBe('');
  });

  it('hides the view tools until there is something to view', () => {
    render();
    const tools = document.querySelector('.takes-tools') as HTMLElement;

    // Filter chips, name search and sort toggle with an empty gallery are
    // controls with nothing behind them - the strip steps aside entirely.
    expect(tools.classList.contains('hidden')).toBe(true);

    const take = store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    expect(tools.classList.contains('hidden')).toBe(false);

    store.remove(take.id);
    expect(tools.classList.contains('hidden')).toBe(true);
  });

  it('keeps the way out of a narrowed view hidden while nothing is narrowed', () => {
    // "Show all takes" is for a view that matches nothing. A fresh empty
    // gallery has nothing to widen back to, and a listed row means there is
    // nothing to escape - the button belongs to neither.
    render();

    expect($('takesEmptyAction').classList.contains('hidden')).toBe(true);

    const take = store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    expect($('takesEmptyAction').classList.contains('hidden')).toBe(true);

    store.remove(take.id);
    expect($('takesEmptyAction').classList.contains('hidden')).toBe(true);
  });

  it('rejects markup that is missing a piece rather than half-rendering', () => {
    document.body.innerHTML = '<main><div id="takeList"></div></main>';

    expect(
      () =>
        new GalleryView(document.querySelector('main') as HTMLElement, store)
    ).toThrow(/missing #takesEmpty/);
  });
});

describe('GalleryView with takes', () => {
  it('lists a row per take', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });

    const rows = $('takeList').querySelectorAll('[data-take-id]');
    expect(rows.length).toBe(2);
  });

  it('hides the empty message and enables the bulk actions', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });

    expect($('takesEmpty').classList.contains('hidden')).toBe(true);
    expect(($('downloadAllBtn') as HTMLButtonElement).disabled).toBe(false);
    expect(($('clearTakesBtn') as HTMLButtonElement).disabled).toBe(false);
  });

  it('summarises the take count and total size', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    store.add({
      kind: 'screenshot',
      blob: new Blob(['bcd']),
      filename: 'two.png',
      formatName: 'PNG',
    });

    expect($('takeCount').textContent).toBe('2 · 4 B');
  });

  it('counts a narrowed view as a share of the gallery, never as its total', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    store.add({
      kind: 'screenshot',
      blob: new Blob(['bcd']),
      filename: 'two.png',
      formatName: 'PNG',
    });

    // Whole gallery: the plain count. The "of N" only appears when a filter
    // or a name search makes the count stop describing the gallery.
    expect($('takeCount').textContent).toBe('2 · 4 B');

    document
      .querySelector<HTMLButtonElement>(
        '.filter-chip[data-filter="screenshot"]'
      )
      ?.click();
    expect($('takeCount').textContent).toBe('1 of 2 · 3 B');
  });

  it('shows a recording with its length but a screenshot with only size', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
      durationMs: 65_000,
    });
    store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });

    const rows = $('takeList').querySelectorAll('[data-take-id]');
    const text = [...rows].map((r) => r.textContent ?? '');
    expect(text.some((t) => t.includes('01:05'))).toBe(true);
    expect(text.some((t) => t.includes('two.png'))).toBe(true);
  });

  it('stamps each row with when the take was made', () => {
    // Fake the clock only: the label names the calendar day of the take, so
    // pinning the day is what makes "Today, 14:32" deterministic (an
    // unfaked run would race local midnight twice per year).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 17, 14, 32));
    try {
      render();
      store.add({
        kind: 'screenshot',
        blob: new Blob(['b']),
        filename: 'two.png',
        formatName: 'PNG',
      });
      store.add({
        kind: 'screenshot',
        blob: new Blob(['c']),
        filename: 'old.png',
        formatName: 'PNG',
        createdAt: new Date(2025, 10, 5, 9, 7).getTime(),
      });

      const text = [...$('takeList').querySelectorAll('[data-take-id]')].map(
        (r) => r.textContent ?? ''
      );
      expect(text[0]).toContain('Today, 14:32');
      expect(text[1]).toContain('Nov 5, 2025, 09:07');
    } finally {
      vi.useRealTimers();
    }
  });

  it('rebuilds when a take is removed', () => {
    render();
    const keep = store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'keep.webm',
      formatName: 'VP9',
    });
    const gone = store.add({
      kind: 'recording',
      blob: new Blob(['b']),
      filename: 'gone.webm',
      formatName: 'VP9',
    });

    store.remove(gone.id);

    const rows = $('takeList').querySelectorAll('[data-take-id]');
    expect(rows.length).toBe(1);
    expect(rows[0].getAttribute('data-take-id')).toBe(keep.id);
  });

  it('wires the Clear button to emptying the store', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });

    // Two-step: first click arms, second empties.
    $('clearTakesBtn').click();
    $('clearTakesBtn').click();

    expect(store.count()).toBe(0);
    expect($('takeList').children.length).toBe(0);
    expect($('takesEmpty').classList.contains('hidden')).toBe(false);
  });

  it('stops listening once unbound', () => {
    render();
    view.unbind();

    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    expect($('takeList').children.length).toBe(0);
  });

  it('labels each take with when it expires', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });

    const rows = $('takeList').querySelectorAll('[data-take-id]');
    expect(rows[0].textContent).toContain('Expires in 30 days');
  });

  it('shows an older take with less time left', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
      // 25 days old with a 30-day window: 5 days remain.
      createdAt: Date.now() - 25 * 24 * 60 * 60 * 1000,
    });

    const rows = $('takeList').querySelectorAll('[data-take-id]');
    expect(rows[0].textContent).toContain('Expires in 5 days');
  });

  it('re-times expiry labels on the minute without rebuilding rows', () => {
    // A label is only honest if it keeps up: "Expires in 2 minutes" is a lie
    // within the hour if nothing re-times it. The tick must rewrite text in
    // place - replacing rows would steal focus from anyone reading them.
    vi.useFakeTimers();
    try {
      render();
      store.add({
        kind: 'recording',
        blob: new Blob(['a']),
        filename: 'one.webm',
        formatName: 'VP9',
        // 2 minutes of window left.
        createdAt: Date.now() - (TAKE_TTL_MS - 2 * 60_000),
      });

      const row = $('takeList').querySelector('[data-take-id]');
      expect(row?.textContent).toContain('Expires in 2 minutes');

      vi.advanceTimersByTime(60_000);

      expect($('takeList').querySelector('[data-take-id]')).toBe(row);
      expect(row?.textContent).toContain('Expires in 1 minute');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops re-timing once unbound', () => {
    vi.useFakeTimers();
    try {
      render();
      store.add({
        kind: 'recording',
        blob: new Blob(['a']),
        filename: 'one.webm',
        formatName: 'VP9',
        createdAt: Date.now() - (TAKE_TTL_MS - 2 * 60_000),
      });
      view.unbind();

      // Nothing to re-time - the tick must not throw over the emptied list.
      expect(() => vi.advanceTimersByTime(120_000)).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('downloadAll', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('queues every take and reports how many', () => {
    const store = new TakeStore();
    for (let i = 0; i < 3; i++) {
      store.add({
        kind: 'recording',
        blob: new Blob(['x']),
        filename: `take-${i}.webm`,
        formatName: 'VP9',
      });
    }

    expect(downloadAll(store.list())).toBe(3);
  });

  it('spaces the downloads out rather than firing them together', () => {
    // Browsers throttle parallel downloads from a single gesture, so the first
    // goes immediately and the rest are staggered behind it.
    const clicks = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    const store = new TakeStore();
    for (let i = 0; i < 3; i++) {
      store.add({
        kind: 'recording',
        blob: new Blob(['x']),
        filename: `take-${i}.webm`,
        formatName: 'VP9',
      });
    }

    downloadAll(store.list(), 250);

    vi.advanceTimersByTime(0);
    expect(clicks).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(250);
    expect(clicks).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(250);
    expect(clicks).toHaveBeenCalledTimes(3);

    clicks.mockRestore();
  });

  it('reports zero for an empty list', () => {
    expect(downloadAll([])).toBe(0);
  });
});

describe('GalleryView thumbnails', () => {
  it('shows the thumbnail picture when the take has one', () => {
    render();
    const added = store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    store.setThumbnail(added.id, new Blob(['thumb']));

    const img = $('takeList').querySelector(
      '.take-thumb img'
    ) as HTMLImageElement;
    expect(img).toBeTruthy();
    expect(img.getAttribute('src')).toBe(store.list()[0].thumbnailUrl);
    // The picture is decorative; the button carries the name.
    expect(img.alt).toBe('');
    expect(
      ($('takeList').querySelector('.take-thumb') as HTMLElement).getAttribute(
        'aria-label'
      )
    ).toBe('Preview one.webm');
  });

  it('keeps the glyph when there is no thumbnail yet', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });

    const thumbs = $('takeList').querySelectorAll('.take-thumb');
    // Newest first, so the screenshot (added second) leads.
    expect(thumbs[0].textContent).toBe('📷');
    expect(thumbs[1].textContent).toBe('🎬');
    expect($('takeList').querySelector('.take-thumb img')).toBeNull();
  });

  it('updates the row when a thumbnail lands after rendering', () => {
    // Extraction is async: the row is drawn first, the picture fills in.
    render();
    const added = store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });

    store.setThumbnail(added.id, new Blob(['thumb']));

    expect($('takeList').querySelector('.take-thumb img')).toBeTruthy();
    expect($('takeList').querySelector('.take-thumb')?.textContent).toBe('');
  });

  it('opens the preview on click and puts the take in it', () => {
    render();
    store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });

    ($('takeList').querySelector('.take-thumb') as HTMLButtonElement).click();

    expect(document.body.dataset.preview).toBe('open');
    expect($('previewTitle').textContent).toBe('two.png');
    expect($('previewMedia').querySelector('img')).toBeTruthy();
  });

  it('is a real button, so Enter opens the preview too', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });

    const thumb = $('takeList').querySelector(
      '.take-thumb'
    ) as HTMLButtonElement;
    expect(thumb.tagName).toBe('BUTTON');
    expect(thumb.type).toBe('button');

    thumb.click();
    expect(document.body.dataset.preview).toBe('open');
  });
});

describe('GalleryView hover playback', () => {
  it('plays the clip inside the thumbnail on hover, muted and without controls', () => {
    render();
    const added = store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });

    const thumb = $('takeList').querySelector('.take-thumb') as HTMLElement;
    thumb.dispatchEvent(new MouseEvent('mouseenter'));

    const video = thumb.querySelector('video') as HTMLVideoElement;
    expect(video).toBeTruthy();
    expect(video.muted).toBe(true);
    expect(video.loop).toBe(true);
    expect(video.controls).toBe(false);
    expect(video.hasAttribute('controls')).toBe(false);
    expect(video.getAttribute('src')).toBe(added.url);
  });

  it('takes the hover video back out on leave', () => {
    render();
    const added = store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    store.setThumbnail(added.id, new Blob(['thumb']));

    const thumb = $('takeList').querySelector('.take-thumb') as HTMLElement;
    thumb.dispatchEvent(new MouseEvent('mouseenter'));
    thumb.dispatchEvent(new MouseEvent('mouseleave'));

    expect(thumb.querySelector('video')).toBeNull();
    // The still underneath is undisturbed, so the next hover starts clean.
    expect(thumb.querySelector('img')).toBeTruthy();
  });

  it('does not stack a second video when the pointer fusses in and out', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });

    const thumb = $('takeList').querySelector('.take-thumb') as HTMLElement;
    thumb.dispatchEvent(new MouseEvent('mouseenter'));
    thumb.dispatchEvent(new MouseEvent('mouseenter'));

    expect(thumb.querySelectorAll('video').length).toBe(1);
  });

  it('gives screenshots nothing to play', () => {
    render();
    store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });

    const thumb = $('takeList').querySelector('.take-thumb') as HTMLElement;
    thumb.dispatchEvent(new MouseEvent('mouseenter'));

    expect(thumb.querySelector('video')).toBeNull();
  });
});

describe('GalleryView action feedback', () => {
  function addOne() {
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
  }

  it('Clear is two-step: first click arms, second clears', () => {
    render();
    addOne();
    const clear = $('clearTakesBtn') as HTMLButtonElement;

    clear.click();
    expect(clear.textContent).toBe('Confirm clear?');
    expect(clear.classList.contains('is-armed')).toBe(true);
    expect($('takeList').children.length).toBe(1); // armed, not yet cleared

    clear.click();
    expect($('takeList').children.length).toBe(0);
    expect(clear.textContent).toBe('Clear');
    expect(clear.classList.contains('is-armed')).toBe(false);
    expect($('toastText').textContent).toBe('Cleared 1 take');
  });

  it('an armed Clear reverts after a beat, never stranded', () => {
    vi.useFakeTimers();
    render();
    addOne();
    const clear = $('clearTakesBtn') as HTMLButtonElement;

    clear.click();
    expect(clear.textContent).toBe('Confirm clear?');
    vi.advanceTimersByTime(4000);
    expect(clear.textContent).toBe('Clear');
    expect(clear.classList.contains('is-armed')).toBe(false);
    vi.useRealTimers();
  });

  it('an armed Clear is discarded by any other gallery action', () => {
    render();
    addOne();
    const clear = $('clearTakesBtn') as HTMLButtonElement;

    clear.click();
    expect(clear.textContent).toBe('Confirm clear?');

    // The user moved on to something else: the destructive confirm must not
    // outlive it, or the next stray click wipes the whole gallery.
    $('sortTakesBtn').click();

    expect(clear.textContent).toBe('Clear');
    expect(clear.classList.contains('is-armed')).toBe(false);
  });

  it('an armed Clear is discarded by a keystroke that is not its confirm', () => {
    render();
    addOne();
    const clear = $('clearTakesBtn') as HTMLButtonElement;

    clear.click();
    expect(clear.textContent).toBe('Confirm clear?');

    // No click anywhere - a shortcut key or a search keystroke is just as much
    // "the user moved on" as a click is.
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'r', bubbles: true })
    );

    expect(clear.textContent).toBe('Clear');
    expect(clear.classList.contains('is-armed')).toBe(false);
  });

  it('a keystroke on the armed button itself still confirms the clear', () => {
    render();
    addOne();
    const clear = $('clearTakesBtn') as HTMLButtonElement;

    clear.click();
    // Enter on the focused button: the keydown is part of the confirm, so the
    // arm must survive it - and the click it produces clears.
    clear.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    );
    expect(clear.textContent).toBe('Confirm clear?');

    clear.click();
    expect($('takeList').children.length).toBe(0);
    expect($('toastText').textContent).toBe('Cleared 1 take');
  });

  it('removing a take reports it in the toast', () => {
    render();
    addOne();

    const remove = [...$('takeList').querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Remove'
    ) as HTMLButtonElement;
    remove.click();

    expect($('takeList').children.length).toBe(0);
    expect($('toastText').textContent).toBe('Removed one.webm');
  });

  it('Download all announces what it is doing', () => {
    render();
    addOne();
    store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });

    ($('downloadAllBtn') as HTMLButtonElement).click();
    expect($('toastText').textContent).toBe('Downloading 2 takes');
  });
});

describe('GalleryView thumbnail polish', () => {
  it('gives a recording with a still a play badge for the hover clip', () => {
    render();
    const added = store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    store.setThumbnail(added.id, new Blob(['t']));

    const thumb = $('takeList').querySelector('.take-thumb') as HTMLElement;
    expect(thumb.querySelector('.thumb-cue')).toBeTruthy();
    expect(thumb.classList.contains('is-loading')).toBe(false);
  });

  it('gives a screenshot no play badge - it has no motion', () => {
    render();
    const added = store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });
    store.setThumbnail(added.id, new Blob(['t']));

    const thumb = $('takeList').querySelector('.take-thumb') as HTMLElement;
    expect(thumb.querySelector('.thumb-cue')).toBeNull();
  });

  it('shimmers the box while a still is pending, and drops it once it lands', () => {
    render();
    const added = store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });

    // No thumbnail yet -> loading shimmer over the glyph.
    let thumb = $('takeList').querySelector('.take-thumb') as HTMLElement;
    expect(thumb.classList.contains('is-loading')).toBe(true);
    expect(thumb.textContent).toBe('📷');

    store.setThumbnail(added.id, new Blob(['t']));
    thumb = $('takeList').querySelector('.take-thumb') as HTMLElement;
    expect(thumb.classList.contains('is-loading')).toBe(false);
    expect(thumb.querySelector('img')).toBeTruthy();
  });

  it('drops the shimmer when extraction gives up, keeping the glyph', () => {
    render();
    const added = store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });

    store.setThumbnail(added.id, null);

    // The still is never coming: a plain glyph, not a shimmer that runs
    // forever claiming one is on the way.
    const thumb = $('takeList').querySelector('.take-thumb') as HTMLElement;
    expect(thumb.classList.contains('is-loading')).toBe(false);
    expect(thumb.textContent).toBe('📷');
  });

  it('shows the still even after an earlier attempt gave up', () => {
    render();
    const added = store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });

    store.setThumbnail(added.id, null);
    store.setThumbnail(added.id, new Blob(['t']));

    const thumb = $('takeList').querySelector('.take-thumb') as HTMLElement;
    expect(thumb.classList.contains('is-loading')).toBe(false);
    expect(thumb.querySelector('img')).toBeTruthy();
  });
});

describe('GalleryView expiry tone', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;

  function addAt(createdAt: number) {
    return store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
      createdAt,
    });
  }

  const expiryLabel = () =>
    $('takeList').querySelector('[data-expires-at]') as HTMLElement;

  it('keeps a take with weeks left calm', () => {
    render();
    addAt(Date.now());
    const label = expiryLabel();
    expect(label.classList.contains('take-expiry')).toBe(true);
    expect(label.classList.contains('is-soon')).toBe(false);
    expect(label.classList.contains('is-urgent')).toBe(false);
  });

  it('flags a take with hours left as soon', () => {
    render();
    addAt(Date.now() - (TAKE_TTL_MS - 3 * HOUR));
    expect(expiryLabel().classList.contains('is-soon')).toBe(true);
  });

  it('flags a take about to vanish as urgent', () => {
    render();
    addAt(Date.now() - (TAKE_TTL_MS - 30 * MIN));
    expect(expiryLabel().classList.contains('is-urgent')).toBe(true);
  });

  it('groups expiry and the actions so they wrap together on a narrow row', () => {
    render();
    addAt(Date.now());

    const row = $('takeList').querySelector('.take-row') as HTMLElement;
    const actions = row.querySelector('.take-actions') as HTMLElement;
    expect(actions).toBeTruthy();
    expect(actions.querySelector('[data-expires-at]')).toBeTruthy();
    expect(
      [...actions.querySelectorAll('button')].map((b) => b.textContent.trim())
    ).toEqual(['Keep', 'Download', 'Remove']);
  });
});

describe('GalleryView keeping takes', () => {
  function addTake(over: { createdAt?: number } = {}) {
    return store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
      ...over,
    });
  }

  const keepBtn = () =>
    $('takeList').querySelector('.take-keep') as HTMLButtonElement;
  const expiryLabel = () =>
    $('takeList').querySelector('.take-expiry') as HTMLElement;

  it('says Kept instead of counting down for a kept take', () => {
    render();
    const take = addTake({
      createdAt: Date.now() - 25 * 24 * 60 * 60 * 1000,
    });
    store.setPinned(take.id, true);

    // A kept take has no countdown left to show - and none to re-time, so
    // the minute tick must leave this label alone.
    expect(expiryLabel().textContent).toBe('Kept');
    expect(expiryLabel().hasAttribute('data-expires-at')).toBe(false);
    expect(keepBtn().textContent).toBe('Kept');
    expect(keepBtn().getAttribute('aria-pressed')).toBe('true');
  });

  it('flips a take between kept and counting down from its row button', () => {
    render();
    addTake();

    keepBtn().click();

    expect(keepBtn().getAttribute('aria-pressed')).toBe('true');
    expect(store.list()[0].pinned).toBe(true);
    expect($('takeList').textContent).toContain('Kept');

    keepBtn().click();

    expect(keepBtn().getAttribute('aria-pressed')).toBe('false');
    expect(store.list()[0].pinned).toBe(false);
    expect($('takeList').textContent).toContain('Expires in 30 days');
  });

  it('names the toggle after what it does, inside the label it shows', () => {
    // WCAG 2.5.3: the accessible name must contain the visible label text in
    // either state - the same discipline as the sort toggle (see
    // syncViewControls).
    render();
    const take = addTake();

    expect(keepBtn().getAttribute('aria-label')).toContain('Keep');

    store.setPinned(take.id, true);
    expect(keepBtn().getAttribute('aria-label')).toContain('Kept');
  });
});

describe('GalleryView focus across rebuilds', () => {
  function addTake(name = 'one.webm') {
    return store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: name,
      formatName: 'VP9',
    });
  }

  /** Every button on a take's row, in tab order. */
  const rowButtons = (id: string) => [
    ...(
      $('takeList').querySelector(`[data-take-id="${id}"]`) as HTMLElement
    ).querySelectorAll('button'),
  ];
  const buttonNamed = (id: string, label: string) =>
    rowButtons(id).find(
      (b) => b.textContent.trim() === label
    ) as HTMLButtonElement;

  it('keeps keyboard focus on the Keep toggle when the flip rebuilds the row', () => {
    render();
    const take = addTake();
    const before = buttonNamed(take.id, 'Keep');
    before.focus();
    before.click();

    // The flip is a store change, and every store change rebuilds the rows -
    // so the button the user is standing on becomes a NEW element. Focus must
    // follow it, not drop to the document body and strand the keyboard at the
    // top of the page.
    const after = buttonNamed(take.id, 'Kept');
    expect(after).not.toBe(before);
    expect(document.activeElement).toBe(after);
    expect(after.getAttribute('aria-pressed')).toBe('true');
  });

  it('holds focus on a row control when a thumbnail lands mid-read', () => {
    // Thumbnails extract asynchronously and land as a store change, so the
    // rebuild can land while someone is tabbing the rows. The row must keep
    // the keyboard exactly where it was.
    render();
    const focused = addTake('one.webm');
    const other = addTake('two.webm');
    buttonNamed(focused.id, 'Download').focus();

    store.setThumbnail(other.id, new Blob(['png']));

    expect(document.activeElement).toBe(buttonNamed(focused.id, 'Download'));
  });

  it('leaves focus outside the gallery exactly where it was', () => {
    render();
    const take = addTake();
    $('takeSearch').focus();

    store.setThumbnail(take.id, new Blob(['png']));
    store.setPinned(take.id, true);

    expect(document.activeElement).toBe($('takeSearch'));
  });

  it('never grabs focus that nothing had', () => {
    render();
    const take = addTake();

    store.setPinned(take.id, true);
    store.setThumbnail(take.id, new Blob(['png']));

    expect(document.activeElement).toBe(document.body);
  });
});

describe('GalleryView with a take the cache refused', () => {
  /** A cache that refuses every write, like a full quota or a blocked window. */
  function refusingCache(): TakePersistence {
    return {
      put: vi.fn(() => Promise.reject(new Error('quota'))),
      delete: vi.fn(() => Promise.resolve()),
      clear: vi.fn(() => Promise.resolve()),
      load: vi.fn(() => Promise.resolve([])),
    };
  }

  it('warns the row will not survive a reload instead of counting down', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(refusingCache());
    store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });

    await vi.waitFor(() => {
      expect($('takeList').textContent).toContain("Won't survive a reload");
    });
    // The label swaps its meaning, so it must not keep the expiry machinery:
    // no countdown to re-time, and the urgency of a take about to be lost.
    const label = $('takeList').querySelector('.take-expiry') as HTMLElement;
    expect(label.hasAttribute('data-expires-at')).toBe(false);
    expect(label.classList.contains('is-urgent')).toBe(true);
    warn.mockRestore();
  });

  it('goes back to counting down once a later write lands', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The cache refuses the first write only - a quota that was just freed.
    let writes = 0;
    const cache: TakePersistence = {
      put: vi.fn(() =>
        ++writes === 1 ? Promise.reject(new Error('quota')) : Promise.resolve()
      ),
      delete: vi.fn(() => Promise.resolve()),
      clear: vi.fn(() => Promise.resolve()),
      load: vi.fn(() => Promise.resolve([])),
    };
    render(cache);
    store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });
    await vi.waitFor(() => {
      expect($('takeList').textContent).toContain("Won't survive a reload");
    });

    // The rename's write-through succeeds, so the take IS cached now.
    store.rename(store.list()[0].id, 'better.png');

    await vi.waitFor(() => {
      expect($('takeList').textContent).toContain('Expires in');
    });
    warn.mockRestore();
  });
});

describe('GalleryView undo', () => {
  function addRecording(filename: string) {
    return store.add({
      kind: 'recording',
      blob: new Blob(['x']),
      filename,
      formatName: 'VP9',
    });
  }

  function clickRemove() {
    const remove = [...$('takeList').querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Remove'
    ) as HTMLButtonElement;
    remove.click();
  }

  /** Click Remove on the one row whose text names `filename`. */
  function clickRemoveFor(filename: string) {
    const row = [
      ...$('takeList').querySelectorAll<HTMLElement>('[data-take-id]'),
    ].find((r) => r.textContent?.includes(filename)) as HTMLElement;
    const remove = [...row.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Remove'
    ) as HTMLButtonElement;
    remove.click();
  }

  it('Undo puts a removed take back', () => {
    render();
    addRecording('one.webm');
    clickRemove();
    expect($('takeList').children.length).toBe(0);

    ($('toastAction') as HTMLButtonElement).click();

    expect($('takeList').children.length).toBe(1);
    expect($('takeList').textContent).toContain('one.webm');
  });

  it('Undo restores a cleared gallery in the same order', () => {
    render();
    addRecording('one.webm');
    addRecording('two.webm');

    const clear = $('clearTakesBtn') as HTMLButtonElement;
    clear.click(); // arm
    clear.click(); // clear
    expect($('takeList').children.length).toBe(0);

    ($('toastAction') as HTMLButtonElement).click();

    expect($('takeList').children.length).toBe(2);
    // Newest first: "two.webm" was added last, so it sits at the top again.
    expect($('takeList').children[0].textContent).toContain('two.webm');
    expect($('takeList').children[1].textContent).toContain('one.webm');
  });

  it('the undo toast is offered on both Remove and Clear', () => {
    render();
    addRecording('one.webm');
    clickRemove();
    expect($('toastAction').textContent).toBe('Undo');

    addRecording('two.webm');
    const clear = $('clearTakesBtn') as HTMLButtonElement;
    clear.click();
    clear.click();
    expect($('toastAction').textContent).toBe('Undo');
  });

  it('frees the removed name once the Undo offer is gone', () => {
    render();
    addRecording('one.webm');
    const two = addRecording('two.webm');
    clickRemoveFor('one.webm');

    // While the Undo is still offered the name stays held: the exact take
    // can still come back under it, so a rename lands on a suffix.
    expect(store.rename(two.id, 'one.webm')).toBe('one-2.webm');

    hideToast(); // the offer expired without being used

    // With no way back for "one.webm", the name is free again and a rename
    // onto it takes it whole - no suffix for a name nobody wears.
    expect(store.rename(two.id, 'one.webm')).toBe('one.webm');
  });

  it('frees every name once a Clear undo is gone', () => {
    render();
    addRecording('one.webm');
    addRecording('two.webm');
    const clear = $('clearTakesBtn') as HTMLButtonElement;
    clear.click(); // arm
    clear.click(); // clear

    hideToast(); // the offer expired without being used

    expect(addRecording('one.webm').filename).toBe('one.webm');
    expect(addRecording('two.webm').filename).toBe('two.webm');
  });
});

describe('GalleryView filter and sort', () => {
  function rows(): HTMLElement[] {
    return [...$('takeList').querySelectorAll<HTMLElement>('[data-take-id]')];
  }
  function clickFilter(kind: string) {
    document
      .querySelector<HTMLButtonElement>(`.filter-chip[data-filter="${kind}"]`)
      ?.click();
  }
  /** The text of a chip's count badge - null when the chip has no badge. */
  function chipCount(kind: string): string | null {
    return (
      document.querySelector(`.filter-chip[data-filter="${kind}"] .chip-count`)
        ?.textContent ?? null
    );
  }
  /** Click every visible Remove, leaving only the kinds still in the gallery. */
  function removeAllVisible() {
    for (const btn of [
      ...$('takeList').querySelectorAll<HTMLButtonElement>('button'),
    ].filter((b) => b.textContent === 'Remove')) {
      btn.click();
    }
  }

  it('filters the list down to one kind and back', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });
    store.add({
      kind: 'recording',
      blob: new Blob(['c']),
      filename: 'three.webm',
      formatName: 'VP9',
    });

    expect(rows().length).toBe(3);

    clickFilter('recording');
    expect(rows().length).toBe(2);
    expect(rows().every((r) => r.textContent?.includes('.webm'))).toBe(true);

    clickFilter('screenshot');
    expect(rows().length).toBe(1);
    expect(rows()[0].textContent).toContain('two.png');

    clickFilter('all');
    expect(rows().length).toBe(3);
  });

  it('tells each chip how much is behind it, before it is clicked', () => {
    render();
    // Blank, not "0": three zeros on a first visit is noise the empty state
    // has already explained.
    expect(chipCount('all')).toBe('');
    expect(chipCount('recording')).toBe('');
    expect(chipCount('screenshot')).toBe('');

    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    store.add({
      kind: 'recording',
      blob: new Blob(['b']),
      filename: 'two.webm',
      formatName: 'VP9',
    });
    store.add({
      kind: 'screenshot',
      blob: new Blob(['c']),
      filename: 'three.png',
      formatName: 'PNG',
    });

    expect(chipCount('all')).toBe('3');
    expect(chipCount('recording')).toBe('2');
    expect(chipCount('screenshot')).toBe('1');
  });

  it('keeps chip counts true to the whole gallery while a filter is on', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });
    store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'two.png',
      formatName: 'PNG',
    });
    store.add({
      kind: 'screenshot',
      blob: new Blob(['c']),
      filename: 'three.png',
      formatName: 'PNG',
    });

    // The chips describe the filters, not the current view: filtering to
    // recordings must not rewrite what the screenshots chip promises.
    clickFilter('recording');
    expect(chipCount('all')).toBe('3');
    expect(chipCount('recording')).toBe('1');
    expect(chipCount('screenshot')).toBe('2');

    // A kind drained to nothing reads as an honest 0, not a hidden badge -
    // the gallery still has takes, so there is a count to give.
    removeAllVisible();
    expect(chipCount('recording')).toBe('0');
    expect(chipCount('all')).toBe('2');
  });

  it('says so when a filter matches nothing, and keeps bulk actions on', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });

    clickFilter('screenshot');

    expect(rows().length).toBe(0);
    expect($('takesEmpty').classList.contains('hidden')).toBe(false);
    expect($('takesEmpty').textContent).toContain('filter');
    // The bulk actions act on the whole gallery, so they stay enabled.
    expect(($('downloadAllBtn') as HTMLButtonElement).disabled).toBe(false);
    expect(($('clearTakesBtn') as HTMLButtonElement).disabled).toBe(false);
  });

  it('offers one click back to the whole gallery when the filter matches nothing', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });

    clickFilter('screenshot');
    expect($('takesEmptyAction').classList.contains('hidden')).toBe(false);

    $('takesEmptyAction').click();

    // The rows the filter was hiding are listed again, and the widened view is
    // the user's own pick - stored like the All chip click it stands in for.
    expect(rows().length).toBe(1);
    expect(rows()[0].textContent).toContain('one.webm');
    expect(localStorage.getItem('html-screen-recorder:galleryFilter')).toBe(
      'all'
    );
    // The button goes away with the dead end it was escaping...
    expect($('takesEmptyAction').classList.contains('hidden')).toBe(true);
    // ...and focus lands on the control that now describes the view, not on
    // the detached button that was just pressed.
    expect(document.activeElement).toBe(
      document.querySelector('.filter-chip[data-filter="all"]')
    );
  });

  it('toggles the sort between newest-first and oldest-first', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'early.webm',
      formatName: 'VP9',
      createdAt: 1000,
    });
    store.add({
      kind: 'recording',
      blob: new Blob(['b']),
      filename: 'late.webm',
      formatName: 'VP9',
      createdAt: 3000,
    });

    // Newest first by default.
    expect(rows()[0].textContent).toContain('late.webm');
    // The visible label names the current order, and the accessible name must
    // contain it (WCAG 2.5.3) while still saying what the button does - a bare
    // "Toggle sort order" name superseded the label in the accessibility tree
    // and left the state unannounced in both directions.
    expect($('sortTakesBtn').getAttribute('aria-label')).toBe(
      'Toggle sort order (Newest first)'
    );

    ($('sortTakesBtn') as HTMLButtonElement).click();
    expect(rows()[0].textContent).toContain('early.webm');
    expect($('sortTakesBtn').textContent).toContain('Oldest');
    expect($('sortTakesBtn').getAttribute('aria-label')).toBe(
      'Toggle sort order (Oldest first)'
    );

    ($('sortTakesBtn') as HTMLButtonElement).click();
    expect(rows()[0].textContent).toContain('late.webm');
    expect($('sortTakesBtn').textContent).toContain('Newest');
    expect($('sortTakesBtn').getAttribute('aria-label')).toBe(
      'Toggle sort order (Newest first)'
    );
  });

  it('restores the filter and sort the user last chose', () => {
    localStorage.setItem('html-screen-recorder:galleryFilter', 'screenshot');
    localStorage.setItem('html-screen-recorder:gallerySort', 'oldest');
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'clip.webm',
      formatName: 'VP9',
      createdAt: 1000,
    });
    store.add({
      kind: 'screenshot',
      blob: new Blob(['b']),
      filename: 'early.png',
      formatName: 'PNG',
      createdAt: 2000,
    });
    store.add({
      kind: 'screenshot',
      blob: new Blob(['c']),
      filename: 'late.png',
      formatName: 'PNG',
      createdAt: 3000,
    });

    // The screenshots chip is pressed and only its rows show, oldest first.
    expect(rows().length).toBe(2);
    expect(rows()[0].textContent).toContain('early.png');
    expect($('sortTakesBtn').textContent).toContain('Oldest');
    // A restored order must reach the accessible name too, not just the label.
    expect($('sortTakesBtn').getAttribute('aria-label')).toBe(
      'Toggle sort order (Oldest first)'
    );
    expect(
      document
        .querySelector('.filter-chip[data-filter="screenshot"]')
        ?.getAttribute('aria-pressed')
    ).toBe('true');
    expect(
      document
        .querySelector('.filter-chip[data-filter="all"]')
        ?.getAttribute('aria-pressed')
    ).toBe('false');
  });

  it('stores the filter and sort as the user picks them', () => {
    render();
    store.add({
      kind: 'recording',
      blob: new Blob(['a']),
      filename: 'one.webm',
      formatName: 'VP9',
    });

    clickFilter('recording');
    expect(localStorage.getItem('html-screen-recorder:galleryFilter')).toBe(
      'recording'
    );

    ($('sortTakesBtn') as HTMLButtonElement).click();
    expect(localStorage.getItem('html-screen-recorder:gallerySort')).toBe(
      'oldest'
    );
  });
});

describe('GalleryView search', () => {
  function rows(): HTMLElement[] {
    return [...$('takeList').querySelectorAll<HTMLElement>('[data-take-id]')];
  }
  /** Type into the search box the way the user does: set the value, fire input. */
  function type(query: string) {
    const input = $('takeSearch') as HTMLInputElement;
    input.value = query;
    input.dispatchEvent(new Event('input'));
  }
  function add(kind: 'recording' | 'screenshot', filename: string) {
    return store.add({
      kind,
      blob: new Blob([filename]),
      filename,
      formatName: kind === 'recording' ? 'VP9' : 'PNG',
    });
  }

  beforeEach(() => {
    // jsdom has no layout, so the reveal jump needs the same stub the reveal
    // suite installs - without it reveal() throws on scrollIntoView.
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value() {},
    });
  });

  it('narrows the rows to filename matches, case-insensitively', () => {
    render();
    add('recording', 'demo-take.webm');
    add('screenshot', 'Other.PNG');
    add('screenshot', 'third.png');

    type('demo');
    expect(rows().length).toBe(1);
    expect(rows()[0].textContent).toContain('demo-take.webm');

    // Matching is case-blind on both sides: capitals in the name find it too.
    type('OTHER');
    expect(rows().length).toBe(1);
    expect(rows()[0].textContent).toContain('Other.PNG');

    type('');
    expect(rows().length).toBe(3);
  });

  it('stacks with the kind filter instead of replacing it', () => {
    render();
    add('recording', 'one.webm');
    add('recording', 'two.webm');
    add('screenshot', 'three.png');

    document
      .querySelector<HTMLButtonElement>('.filter-chip[data-filter="recording"]')
      ?.click();
    type('two');

    expect(rows().length).toBe(1);
    expect(rows()[0].textContent).toContain('two.webm');

    // A query on top of a filter narrows further, and the count keeps naming
    // the whole gallery behind it.
    expect($('takeCount').textContent).toBe('1 of 3 · 8 B');

    // The chip counts keep describing the whole gallery, query or not.
    expect(
      document.querySelector(
        '.filter-chip[data-filter="screenshot"] .chip-count'
      )?.textContent
    ).toBe('1');
  });

  it('counts only the matches and names the query when none match', () => {
    render();
    add('recording', 'one.webm');
    add('screenshot', 'two.png');

    type('two');
    // Narrowed by the query, so the count is a share of the gallery - "1 of
    // 2" cannot be misread as a gallery of one.
    expect($('takeCount').textContent).toBe('1 of 2 · 7 B');

    type('zzz');
    expect(rows().length).toBe(0);
    expect($('takesEmpty').classList.contains('hidden')).toBe(false);
    // The dead end names the query, so a typo is visible at a glance.
    expect($('takesEmpty').textContent).toContain('"zzz"');
    // The bulk actions act on the whole gallery, so they stay enabled.
    expect(($('downloadAllBtn') as HTMLButtonElement).disabled).toBe(false);
    expect(($('clearTakesBtn') as HTMLButtonElement).disabled).toBe(false);
  });

  it('offers one click back to everything when the query matches nothing', () => {
    render();
    add('recording', 'one.webm');
    add('screenshot', 'two.png');

    type('zzz');
    expect($('takesEmptyAction').classList.contains('hidden')).toBe(false);

    $('takesEmptyAction').click();

    // Every row is back, the query is gone with the dead end, and the button
    // that made the jump has nothing left to jump out of.
    expect(rows().length).toBe(2);
    expect(($('takeSearch') as HTMLInputElement).value).toBe('');
    expect($('takesEmptyAction').classList.contains('hidden')).toBe(true);
  });

  it('drops a narrowed filter along with the query when going back', () => {
    render();
    add('recording', 'one.webm');
    add('screenshot', 'two.png');

    document
      .querySelector<HTMLButtonElement>(
        '.filter-chip[data-filter="screenshot"]'
      )
      ?.click();
    type('zzz');
    expect($('takesEmptyAction').classList.contains('hidden')).toBe(false);

    $('takesEmptyAction').click();

    expect(rows().length).toBe(2);
    expect(
      document
        .querySelector('.filter-chip[data-filter="all"]')
        ?.classList.contains('is-active')
    ).toBe(true);
    expect(localStorage.getItem('html-screen-recorder:galleryFilter')).toBe(
      'all'
    );
  });

  it('reveal() clears a query that would hide the row it jumps to', () => {
    render();
    const hidden = add('recording', 'one.webm');
    add('screenshot', 'two.png');
    type('two');
    expect(rows().length).toBe(1);

    view.reveal(hidden.id);

    expect(rows().length).toBe(2);
    expect(rows().some((r) => r.textContent?.includes('one.webm'))).toBe(true);
    expect(($('takeSearch') as HTMLInputElement).value).toBe('');
  });

  it('drops the query when the last take goes, so it cannot filter later ones', () => {
    render();
    const only = add('recording', 'one.webm');
    type('one');
    expect(rows().length).toBe(1);

    store.remove(only.id);

    // The strip is gone with the takes; a query outliving it would silently
    // filter the next take behind an invisible search box.
    expect(($('takeSearch') as HTMLInputElement).value).toBe('');
    expect(
      (
        document.querySelector('.takes-tools') as HTMLElement
      ).classList.contains('hidden')
    ).toBe(true);

    // A take whose name never matched the dropped query shows up fine.
    add('screenshot', 'two.png');
    expect(rows().length).toBe(1);
    expect(rows()[0].textContent).toContain('two.png');
    expect(
      (
        document.querySelector('.takes-tools') as HTMLElement
      ).classList.contains('hidden')
    ).toBe(false);
  });

  it('focusSearch puts the keyboard in the search box', () => {
    render();
    add('screenshot', 'one.png');

    view.focusSearch();

    expect(document.activeElement).toBe($('takeSearch'));
  });

  it('focusSearch is inert while the gallery is empty', () => {
    // The search box rides the tools strip, which steps aside with the takes:
    // focusing a hidden control would leave the press answering nothing.
    render();

    view.focusSearch();

    expect(document.activeElement).not.toBe($('takeSearch'));
  });
});

describe('GalleryView preview follows the visible rows', () => {
  /** The dialog pages through what is on screen - same filter, same sort. */
  function rows(): HTMLElement[] {
    return [...$('takeList').querySelectorAll<HTMLElement>('[data-take-id]')];
  }
  function clickFilter(kind: string) {
    document
      .querySelector<HTMLButtonElement>(`.filter-chip[data-filter="${kind}"]`)
      ?.click();
  }
  function add(
    kind: 'recording' | 'screenshot',
    filename: string,
    createdAt: number
  ) {
    return store.add({
      kind,
      blob: new Blob([filename]),
      filename,
      formatName: kind === 'recording' ? 'VP9' : 'PNG',
      createdAt,
    });
  }

  it('pages through the filtered rows and counts only them', () => {
    render();
    add('screenshot', 'shot-a.png', 300);
    add('recording', 'clip-b.webm', 200);
    add('screenshot', 'shot-c.png', 100);

    clickFilter('screenshot');
    rows()[0].querySelector<HTMLButtonElement>('.take-thumb')?.click();

    expect($('previewTitle').textContent).toBe('shot-a.png');
    expect($('previewCounter').textContent).toBe('1 / 2');

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
    );
    expect($('previewTitle').textContent).toBe('shot-c.png');
    expect($('previewCounter').textContent).toBe('2 / 2');
  });

  it('follows the sort order the rows are in', () => {
    render();
    add('screenshot', 'early.png', 100);
    add('screenshot', 'late.png', 300);
    ($('sortTakesBtn') as HTMLButtonElement).click(); // oldest first

    rows()[0].querySelector<HTMLButtonElement>('.take-thumb')?.click();
    expect($('previewTitle').textContent).toBe('early.png');

    ($('previewNext') as HTMLButtonElement).click();
    expect($('previewTitle').textContent).toBe('late.png');
    expect($('previewCounter').textContent).toBe('2 / 2');
  });
});

describe('GalleryView reveal', () => {
  /** jsdom implements no scrolling: record what would have scrolled instead. */
  const scrolled: HTMLElement[] = [];
  const scrolls: (ScrollIntoViewOptions | undefined)[] = [];

  function rows(): HTMLElement[] {
    return [...$('takeList').querySelectorAll<HTMLElement>('[data-take-id]')];
  }

  function freshRow(): HTMLElement | undefined {
    return rows().find((r) => r.classList.contains('is-fresh'));
  }

  function addTake(kind: 'recording' | 'screenshot', filename: string) {
    return store.add({
      kind,
      blob: new Blob(['x']),
      filename,
      formatName: kind === 'recording' ? 'VP9' : 'PNG',
    });
  }

  beforeEach(() => {
    scrolled.length = 0;
    scrolls.length = 0;
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value(this: HTMLElement, options?: ScrollIntoViewOptions) {
        scrolled.push(this);
        scrolls.push(options);
      },
    });
  });

  it('marks the row it points at, and only that row', () => {
    render();
    const first = addTake('recording', 'one.webm');
    addTake('screenshot', 'two.png');

    view.reveal(first.id);

    expect(freshRow()?.dataset.takeId).toBe(first.id);
    expect(rows().filter((r) => r.classList.contains('is-fresh')).length).toBe(
      1
    );
  });

  it('brings that row into view with as little scrolling as it can', () => {
    render();
    const take = addTake('recording', 'one.webm');

    view.reveal(take.id);

    expect(scrolled.length).toBe(1);
    expect(scrolled[0].dataset.takeId).toBe(take.id);
    expect(scrolls[0]).toEqual({ block: 'nearest' });
  });

  it('keeps the mark when the rows are rebuilt underneath it', () => {
    render();
    const first = addTake('recording', 'one.webm');
    view.reveal(first.id);

    // A thumbnail landing re-renders the whole list; the highlight must not
    // vanish with the element it happened to be painted on.
    addTake('screenshot', 'two.png');

    expect(freshRow()?.dataset.takeId).toBe(first.id);
  });

  it('widens the filter when the current view would hide the take', () => {
    render();
    const clip = addTake('recording', 'one.webm');
    addTake('screenshot', 'two.png');
    document
      .querySelector<HTMLButtonElement>(
        '.filter-chip[data-filter="screenshot"]'
      )
      ?.click();
    expect(rows().length).toBe(1);

    view.reveal(clip.id);

    expect(rows().map((r) => r.dataset.takeId)).toContain(clip.id);
    expect(freshRow()?.dataset.takeId).toBe(clip.id);
    expect(
      document
        .querySelector('.filter-chip[data-filter="all"]')
        ?.getAttribute('aria-pressed')
    ).toBe('true');
  });

  it('ignores an id that is not in the gallery', () => {
    render();
    addTake('recording', 'one.webm');

    view.reveal('nope');

    expect(freshRow()).toBeUndefined();
    expect(scrolled.length).toBe(0);
  });

  it('leaves the stored filter alone when it widens the view', () => {
    render();
    const clip = addTake('recording', 'one.webm');
    addTake('screenshot', 'two.png');
    document
      .querySelector<HTMLButtonElement>(
        '.filter-chip[data-filter="screenshot"]'
      )
      ?.click();

    // The widening is a courtesy to show the take, not a user choice: the
    // filter they picked must still be the one restored on the next visit.
    view.reveal(clip.id);

    expect(rows().map((r) => r.dataset.takeId)).toContain(clip.id);
    expect(localStorage.getItem('html-screen-recorder:galleryFilter')).toBe(
      'screenshot'
    );
  });

  it('drops the highlight after a beat, never stranding it', () => {
    vi.useFakeTimers();
    try {
      render();
      const take = addTake('recording', 'one.webm');

      view.reveal(take.id);
      expect(freshRow()?.dataset.takeId).toBe(take.id);

      vi.advanceTimersByTime(4000);
      expect(freshRow()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
