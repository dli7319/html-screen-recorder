import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TakePreview } from './preview-modal';
import { Take, TakeStore } from './takes';
import { runCountdown } from './countdown';
import { captureFrame } from './screenshot';

/**
 * Only the capture is faked: it needs a decoding video and a real canvas,
 * neither of which jsdom has. The output plumbing under test - the download,
 * the name, the reports - stays real.
 */
vi.mock('./screenshot', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./screenshot')>();
  return { ...actual, captureFrame: vi.fn() };
});

const PREVIEW_MARKUP = `
  <main>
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

/**
 * jsdom has no createObjectURL; the store makes URLs for every take, so the
 * same stub the store tests use stands in here.
 */
beforeEach(() => {
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => `blob:test/${Math.random()}`),
    revokeObjectURL: vi.fn(),
  });
  document.body.innerHTML = PREVIEW_MARKUP;
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

let store: TakeStore;
let preview: TakePreview;

function setup() {
  // Unbind the previous test's dialog first. Its keydown handler is on
  // `document` and outlives the test's DOM, so a stale instance would still
  // answer events for this test (including preventDefault-ing the arrows).
  preview?.unbind();
  store = new TakeStore();
  preview = new TakePreview(document, store);
  preview.bind();
}

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const media = () => $('previewMedia');

function addRecording(): Take {
  return store.add({
    kind: 'recording',
    blob: new Blob(['vid']),
    filename: 'clip.webm',
    formatName: 'VP9',
  });
}

function addScreenshot(): Take {
  return store.add({
    kind: 'screenshot',
    blob: new Blob(['img']),
    filename: 'shot.png',
    formatName: 'PNG',
  });
}

describe('TakePreview.open', () => {
  it('shows a recording as a video sourced from the take', () => {
    setup();
    const take = addRecording();

    preview.open(take);

    const video = media().querySelector('video') as HTMLVideoElement;
    expect(video).toBeTruthy();
    expect(video.getAttribute('src')).toBe(take.url);
    expect(video.controls).toBe(true);
    expect(media().querySelector('img')).toBeNull();
  });

  it('shows a screenshot as an image sourced from the take', () => {
    setup();
    const take = addScreenshot();

    preview.open(take);

    const img = media().querySelector('img') as HTMLImageElement;
    expect(img).toBeTruthy();
    expect(img.getAttribute('src')).toBe(take.url);
    expect(img.alt).toBe(take.filename);
    expect(media().querySelector('video')).toBeNull();
  });

  it('uses the thumbnail as the video poster and titles the dialog', () => {
    setup();
    const take = addRecording();
    store.setThumbnail(take.id, new Blob(['thumb']));

    preview.open(store.list()[0]);

    const video = media().querySelector('video') as HTMLVideoElement;
    expect(video.getAttribute('poster')).toBe(store.list()[0].thumbnailUrl);
    expect($('previewTitle').textContent).toBe('clip.webm');
  });

  it('shows the take facts under its filename', () => {
    setup();
    store.add({
      kind: 'recording',
      blob: new Blob(['vid']),
      filename: 'clip.webm',
      formatName: 'VP9',
      durationMs: 83_000,
      createdAt: new Date(2026, 10, 17, 14, 32).getTime(),
    });

    preview.open(store.list()[0]);

    // Length first, then size and container - the same facts line the gallery
    // row carries (takeFacts). The day words belong to formatWhen, pinned
    // there, so they are only asked to be present here.
    expect($('previewMeta').textContent).toMatch(/^01:23 · 3 B · VP9 · /);
  });

  it('replaces rather than stacks when opened again', () => {
    setup();
    preview.open(addRecording());
    preview.open(addScreenshot());

    expect(media().children.length).toBe(1);
    expect(media().querySelector('video')).toBeNull();
  });

  it('sizes the media box from the clip itself, not the video default', () => {
    // The bug this guards: a <video> is 300x150 until its metadata arrives -
    // which for MediaRecorder MP4s can be at play time - so a dialog sized
    // from content opened tiny and jumped on play. The box is sized from the
    // aspect instead, so it must be set from whatever knows the shape.
    setup();
    const take = addRecording();
    preview.open(take);

    const video = media().querySelector('video') as HTMLVideoElement;
    Object.defineProperty(video, 'videoWidth', { value: 1280 });
    Object.defineProperty(video, 'videoHeight', { value: 720 });
    video.dispatchEvent(new Event('loadedmetadata'));

    expect(video.style.getPropertyValue('--preview-ar')).toBe('1280 / 720');
    expect(video.style.getPropertyValue('--preview-ar-k')).toBe(
      String(1280 / 720)
    );
  });

  it('takes the aspect from the thumbnail before any metadata lands', () => {
    // The thumbnail is cut from the clip, so its shape is the clip's shape -
    // available the moment the dialog opens, far ahead of video metadata.
    const probes: FakeImage[] = [];
    class FakeImage {
      naturalWidth = 0;
      naturalHeight = 0;
      private listeners: Record<string, () => void> = {};
      addEventListener(type: string, fn: () => void) {
        this.listeners[type] = fn;
      }
      set src(_value: string) {
        probes.push(this);
      }
      load(width: number, height: number) {
        this.naturalWidth = width;
        this.naturalHeight = height;
        this.listeners['load']?.();
      }
    }
    vi.stubGlobal('Image', FakeImage);

    setup();
    const take = addRecording();
    store.setThumbnail(take.id, new Blob(['thumb']));
    preview.open(store.list()[0]);

    expect(probes.length).toBe(1);
    probes[0].load(640, 360);

    const video = media().querySelector('video') as HTMLVideoElement;
    expect(video.style.getPropertyValue('--preview-ar')).toBe('640 / 360');
    vi.unstubAllGlobals();
  });

  it('ignores a thumbnail probe that answers for a take already replaced', () => {
    const probes: FakeImage[] = [];
    class FakeImage {
      naturalWidth = 0;
      naturalHeight = 0;
      private listeners: Record<string, () => void> = {};
      addEventListener(type: string, fn: () => void) {
        this.listeners[type] = fn;
      }
      set src(_value: string) {
        probes.push(this);
      }
      load(width: number, height: number) {
        this.naturalWidth = width;
        this.naturalHeight = height;
        this.listeners['load']?.();
      }
    }
    vi.stubGlobal('Image', FakeImage);

    setup();
    const first = addRecording();
    store.setThumbnail(first.id, new Blob(['thumb']));
    preview.open(store.list()[0]);
    preview.open(addScreenshot());

    // The stale probe must not touch the screenshot now on screen.
    probes[0].load(640, 360);
    expect(media().querySelector('video')).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe('TakePreview closing', () => {
  it('closes from the close button, the scrim, and Escape', () => {
    setup();
    const take = addRecording();
    preview.open(take);
    expect(document.body.dataset.preview).toBe('open');

    $('previewClose').click();
    expect(document.body.dataset.preview).toBe('closed');

    preview.open(take);
    $('previewScrim').click();
    expect(document.body.dataset.preview).toBe('closed');

    preview.open(take);
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(document.body.dataset.preview).toBe('closed');
  });

  it('clears the media so a closed clip cannot keep playing', () => {
    setup();
    const take = addRecording();
    preview.open(take);
    const video = media().querySelector('video') as HTMLVideoElement;
    const pause = vi.spyOn(video, 'pause').mockImplementation(() => {});

    preview.close();

    expect(pause).toHaveBeenCalled();
    expect(media().children.length).toBe(0);
  });

  it('returns focus to whatever opened it', () => {
    setup();
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();

    preview.open(addRecording(), opener);
    expect(document.activeElement).toBe($('previewClose'));

    preview.close();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('does nothing when already closed', () => {
    setup();
    // The body flag is shared page state: it may read 'closed' from a previous
    // test's teardown. What matters is that close() leaves it untouched.
    const before = document.body.dataset.preview;

    expect(() => preview.close()).not.toThrow();

    expect(document.body.dataset.preview).toBe(before);
  });
});

describe('TakePreview closing while a countdown runs', () => {
  // Escape is shared with the countdown; while a count is on it owns the key
  // (the shortcuts layer cancels it), so the dialog waits for the next press
  // instead of closing as collateral on the same keypress.

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    // Drain any countdown left ticking so its claim on Escape cannot leak
    // into the tests that follow.
    vi.runAllTimers();
    vi.useRealTimers();
  });

  it('keeps the dialog open on the Escape that cancels the countdown', () => {
    setup();
    const take = addRecording();
    preview.open(take);

    const countdown = runCountdown({ seconds: 3, onDone: vi.fn() });
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(document.body.dataset.preview).toBe('open');

    // The count is gone now (the shortcuts layer cancelled it on that press),
    // so the next Escape belongs to the dialog.
    countdown.cancel();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(document.body.dataset.preview).toBe('closed');
  });

  it('closes again once the countdown ends on its own', () => {
    setup();
    const take = addRecording();
    preview.open(take);

    runCountdown({ seconds: 1, onDone: vi.fn() });
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(document.body.dataset.preview).toBe('open');

    vi.advanceTimersByTime(1000);
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(document.body.dataset.preview).toBe('closed');
  });
});

describe('TakePreview with store changes', () => {
  it('closes itself when the take it shows is removed', () => {
    setup();
    const take = addRecording();
    preview.open(take);

    store.remove(take.id);

    expect(document.body.dataset.preview).toBe('closed');
    expect(media().children.length).toBe(0);
  });

  it('closes itself when the store is cleared', () => {
    setup();
    preview.open(addRecording());

    store.clear();

    expect(document.body.dataset.preview).toBe('closed');
  });

  it('closes without throwing when unbound first and removed after', () => {
    // The handlers are gone; the take vanishing must still leave the store
    // working and the next open() clean.
    setup();
    const take = addRecording();
    preview.open(take);
    preview.unbind();
    expect(() => store.remove(take.id)).not.toThrow();
  });

  it('catches up the poster when a thumbnail lands mid-preview', () => {
    setup();
    const take = addRecording();
    preview.open(take);
    expect(
      (media().querySelector('video') as HTMLVideoElement).getAttribute(
        'poster'
      )
    ).toBeNull();

    store.setThumbnail(take.id, new Blob(['thumb']));

    const video = media().querySelector('video') as HTMLVideoElement;
    expect(video.getAttribute('poster')).toBe(store.list()[0].thumbnailUrl);
  });
});

describe('TakePreview download', () => {
  it('downloads the take it is showing under its filename', () => {
    const saved: string[] = [];
    const clicks = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        saved.push(this.download);
      });
    setup();
    const take = addRecording();
    preview.open(take);

    $('previewDownload').click();

    expect(saved).toEqual(['clip.webm']);
    clicks.mockRestore();
  });

  it('downloads nothing when the take is already gone', () => {
    const clicks = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    setup();
    const take = addRecording();
    preview.open(take);
    store.remove(take.id);

    $('previewDownload').click();

    expect(clicks).not.toHaveBeenCalled();
    clicks.mockRestore();
  });
});

describe('TakePreview navigation', () => {
  it('hides the nav and shows no count for a single take', () => {
    setup();
    preview.open(addRecording());

    expect($('previewCounter').textContent).toBe('');
    expect($('previewPrev').classList.contains('hidden')).toBe(true);
    expect($('previewNext').classList.contains('hidden')).toBe(true);
  });

  it('shows position and steps forward with the next button', () => {
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[0]);

    expect($('previewCounter').textContent).toBe('1 / 2');
    expect(($('previewPrev') as HTMLButtonElement).disabled).toBe(true);
    expect(($('previewNext') as HTMLButtonElement).disabled).toBe(false);

    ($('previewNext') as HTMLButtonElement).click();
    expect($('previewCounter').textContent).toBe('2 / 2');
    expect(($('previewPrev') as HTMLButtonElement).disabled).toBe(false);
    expect(($('previewNext') as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps the facts line with the take it steps to', () => {
    // The facts identify the take as much as the filename does; stepping
    // without them would caption the new take with the old one's numbers.
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[0]);

    expect($('previewMeta').textContent).toContain('PNG');

    ($('previewNext') as HTMLButtonElement).click();
    expect($('previewMeta').textContent).toContain('VP9');
  });

  it('steps with the arrow keys', () => {
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[0]);

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
    );
    expect($('previewCounter').textContent).toBe('2 / 2');

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })
    );
    expect($('previewCounter').textContent).toBe('1 / 2');
  });

  it('jumps straight to the ends with the Home and End keys', () => {
    setup();
    addRecording();
    addScreenshot();
    addScreenshot();
    preview.open(store.list()[0]);

    const press = (key: string) =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true })
      );

    press('End');
    expect($('previewCounter').textContent).toBe('3 / 3');
    expect($('previewTitle').textContent).toBe(store.list()[2].filename);

    press('Home');
    expect($('previewCounter').textContent).toBe('1 / 3');
    expect($('previewTitle').textContent).toBe(store.list()[0].filename);
  });

  it('pressing End on the last take leaves the take alone', () => {
    // Re-opening the same take would tear down and rebuild its media - a clip
    // under the user's hands would restart from the top on every End.
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[1]); // clip.webm sits at the end of the view
    const video = media().querySelector('video');

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'End', bubbles: true })
    );

    expect(media().querySelector('video')).toBe(video);
    expect($('previewCounter').textContent).toBe('2 / 2');
    expect($('previewTitle').textContent).toBe('clip.webm');
  });

  it('leaves Home and End to the player while it has focus', () => {
    // The player's own use for them is seeking to the clip's first and last
    // frame; paging the gallery away on those presses would break it - the
    // same rule the arrows follow.
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[1]);
    const video = media().querySelector('video') as HTMLVideoElement;

    const press = (key: string) => {
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      });
      video.dispatchEvent(event);
      return event;
    };

    expect(press('Home').defaultPrevented).toBe(false);
    expect(press('End').defaultPrevented).toBe(false);
    // Neither press moved the dialog: the clip is still the open take.
    expect($('previewCounter').textContent).toBe('2 / 2');
    expect($('previewTitle').textContent).toBe('clip.webm');
  });

  it('leaves the arrow keys to the player while it has focus', () => {
    // The player's own use for the arrows is seeking; navigating away from a
    // clip mid-seek made the preview unwatchable from the keyboard.
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[1]);
    const video = media().querySelector('video') as HTMLVideoElement;

    const press = (key: string) => {
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      });
      video.dispatchEvent(event);
      return event;
    };

    expect(press('ArrowRight').defaultPrevented).toBe(false);
    expect(press('ArrowLeft').defaultPrevented).toBe(false);
    // Neither press moved the dialog: the clip is still the open take.
    expect($('previewCounter').textContent).toBe('2 / 2');
    expect($('previewTitle').textContent).toBe('clip.webm');
  });

  it('still navigates when focus is on a still', () => {
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[0]);
    const img = media().querySelector('img') as HTMLImageElement;

    const event = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    img.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect($('previewCounter').textContent).toBe('2 / 2');
    expect($('previewTitle').textContent).toBe('clip.webm');
  });

  it('closes on Escape from the player too', () => {
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[1]);
    const video = media().querySelector('video') as HTMLVideoElement;

    video.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );

    expect($('previewModal').getAttribute('aria-hidden')).toBe('true');
  });

  it('reports the open take at its own position', () => {
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[1]);

    expect($('previewCounter').textContent).toBe('2 / 2');
    expect(($('previewPrev') as HTMLButtonElement).disabled).toBe(false);
    expect(($('previewNext') as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps the media in step with the position', () => {
    setup();
    addRecording();
    const shot = addScreenshot();
    preview.open(store.list()[0]);
    expect($('previewTitle').textContent).toBe(shot.filename);

    ($('previewNext') as HTMLButtonElement).click();
    expect($('previewTitle').textContent).toBe('clip.webm');
  });
});

describe('TakePreview announcements', () => {
  const spoken = () => $('previewAnnounce').textContent;

  it('says which take is on screen and its position when it opens', () => {
    // The dialog swaps its contents in place, which used to fire silently: a
    // screen-reader user stepping through takes had no word that anything
    // changed, and even the first open never said which take it held.
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[0]); // the screenshot is newest

    expect(spoken()).toBe('Take 1 of 2: shot.png');
  });

  it('says just the name when the gallery holds one take', () => {
    // A "1 of 1" position is noise, not information.
    setup();
    preview.open(addRecording());

    expect(spoken()).toBe('clip.webm');
  });

  it('speaks again each time the dialog pages', () => {
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[0]);

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
    );
    expect(spoken()).toBe('Take 2 of 2: clip.webm');

    ($('previewPrev') as HTMLButtonElement).click();
    expect(spoken()).toBe('Take 1 of 2: shot.png');
  });

  it('announces the take a removal lands on', () => {
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[0]); // the screenshot

    ($('previewRemove') as HTMLButtonElement).click();

    // The curate flow steps to the next take; where it landed must be said.
    expect($('previewTitle').textContent).toBe('clip.webm');
    expect(spoken()).toBe('clip.webm');
  });

  it('stays quiet while the same take stays on screen', () => {
    // A thumbnail landing is not news about which take is showing - a live
    // region that re-speaks on every store change chatters over the user.
    setup();
    const take = addRecording();
    preview.open(take);
    const before = spoken();

    store.setThumbnail(take.id, new Blob(['thumb']));

    expect(spoken()).toBe(before);
  });

  it('leaves a rename to the toast instead of re-speaking the take', () => {
    setup();
    preview.open(addScreenshot());
    const before = spoken();

    ($('previewRename') as HTMLButtonElement).click();
    const input = $('previewRenameInput') as HTMLInputElement;
    input.value = 'demo';
    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      })
    );

    expect($('toastText').textContent).toBe('Renamed to demo.png');
    expect(spoken()).toBe(before);
  });

  it('clears the line on close so the same take speaks again on reopen', () => {
    // A live region only announces a change: text left standing would make
    // the next open of the very same take silent.
    setup();
    const take = addRecording();
    preview.open(take);
    expect(spoken()).toBe('clip.webm');

    ($('previewClose') as HTMLButtonElement).click();
    expect(spoken()).toBe('');

    preview.open(take);
    expect(spoken()).toBe('clip.webm');
  });
});

describe('TakePreview remove', () => {
  it('steps to the next take after removing one', () => {
    setup();
    addRecording();
    const shot = addScreenshot();
    preview.open(store.list()[0]); // the screenshot is newest
    expect($('previewTitle').textContent).toBe(shot.filename);

    ($('previewRemove') as HTMLButtonElement).click();

    expect(store.count()).toBe(1);
    // Curate flow: still open, now showing the remaining take.
    expect(document.body.dataset.preview).toBe('open');
    expect($('previewTitle').textContent).toBe('clip.webm');
  });

  it('closes the dialog when the last take is removed', () => {
    setup();
    preview.open(addRecording());

    ($('previewRemove') as HTMLButtonElement).click();
    expect(store.count()).toBe(0);
    expect(document.body.dataset.preview).toBe('closed');
  });
});

describe('TakePreview view order', () => {
  /**
   * The gallery can show a filtered, re-sorted slice of the store. The dialog
   * is handed that slice so prev/next and the counter follow the rows the
   * user is actually paging through - these tests pin that the navigation
   * never leaks into takes the view does not show, in an order it did not
   * ask for.
   */
  function addTake(
    kind: 'recording' | 'screenshot',
    filename: string,
    createdAt: number
  ): Take {
    return store.add({
      kind,
      blob: new Blob([filename]),
      filename,
      formatName: kind === 'recording' ? 'VP9' : 'PNG',
      createdAt,
    });
  }

  function setupOrdered(order: () => readonly Take[]) {
    store = new TakeStore();
    preview = new TakePreview(document, store, order);
    preview.bind();
  }

  // The gallery view orders by creation time, so the test's slice does too.
  const screenshots = () =>
    store
      .list()
      .filter((t) => t.kind === 'screenshot')
      .sort((a, b) => b.createdAt - a.createdAt);

  it('counts and steps within a filtered view, ignoring takes outside it', () => {
    setupOrdered(screenshots);
    const shotB = addTake('screenshot', 'shot-b.png', 200);
    addTake('recording', 'clip.webm', 300);
    addTake('screenshot', 'shot-c.png', 100);

    preview.open(shotB);

    expect($('previewTitle').textContent).toBe('shot-b.png');
    expect($('previewCounter').textContent).toBe('1 / 2');
    ($('previewNext') as HTMLButtonElement).click();
    expect($('previewTitle').textContent).toBe('shot-c.png');
    expect($('previewCounter').textContent).toBe('2 / 2');
    // clip.webm is outside the view, so the walk stops at its edge.
    expect(($('previewNext') as HTMLButtonElement).disabled).toBe(true);
    ($('previewNext') as HTMLButtonElement).click();
    expect($('previewTitle').textContent).toBe('shot-c.png');
  });

  /**
   * The gallery's name search is part of the view: a rename that no longer
   * matches it takes the previewed take out of the very sequence the dialog
   * pages through - while the dialog stays open on it.
   */
  const matching = (query: string) => () =>
    store
      .list()
      .filter((t) => t.filename.includes(query))
      .sort((a, b) => b.createdAt - a.createdAt);

  const renameTo = (typed: string) => {
    ($('previewRename') as HTMLButtonElement).click();
    const input = $('previewRenameInput') as HTMLInputElement;
    input.value = typed;
    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      })
    );
  };

  it('presents a lone take when a rename drops it out of the view', () => {
    setupOrdered(matching('shot'));
    addTake('screenshot', 'shot-a.png', 300);
    const shotB = addTake('screenshot', 'shot-b.png', 200);
    addTake('screenshot', 'shot-c.png', 100);

    preview.open(shotB);
    expect($('previewCounter').textContent).toBe('2 / 3');

    // The new name is outside the search that produced this view, so the take
    // has no position in it any more - and no neighbours to page to.
    renameTo('demo');

    expect($('previewTitle').textContent).toBe('demo.png');
    // No honest position exists, so none is claimed: a "0 / N" counter and a
    // Next that silently goes nowhere are both lies.
    expect($('previewCounter').textContent).toBe('');
    expect($('previewPrev').classList.contains('hidden')).toBe(true);
    expect($('previewNext').classList.contains('hidden')).toBe(true);
    expect(($('previewNext') as HTMLButtonElement).disabled).toBe(true);
    expect(($('previewPrev') as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps counting and paging when a rename stays inside the view', () => {
    setupOrdered(matching('shot'));
    const shotB = addTake('screenshot', 'shot-b.png', 200);
    addTake('screenshot', 'shot-c.png', 100);

    preview.open(shotB);
    renameTo('shot-z');

    expect($('previewTitle').textContent).toBe('shot-z.png');
    expect($('previewCounter').textContent).toBe('1 / 2');
    ($('previewNext') as HTMLButtonElement).click();
    expect($('previewTitle').textContent).toBe('shot-c.png');
    expect($('previewCounter').textContent).toBe('2 / 2');
  });

  it('steps in the view order, not the store order', () => {
    // The store is newest-first; the view sorts the other way.
    setupOrdered(() => [...store.list()].reverse());
    const older = addTake('screenshot', 'older.png', 100);
    addTake('screenshot', 'newer.png', 200);

    preview.open(older);

    expect($('previewCounter').textContent).toBe('1 / 2');
    ($('previewNext') as HTMLButtonElement).click();
    expect($('previewTitle').textContent).toBe('newer.png');
  });

  it('steps to the next take in view after a remove, and closes when the view empties', () => {
    setupOrdered(screenshots);
    const shotB = addTake('screenshot', 'shot-b.png', 200);
    addTake('recording', 'clip.webm', 300);
    addTake('screenshot', 'shot-c.png', 100);

    preview.open(shotB);
    ($('previewRemove') as HTMLButtonElement).click();

    // The curation flow stays inside the view: clip.webm is never shown.
    expect($('previewTitle').textContent).toBe('shot-c.png');
    expect(document.body.dataset.preview).toBe('open');
    expect(store.count()).toBe(2);

    ($('previewRemove') as HTMLButtonElement).click();
    expect(document.body.dataset.preview).toBe('closed');
    expect(store.count()).toBe(1);
  });

  it('undo restores the take to its store position even when the view order differs', () => {
    setupOrdered(() => [...store.list()].reverse());
    addTake('recording', 'clip.webm', 300);
    const shotB = addTake('screenshot', 'shot-b.png', 200);
    addTake('screenshot', 'shot-c.png', 100);
    const before = store.list().map((t) => t.id);

    preview.open(shotB);
    ($('previewRemove') as HTMLButtonElement).click();
    ($('toastAction') as HTMLButtonElement).click();

    expect(store.list().map((t) => t.id)).toEqual(before);
  });
});

describe('TakePreview copy', () => {
  /** What the fake ClipboardItem was handed, one entry per construction. */
  let handed: Record<string, Blob>[];

  /**
   * jsdom has no clipboard at all, which is exactly the "unsupported" case;
   * the supported cases install a recording stub so the wiring can be
   * asserted without a real clipboard.
   */
  function stubClipboard(mode: 'ok' | 'reject' = 'ok') {
    handed = [];
    const write = vi.fn(async () => {
      if (mode === 'reject') throw new Error('denied');
    });
    class FakeClipboardItem {
      constructor(readonly items: Record<string, Blob>) {
        handed.push(items);
      }
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
    Object.defineProperty(navigator, 'clipboard', {
      value: { write },
      configurable: true,
    });
  }

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });
  });

  it('copies a screenshot to the clipboard and confirms it', async () => {
    stubClipboard();
    setup();
    const take = addScreenshot();
    preview.open(take);

    expect($('previewCopy').classList.contains('hidden')).toBe(false);
    ($('previewCopy') as HTMLButtonElement).click();

    await vi.waitFor(() =>
      expect($('toastText').textContent).toBe('Copied image to clipboard')
    );
    // The blob goes on as an image, keyed by its type (screenshots have no
    // type of their own, so PNG stands in).
    expect(handed).toHaveLength(1);
    expect(Object.keys(handed[0])).toEqual(['image/png']);
    expect(handed[0]['image/png']).toBe(take.blob);
  });

  it('offers no Copy for a recording - the clipboard takes an image', () => {
    stubClipboard();
    setup();

    preview.open(addRecording());

    expect($('previewCopy').classList.contains('hidden')).toBe(true);
  });

  it('hides Copy when the browser cannot take an image on the clipboard', () => {
    // No stub: jsdom is the unsupported case (no ClipboardItem, no clipboard).
    setup();

    preview.open(addScreenshot());

    expect($('previewCopy').classList.contains('hidden')).toBe(true);
  });

  it('reports a refused clipboard write instead of throwing', async () => {
    stubClipboard('reject');
    setup();
    preview.open(addScreenshot());
    ($('previewCopy') as HTMLButtonElement).click();

    await vi.waitFor(() =>
      expect($('toastText').textContent).toBe('Could not copy to clipboard')
    );
  });

  it('follows the open take: Copy shows for a still and hides for a clip', () => {
    stubClipboard();
    setup();
    addRecording();
    const shot = addScreenshot(); // newest first: the shot is at the top
    preview.open(shot);
    expect($('previewCopy').classList.contains('hidden')).toBe(false);

    ($('previewNext') as HTMLButtonElement).click();

    expect($('previewCopy').classList.contains('hidden')).toBe(true);
  });
});

describe('TakePreview rename', () => {
  const input = () => $('previewRenameInput') as HTMLInputElement;
  const press = (key: string) =>
    input().dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    );

  it('opens the field over the caption with the base name selected', () => {
    setup();
    preview.open(addScreenshot()); // 'shot.png'

    ($('previewRename') as HTMLButtonElement).click();

    expect(input().classList.contains('hidden')).toBe(false);
    expect($('previewTitle').classList.contains('hidden')).toBe(true);
    expect(input().value).toBe('shot.png');
    expect(input().selectionStart).toBe(0);
    expect(input().selectionEnd).toBe(4); // "shot", not the ".png"
  });

  it('renames the take on Enter and keeps its extension', () => {
    setup();
    preview.open(addScreenshot());

    ($('previewRename') as HTMLButtonElement).click();
    input().value = 'demo';
    press('Enter');

    expect(store.list()[0].filename).toBe('demo.png');
    expect($('previewTitle').textContent).toBe('demo.png');
    expect($('previewModal').getAttribute('aria-label')).toBe('demo.png');
    expect(input().classList.contains('hidden')).toBe(true);
    expect($('previewTitle').classList.contains('hidden')).toBe(false);
    expect($('toastText').textContent).toBe('Renamed to demo.png');
  });

  it('reports the applied name when the typed one was already taken', () => {
    setup();
    addScreenshot(); // 'shot.png'
    const other = store.add({
      kind: 'screenshot',
      blob: new Blob(['img']),
      filename: 'other.png',
      formatName: 'PNG',
    });
    preview.open(other);

    ($('previewRename') as HTMLButtonElement).click();
    input().value = 'shot.png';
    press('Enter');

    // The typed name belongs to another take, so the rename lands on the
    // numbered suffix - and the caption and toast say what actually happened.
    expect(
      store
        .list()
        .map((t) => t.filename)
        .sort()
    ).toEqual(['shot-2.png', 'shot.png']);
    expect($('previewTitle').textContent).toBe('shot-2.png');
    expect($('toastText').textContent).toBe('Renamed to shot-2.png');
  });

  it('saves the name when the field loses focus', () => {
    setup();
    preview.open(addRecording()); // 'clip.webm'

    ($('previewRename') as HTMLButtonElement).click();
    input().value = 'demo';
    input().dispatchEvent(new FocusEvent('blur'));

    expect(store.list()[0].filename).toBe('demo.webm');
    expect($('previewTitle').textContent).toBe('demo.webm');
  });

  it('Escape abandons the edit without closing the dialog', () => {
    setup();
    preview.open(addScreenshot());

    ($('previewRename') as HTMLButtonElement).click();
    input().value = 'demo';
    press('Escape');

    expect(store.list()[0].filename).toBe('shot.png');
    expect(input().classList.contains('hidden')).toBe(true);
    // The keystroke is the field's, not the dialog's: it must not bubble up
    // to the handler that closes on Escape.
    expect(document.body.dataset.preview).toBe('open');
  });

  it('refuses an empty name and keeps the old one', () => {
    setup();
    preview.open(addScreenshot());

    ($('previewRename') as HTMLButtonElement).click();
    input().value = '   ';
    press('Enter');

    expect(store.list()[0].filename).toBe('shot.png');
    expect(input().classList.contains('hidden')).toBe(true);
    expect($('toastText').textContent).toBe('');
  });

  it('does not page through takes on arrows while renaming', () => {
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[0]);
    expect($('previewCounter').textContent).toBe('1 / 2');

    ($('previewRename') as HTMLButtonElement).click();
    press('ArrowRight');

    expect($('previewCounter').textContent).toBe('1 / 2');
    expect($('previewTitle').textContent).toBe('shot.png');
  });

  it('drops a rename in flight when stepping to another take', () => {
    setup();
    addRecording();
    addScreenshot();
    preview.open(store.list()[0]);

    ($('previewRename') as HTMLButtonElement).click();
    input().value = 'demo';
    ($('previewNext') as HTMLButtonElement).click();

    // The half-typed name belongs to the take being left behind: it is
    // neither applied to the old take nor carried into the new one.
    expect(store.list()[0].filename).toBe('shot.png');
    expect(store.list()[1].filename).toBe('clip.webm');
    expect(input().classList.contains('hidden')).toBe(true);
    expect($('previewTitle').textContent).toBe('clip.webm');
  });
});

describe('TakePreview save frame', () => {
  const png = () => new Blob(['png'], { type: 'image/png' });
  const frameBtn = () => $('previewFrame') as HTMLButtonElement;
  const clipVideo = () => media().querySelector('video') as HTMLVideoElement;

  /**
   * jsdom decodes no video, so the properties a capture reads are pinned by
   * hand and `loadeddata` is fired by hand - that event is what arms the
   * button in a real player.
   */
  function armFrame(atSeconds = 0) {
    const video = clipVideo();
    Object.defineProperty(video, 'currentTime', {
      value: atSeconds,
      configurable: true,
    });
    video.dispatchEvent(new Event('loadeddata'));
  }

  /** Record what each download would have written to disk. */
  function watchDownloads(): {
    saved: string[];
    clicks: ReturnType<typeof vi.spyOn>;
  } {
    const saved: string[] = [];
    const clicks = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        saved.push(this.download);
      });
    return { saved, clicks };
  }

  beforeEach(() => {
    vi.mocked(captureFrame).mockReset().mockResolvedValue(png());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers Save frame for a clip and hides it for a still', () => {
    setup();
    preview.open(addRecording());
    expect(frameBtn().classList.contains('hidden')).toBe(false);

    preview.open(addScreenshot());

    expect(frameBtn().classList.contains('hidden')).toBe(true);
  });

  it('stays disabled until the clip has decoded a frame', () => {
    setup();
    preview.open(addRecording());
    expect(frameBtn().disabled).toBe(true);

    clipVideo().dispatchEvent(new Event('loadeddata'));

    expect(frameBtn().disabled).toBe(false);
  });

  it('re-arms as disabled when the dialog moves on to another clip', () => {
    setup();
    const first = addRecording();
    preview.open(first);
    armFrame();
    expect(frameBtn().disabled).toBe(false);

    const second = addRecording();
    preview.open(store.list().find((t) => t.id === second.id)!);

    expect(frameBtn().disabled).toBe(true);
  });

  it('downloads the frame on screen as a PNG named for its position', async () => {
    setup();
    const take = addRecording();
    preview.open(take);
    armFrame(3.24);
    const { saved, clicks } = watchDownloads();

    frameBtn().click();

    await vi.waitFor(() => expect(saved).toEqual(['clip-frame-3.2s.png']));
    expect(vi.mocked(captureFrame)).toHaveBeenCalledWith(clipVideo());
    await vi.waitFor(() =>
      expect($('toastText').textContent).toBe('Saved clip-frame-3.2s.png')
    );
    clicks.mockRestore();
  });

  it('names the frame from the take as it is named now', async () => {
    setup();
    const take = addRecording();
    preview.open(take);
    armFrame();
    store.rename(take.id, 'demo.webm');
    const { saved, clicks } = watchDownloads();

    frameBtn().click();

    await vi.waitFor(() => expect(saved).toEqual(['demo-frame-0.0s.png']));
    clicks.mockRestore();
  });

  it('reports instead of downloading when there is no frame to capture', async () => {
    vi.mocked(captureFrame).mockResolvedValue(null);
    setup();
    preview.open(addRecording());
    armFrame();
    const { saved, clicks } = watchDownloads();

    frameBtn().click();

    await vi.waitFor(() =>
      expect($('toastText').textContent).toBe('No frame to save yet')
    );
    expect(saved).toEqual([]);
    clicks.mockRestore();
  });
});
