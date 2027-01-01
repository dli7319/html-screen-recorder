import {
  test,
  expect,
  type Dialog,
  type Download,
  type Page,
} from '@playwright/test';
import { readFile } from 'node:fs/promises';

/**
 * End-to-end flows in a real browser.
 *
 * `getDisplayMedia` cannot be automated headlessly (it needs a real screen-share
 * prompt), so we stub it to an animated canvas stream. That makes MediaRecorder
 * record a *real* clip from a deterministic source, so the whole Share → Record
 * → Stop → gallery path runs for real - including the IndexedDB persistence the
 * jsdom unit tests can't exercise.
 */
async function stubDisplayMedia(
  page: Page,
  recordOnShare = false,
  quadrants = false
): Promise<void> {
  // Pin the record-on-share preference so runs are deterministic: the manual
  // Share -> Record tests get it OFF, and the auto-record tests below flip it ON.
  await page.addInitScript((on: boolean) => {
    localStorage.setItem(
      'html-screen-recorder:recordOnShare',
      on ? 'true' : 'false'
    );
  }, recordOnShare);
  await page.addInitScript((quads: boolean) => {
    const install = (): void => {
      if (!navigator.mediaDevices) return;
      navigator.mediaDevices.getDisplayMedia = async (
        options?: unknown
      ): Promise<MediaStream> => {
        // Remember what the app asked for. The canvas stub has no pointer to
        // show, so the cursor setting cannot be judged from the pixels - the
        // request the app makes is the evidence.
        (
          window as unknown as { __displayMediaRequest?: unknown }
        ).__displayMediaRequest = options;
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 360;
        const ctx = canvas.getContext('2d');
        let t = 0;
        const draw = (): void => {
          if (ctx) {
            if (quads) {
              // Four fixed-colour quadrants: which quadrant a captured pixel
              // lands in says exactly where in the shared frame it came from.
              ctx.fillStyle = '#ff0000';
              ctx.fillRect(0, 0, 320, 180);
              ctx.fillStyle = '#00ff00';
              ctx.fillRect(320, 0, 320, 180);
              ctx.fillStyle = '#0000ff';
              ctx.fillRect(0, 180, 320, 180);
              ctx.fillStyle = '#ffff00';
              ctx.fillRect(320, 180, 320, 180);
            } else {
              ctx.fillStyle = `hsl(${t++ % 360}, 70%, 50%)`;
              ctx.fillRect(0, 0, 640, 360);
            }
          }
          requestAnimationFrame(draw);
        };
        draw();
        return canvas.captureStream(30);
      };
    };
    install();
  }, quadrants);
}

test('records a clip into the gallery and it survives a reload', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#recordBtn');
  // Give MediaRecorder a moment to capture before stopping.
  await page.waitForTimeout(1500);
  await page.click('#stopBtn');

  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);
  await expect(page.locator('#takeCount')).toContainText('1');

  // The take is cached on-device: it must still be here after a full reload.
  await page.reload();
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(1);
});

test('starts recording on share by default, without a second click', async ({
  page,
}) => {
  await stubDisplayMedia(page, true); // record-on-share ON
  await page.goto('/');

  // Share alone - never touch Record - and capture is already under way.
  await page.click('#shareBtn');
  await expect(page.locator('#recordBtn')).toBeDisabled();

  await page.waitForTimeout(1200);
  await page.click('#stopBtn');
  // A clip landed without a manual Record click.
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(1);
});

test('leaves recording manual when record-on-share is off', async ({
  page,
}) => {
  await stubDisplayMedia(page, false);
  await page.goto('/');

  await page.click('#shareBtn');
  // Share alone did not start capture: Record is still there to press by hand.
  await expect(page.locator('#recordBtn')).toBeEnabled();
  await page.click('#recordBtn');
  await expect(page.locator('#recordBtn')).toBeDisabled();
  await page.click('#stopBtn');
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(1);
});

/** The constraints the stubbed getDisplayMedia was last asked for. */
function displayMediaRequest(
  page: Page
): Promise<{ video?: { cursor?: string } }> {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __displayMediaRequest?: { video?: { cursor?: string } };
        }
      ).__displayMediaRequest ?? {}
  );
}

test('asks the browser for the pointer the settings chose', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  // The default keeps the pointer in frame...
  await page.click('#shareBtn');
  await expect
    .poll(() => displayMediaRequest(page).then((r) => r.video?.cursor))
    .toBe('always');

  // ...and the setting reaches the constraint that getDisplayMedia receives.
  // The pointer is track-time and locks while sharing, so the flip happens
  // between shares. The transport hides the share button while one is live
  // (the browser's own stop pill ends it), so a reload is the clean way back
  // to a fresh session - and the toggle deliberately does not survive one.
  await page.reload();
  await page.click('#openSettings');
  await page.uncheck('#cursorToggle');
  await page.click('#closeSettings');
  await page.click('#shareBtn');

  await expect
    .poll(() => displayMediaRequest(page).then((r) => r.video?.cursor))
    .toBe('never');
});

/** The wake-lock stub's call log, in order. */
function wakeLockLog(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    (window as unknown as { __wakeLockLog: string[] }).__wakeLockLog.slice()
  );
}

test('holds a screen wake lock exactly while a take is recording', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  // The Wake Lock API is stubbed to a call log: the point under test is the
  // app's acquire/release discipline around the recording, not the
  // platform's grant behaviour.
  await page.addInitScript(() => {
    const log: string[] = [];
    (window as unknown as { __wakeLockLog: string[] }).__wakeLockLog = log;
    const makeSentinel = () => {
      const sentinel = {
        released: false,
        release: async () => {
          sentinel.released = true;
          log.push('release');
        },
        addEventListener: () => {},
      };
      return sentinel;
    };
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: async (type: string) => {
          log.push(`request:${type}`);
          return makeSentinel();
        },
      },
    });
  });
  await page.goto('/');

  await page.click('#shareBtn');
  // Sharing alone must not hold the display: only a capture in flight does.
  await page.waitForTimeout(300);
  expect(await wakeLockLog(page)).toEqual([]);

  await page.click('#recordBtn');
  await expect.poll(() => wakeLockLog(page)).toEqual(['request:screen']);

  // The take lands and the lock goes straight back with it.
  await page.waitForTimeout(1200);
  await page.click('#stopBtn');
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(1);
  await expect
    .poll(() => wakeLockLog(page))
    .toEqual(['request:screen', 'release']);
});

test('captures a screenshot into the gallery', async ({ page }) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#screenshotBtn');

  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);
  // A screenshot row carries its size, not a duration.
  await expect(rows.first()).toContainText('PNG');
});

/** The opened still's decoded pixel size; the dialog is closed again after. */
async function previewImageSize(page: Page): Promise<{ w: number; h: number }> {
  await page.click('#takeList .take-thumb');
  await expect(page.locator('#previewModal')).toBeVisible();
  const size = await page.locator('#previewMedia img').evaluate(
    (img) =>
      new Promise<{ w: number; h: number }>((resolve) => {
        const el = img as HTMLImageElement;
        const done = () => resolve({ w: el.naturalWidth, h: el.naturalHeight });
        if (el.complete && el.naturalWidth > 0) done();
        else el.addEventListener('load', done, { once: true });
      })
  );
  await page.keyboard.press('Escape');
  await expect(page.locator('#previewModal')).toBeHidden();
  return size;
}

/**
 * The opened still's corner colours (top-left, top-right, bottom-left,
 * bottom-right), sampled 5px in. Against the quadrant stub, which quadrant
 * each corner lands in says exactly where in the shared frame its pixels came
 * from.
 */
async function previewCorners(page: Page): Promise<number[][]> {
  await page.click('#takeList .take-thumb');
  await expect(page.locator('#previewModal')).toBeVisible();
  const corners = await page.locator('#previewMedia img').evaluate(
    (img) =>
      new Promise<number[][]>((resolve) => {
        const el = img as HTMLImageElement;
        const read = () => {
          const canvas = document.createElement('canvas');
          canvas.width = el.naturalWidth;
          canvas.height = el.naturalHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) return resolve([]);
          ctx.drawImage(el, 0, 0);
          const px = (x: number, y: number) =>
            Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
          resolve([
            px(5, 5),
            px(el.naturalWidth - 6, 5),
            px(5, el.naturalHeight - 6),
            px(el.naturalWidth - 6, el.naturalHeight - 6),
          ]);
        };
        if (el.complete && el.naturalWidth > 0) read();
        else el.addEventListener('load', read, { once: true });
      })
  );
  await page.keyboard.press('Escape');
  await expect(page.locator('#previewModal')).toBeHidden();
  return corners;
}

/** The quadrant stub's colours, in corner order: red, green, blue, yellow. */
function expectFrameQuadrants(corners: number[][]): void {
  const expected = [
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
    [255, 255, 0],
  ];
  expect(corners).toHaveLength(4);
  corners.forEach((corner, i) => {
    for (let ch = 0; ch < 3; ch++) {
      expect(
        Math.abs(corner[ch] - expected[i][ch]),
        `corner ${i} channel ${ch} (got ${corner.join(',')})`
      ).toBeLessThanOrEqual(2);
    }
  });
}

test('a screenshot follows the Crop to a region selection', async ({
  page,
}) => {
  await stubDisplayMedia(page, false, true);
  await page.goto('/');
  await page.click('#shareBtn');
  await page.waitForFunction(() => {
    const v = document.getElementById(
      'videoPreview'
    ) as HTMLVideoElement | null;
    return Boolean(v && v.videoWidth === 640);
  });

  // Crop off: a still is the whole shared frame - all four quadrants, 640x360.
  await page.click('#screenshotBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);
  let size = await previewImageSize(page);
  expect(Math.abs(size.w - 640)).toBeLessThanOrEqual(1);
  expect(Math.abs(size.h - 360)).toBeLessThanOrEqual(1);
  expectFrameQuadrants(await previewCorners(page));

  // Crop on: the default box holds the middle 80% of the preview, and the
  // still must be exactly the region a recording would capture. It used to
  // ignore the box entirely and shoot the whole frame sitting behind it.
  await page.click('#openSettings');
  await page.click('#cropCheckbox');
  await page.click('#closeSettings');
  await page.click('#screenshotBtn');
  await expect(rows).toHaveCount(2);
  size = await previewImageSize(page);
  expect(Math.abs(size.w - 512)).toBeLessThanOrEqual(2);
  expect(Math.abs(size.h - 288)).toBeLessThanOrEqual(2);
  // The region is the frame's middle 80%, so its corners still sit inside the
  // same four frame quadrants - the same pixels a recording would capture.
  expectFrameQuadrants(await previewCorners(page));
});

test('opens a take in the preview modal', async ({ page }) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#screenshotBtn');
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(1);

  await page.click('#takeList .take-thumb');
  await expect(page.locator('#previewModal')).toBeVisible();
  await expect(page.locator('#previewClose')).toBeVisible();
  await expect(page.locator('body')).toHaveAttribute('data-preview', 'open');
});

test('steps through the gallery from the preview, fading the chevrons at the ends', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  const rows = page.locator('#takeList [data-take-id]');
  const createdIds: string[] = [];
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(25);
    await page.click('#screenshotBtn');
    await expect(rows).toHaveCount(createdIds.length + 1);
    const id = (await rowIds(page)).find(
      (x) => x !== null && !createdIds.includes(x)
    );
    expect(id).toBeTruthy();
    createdIds.push(id as string);
  }
  const shown = [...createdIds].reverse();
  expect(await rowIds(page)).toEqual(shown);
  const names = await Promise.all(
    [0, 1, 2].map((i) =>
      rows
        .nth(i)
        .locator('.take-thumb')
        .getAttribute('aria-label')
        .then((label) => (label ?? '').replace(/^Preview /, ''))
    )
  );

  // Open the newest row and walk the gallery from inside the dialog.
  await rows.first().locator('.take-thumb').click();
  await expect(page.locator('#previewModal')).toBeVisible();
  const counter = page.locator('#previewCounter');
  await expect(counter).toHaveText('1 / 3');

  // At the first take there is nowhere back to, but the design keeps the
  // chevron on screen - faded, not gone (`.preview-nav[disabled]`). That
  // visible end-of-list affordance is exactly what a generic
  // `.icon-btn[disabled] { display: none }` used to swallow, so the proof is
  // in the rendered ink: on screen, disabled, and dimmer than the live
  // chevron beside it.
  const prev = page.locator('#previewPrev');
  const next = page.locator('#previewNext');
  await expect(prev).toBeVisible();
  await expect(prev).toBeDisabled();
  await expect(next).toBeVisible();
  await expect(next).toBeEnabled();
  const faded = await prev.evaluate((el) =>
    Number(getComputedStyle(el).opacity)
  );
  const lit = await next.evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(faded).toBeGreaterThan(0);
  expect(faded).toBeLessThan(lit);

  // The keyboard walks the same list, and every step lands on the take the
  // row order promises - counter and title together - so the dialog cannot
  // silently drift from the gallery underneath it.
  await page.keyboard.press('ArrowRight');
  await expect(counter).toHaveText('2 / 3');
  await expect(page.locator('#previewTitle')).toHaveText(names[1]);
  await expect(prev).toBeEnabled();
  await expect(next).toBeEnabled();

  await page.click('#previewNext');
  await expect(counter).toHaveText('3 / 3');
  await expect(page.locator('#previewTitle')).toHaveText(names[2]);
  // The far end fades the forward chevron in place, same as the back one.
  await expect(next).toBeVisible();
  await expect(next).toBeDisabled();
  await expect(prev).toBeEnabled();

  // No wrap: stepping past the end stays put.
  await page.keyboard.press('ArrowRight');
  await expect(counter).toHaveText('3 / 3');
  await expect(page.locator('#previewTitle')).toHaveText(names[2]);

  // Back to the start, where the fade returns to the other side.
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(counter).toHaveText('1 / 3');
  await expect(page.locator('#previewTitle')).toHaveText(names[0]);
  await expect(prev).toBeDisabled();

  // The walk never reorders or drops the rows it is walking.
  await page.keyboard.press('Escape');
  await expect(page.locator('#previewModal')).toBeHidden();
  expect(await rowIds(page)).toEqual(shown);
});

test('the preview walks the filtered view and stays put when the view has one take', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  // A clip, then two stills - mixed kinds so the filter has something to hide.
  await page.click('#shareBtn');
  await page.click('#recordBtn');
  await page.waitForTimeout(1500);
  await page.click('#stopBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);
  await page.click('#screenshotBtn');
  await expect(rows).toHaveCount(2);
  await page.waitForTimeout(25);
  await page.click('#screenshotBtn');
  await expect(rows).toHaveCount(3);

  // Filtered to stills, the dialog pages through the stills only: the walk
  // follows the rows the user can see, not the store's full list.
  await page.click('.filter-chip[data-filter="screenshot"]');
  await expect(rows).toHaveCount(2);
  await rows.first().locator('.take-thumb').click();
  const counter = page.locator('#previewCounter');
  await expect(counter).toHaveText('1 / 2');
  await page.keyboard.press('ArrowRight');
  await expect(counter).toHaveText('2 / 2');
  const lastStill = (await page.locator('#previewTitle').textContent()) ?? '';

  // ...and the end of the FILTERED list is a real end: no step overshoots
  // onto the clip the filter is hiding.
  await page.keyboard.press('ArrowRight');
  await expect(counter).toHaveText('2 / 2');
  await expect(page.locator('#previewTitle')).toHaveText(lastStill);

  // A filter that leaves one take reads as a single take: no counter, no
  // chevrons - there is nowhere to go - and arrows must not reach past the
  // filter to the takes it hides.
  await page.keyboard.press('Escape');
  await page.click('.filter-chip[data-filter="recording"]');
  await expect(rows).toHaveCount(1);
  await rows.first().locator('.take-thumb').click();
  await expect(page.locator('#previewModal')).toBeVisible();
  await expect(counter).toHaveText('');
  await expect(page.locator('#previewPrev')).toBeHidden();
  await expect(page.locator('#previewNext')).toBeHidden();
  await page.keyboard.press('ArrowRight');
  await expect(counter).toHaveText('');
  await expect(page.locator('#previewModal')).toBeVisible();
});

test('Home and End jump straight to the ends of the preview list', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  const rows = page.locator('#takeList [data-take-id]');
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(25);
    await page.click('#screenshotBtn');
    await expect(rows).toHaveCount(i + 1);
  }

  // Open the newest row - position 1 of 3 - and jump with the keys.
  await rows.first().locator('.take-thumb').click();
  await expect(page.locator('#previewModal')).toBeVisible();
  const counter = page.locator('#previewCounter');
  const title = page.locator('#previewTitle');
  await expect(counter).toHaveText('1 / 3');
  const firstName = await title.textContent();

  await page.keyboard.press('End');
  await expect(counter).toHaveText('3 / 3');
  const lastName = await title.textContent();
  expect(lastName).not.toBe(firstName);

  // End on the last take is a no-op, not a wrap back to the start.
  await page.keyboard.press('End');
  await expect(counter).toHaveText('3 / 3');
  await expect(title).toHaveText(lastName ?? '');

  await page.keyboard.press('Home');
  await expect(counter).toHaveText('1 / 3');
  await expect(title).toHaveText(firstName ?? '');

  // The rows are still in the order they were made - the jumps page through
  // the view, they do not reorder it.
  await page.keyboard.press('Escape');
  await expect(page.locator('#previewModal')).toBeHidden();
  await expect(rows).toHaveCount(3);
});

/** Arm a 3-second countdown through the settings drawer. */
async function armCountdown(page: Page): Promise<void> {
  await page.click('#openSettings');
  await page.selectOption('#countdownSelect', '3');
  await page.click('#closeSettings');
}

test('counts down before a recording and cancels from the Record button', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');
  await armCountdown(page);

  await page.click('#shareBtn');
  await page.click('#recordBtn');

  // The count is on screen where the capture will land, and the button that
  // started it becomes the way to call it off.
  await expect(page.locator('#countdownOverlay')).toBeVisible();
  await expect(page.locator('#countdownNumber')).toHaveText('3');
  // The overlay itself carries the way out, not just the button below it.
  await expect(page.locator('.countdown-hint')).toBeVisible();
  await expect(page.locator('.countdown-hint')).toContainText('Esc');
  await expect(page.locator('#recordBtnText')).toHaveText('Cancel');
  await expect(page.locator('#countdownNumber')).toHaveText('2', {
    timeout: 2500,
  });

  // Cancel mid-count: the overlay clears, the button reads as Record again,
  // and the state a cancel leaves behind is clean.
  await page.click('#recordBtn');
  await expect(page.locator('#countdownOverlay')).toBeHidden();
  await expect(page.locator('#recordBtnText')).toHaveText('Start Recording');

  // Nothing was captured: no take lands now, and none lands late - waiting
  // past the abandoned count must not resurrect it into a recording.
  await page.waitForTimeout(3500);
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(0);
  await expect(page.locator('#statusText')).toHaveText('Sharing');
});

test('Escape during a countdown cancels the count and leaves the dialog for the next press', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');
  await armCountdown(page);

  await page.click('#shareBtn');
  await page.click('#recordBtn');
  await expect(page.locator('#countdownNumber')).toHaveText('3');

  // A dialog is up while the count runs - exactly when one Escape used to do
  // two jobs at once, closing the drawer and killing the 3-2-1 as collateral.
  await page.click('#openSettings');
  await expect(page.locator('body')).toHaveAttribute('data-panel', 'open');

  await page.keyboard.press('Escape');
  // The first press belongs to the countdown...
  await expect(page.locator('#countdownOverlay')).toBeHidden();
  await expect(page.locator('#recordBtnText')).toHaveText('Start Recording');
  // ...and the drawer waits for the next one.
  await expect(page.locator('body')).toHaveAttribute('data-panel', 'open');

  // The cancelled count never turns into a recording.
  await page.waitForTimeout(3500);
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(0);
  await expect(page.locator('#statusText')).toHaveText('Sharing');

  // The second press closes the drawer.
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).not.toHaveAttribute('data-panel', 'open');
});

test('a finished countdown starts the recording with the count left out of its length', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');
  await armCountdown(page);

  await page.click('#shareBtn');
  const pressedAt = Date.now();
  await page.click('#recordBtn');

  // The count really runs before capture: the take must not be recording
  // while the overlay is up.
  await expect(page.locator('#countdownOverlay')).toBeVisible();
  await expect(page.locator('#statusText')).toHaveText('Sharing');
  await expect(page.locator('#statusText')).toHaveText(/^Recording/, {
    timeout: 8000,
  });
  await expect(page.locator('#countdownOverlay')).toBeHidden();
  expect(Date.now() - pressedAt).toBeGreaterThanOrEqual(2500);

  // Capture for a moment after the count, then stop.
  await page.waitForTimeout(1500);
  await page.click('#stopBtn');
  const wallSeconds = (Date.now() - pressedAt) / 1000;

  // The 3-second count is not part of the take: the reported length tracks
  // the captured time, lagging the wall clock by roughly the countdown.
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);
  const meta = rows.first().locator('p.text-xs');
  const shown = /(\d+):(\d\d)/.exec((await meta.textContent()) ?? '');
  expect(shown).not.toBeNull();
  const reported =
    Number((shown as RegExpExecArray)[1]) * 60 +
    Number((shown as RegExpExecArray)[2]);
  expect(reported).toBeGreaterThanOrEqual(1);
  expect(reported).toBeLessThanOrEqual(4);
  expect(wallSeconds - reported).toBeGreaterThan(2);
});

/** Row ids in the order the gallery currently renders them. */
function rowIds(page: Page) {
  return page
    .locator('#takeList [data-take-id]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-take-id')));
}

test('filters the gallery down to one kind of take', async ({ page }) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#recordBtn');
  await page.waitForTimeout(1500);
  await page.click('#stopBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);
  const clipId = (await rowIds(page))[0];

  // A beat between captures keeps their timestamps - and so the sort - apart.
  await page.click('#screenshotBtn');
  await expect(rows).toHaveCount(2);
  await page.waitForTimeout(25);
  await page.click('#screenshotBtn');
  await expect(rows).toHaveCount(3);
  const stillIds = (await rowIds(page)).filter((id) => id !== clipId);
  expect(stillIds).toHaveLength(2);

  // Recordings only: just the clip row, and the pressed chip follows along.
  await page.click('.filter-chip[data-filter="recording"]');
  await expect(rows).toHaveCount(1);
  expect(await rowIds(page)).toEqual([clipId]);
  await expect(
    page.locator('.filter-chip[data-filter="recording"]')
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.locator('.filter-chip[data-filter="screenshot"]')
  ).toHaveAttribute('aria-pressed', 'false');

  // Screenshots only: the two stills.
  await page.click('.filter-chip[data-filter="screenshot"]');
  await expect(rows).toHaveCount(2);
  expect(new Set(await rowIds(page))).toEqual(new Set(stillIds));
  await expect(
    page.locator('.filter-chip[data-filter="screenshot"]')
  ).toHaveAttribute('aria-pressed', 'true');

  // Back to the whole gallery.
  await page.click('.filter-chip[data-filter="all"]');
  await expect(rows).toHaveCount(3);
  await expect(page.locator('.filter-chip[data-filter="all"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
});

test('search narrows the gallery to matching filenames', async ({ page }) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#recordBtn');
  await page.waitForTimeout(1500);
  await page.click('#stopBtn');
  await page.click('#screenshotBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(2);

  // Filenames are timestamp stamps, so one row's whole name is a query only
  // that row can match.
  const firstId = (await rowIds(page))[0];
  const firstName = (
    (await rows.first().locator('p').first().textContent()) ?? ''
  ).trim();
  expect(firstName).not.toBe('');

  await page.fill('#takeSearch', firstName);
  await expect(rows).toHaveCount(1);
  expect(await rowIds(page)).toEqual([firstId]);

  // No name matches: the list empties and the message names the query.
  await page.fill('#takeSearch', 'no-such-take');
  await expect(rows).toHaveCount(0);
  await expect(page.locator('#takesEmpty')).toContainText('no-such-take');

  // Clearing the search brings every row back.
  await page.fill('#takeSearch', '');
  await expect(rows).toHaveCount(2);
});

test('Escape clears the search box instead of being swallowed', async ({
  page,
}) => {
  // A type="search" field clears itself on Escape - the browser's own
  // behaviour. The shortcut layer used to take every Escape (preventDefault
  // plus a cancel that no-ops with no countdown running), so the press did
  // nothing at all and the query sat there with the list still filtered away.
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#screenshotBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);

  await page.fill('#takeSearch', 'no-such-take');
  await expect(rows).toHaveCount(0);

  // The press must hand Escape to the field - query cleared, rows back.
  await page.focus('#takeSearch');
  await page.keyboard.press('Escape');
  await expect(page.locator('#takeSearch')).toHaveValue('');
  await expect(rows).toHaveCount(1);
});

test('the no-match empty state offers one click back to every take', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#screenshotBtn');
  await page.click('#screenshotBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(2);

  // A query that matches nothing used to be a dead end: the message named the
  // query and stopped there. Now it carries the way out.
  await page.fill('#takeSearch', 'no-such-take');
  await expect(rows).toHaveCount(0);
  const action = page.locator('#takesEmptyAction');
  await expect(action).toBeVisible();

  // One click drops the query, lists every row again, and the button goes
  // away with the dead end it escaped.
  await action.click();
  await expect(rows).toHaveCount(2);
  await expect(page.locator('#takeSearch')).toHaveValue('');
  await expect(action).toBeHidden();

  // The same escape hatch for a filter that hides everything - and the chip
  // that now describes the restored view carries the pressed state.
  await page.click('.filter-chip[data-filter="recording"]');
  await expect(rows).toHaveCount(0);
  await expect(action).toBeVisible();
  await action.click();
  await expect(rows).toHaveCount(2);
  await expect(page.locator('.filter-chip[data-filter="all"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
});

test('toggles the gallery between newest-first and oldest-first', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  // Capture in a known order: clip, then two stills.
  await page.click('#shareBtn');
  await page.click('#recordBtn');
  await page.waitForTimeout(1500);
  await page.click('#stopBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);
  const createdIds = [(await rowIds(page))[0]];
  for (let i = 0; i < 2; i++) {
    await page.waitForTimeout(25);
    await page.click('#screenshotBtn');
    await expect(rows).toHaveCount(createdIds.length + 1);
    const id = (await rowIds(page)).find((x) => !createdIds.includes(x));
    expect(id).toBeTruthy();
    createdIds.push(id as string);
  }

  // The default is newest first, so the creation order runs backwards.
  await expect(page.locator('#sortTakesBtn')).toHaveText('Newest first');
  expect(await rowIds(page)).toEqual([...createdIds].reverse());

  await page.click('#sortTakesBtn');
  await expect(page.locator('#sortTakesBtn')).toHaveText('Oldest first');
  expect(await rowIds(page)).toEqual(createdIds);

  await page.click('#sortTakesBtn');
  await expect(page.locator('#sortTakesBtn')).toHaveText('Newest first');
  expect(await rowIds(page)).toEqual([...createdIds].reverse());
});

test('remembers the gallery filter and sort across a reload', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  // A clip and two stills, so the filter has something to hide.
  await page.click('#shareBtn');
  await page.click('#recordBtn');
  await page.waitForTimeout(1500);
  await page.click('#stopBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);
  const clipId = (await rowIds(page))[0];
  for (let i = 0; i < 2; i++) {
    await page.waitForTimeout(25);
    await page.click('#screenshotBtn');
    await expect(rows).toHaveCount(2 + i);
  }
  const stillIds = (await rowIds(page)).filter((id) => id !== clipId);
  expect(stillIds).toHaveLength(2);

  // Pick a view: screenshots only, oldest first. The ids were captured in
  // the default newest-first order, so the chosen order is their reverse.
  await page.click('.filter-chip[data-filter="screenshot"]');
  await expect(rows).toHaveCount(2);
  await page.click('#sortTakesBtn');
  await expect(page.locator('#sortTakesBtn')).toHaveText('Oldest first');
  expect(await rowIds(page)).toEqual([...stillIds].reverse());

  // A full reload comes back on that same view - chip pressed, rows in the
  // chosen order - without re-picking either control. The takes themselves
  // return through the IndexedDB cache, so this exercises the real restore.
  await page.reload();
  await expect(rows).toHaveCount(2);
  expect(await rowIds(page)).toEqual([...stillIds].reverse());
  await expect(
    page.locator('.filter-chip[data-filter="screenshot"]')
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.filter-chip[data-filter="all"]')).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  await expect(page.locator('#sortTakesBtn')).toHaveText('Oldest first');
});

test('the preview frame hugs the shared surface instead of letterboxing', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.waitForFunction(() => {
    const v = document.getElementById(
      'videoPreview'
    ) as HTMLVideoElement | null;
    return Boolean(v && v.videoWidth === 640);
  });

  // The stub shares a 640x360 canvas, so the frame must take exactly that
  // shape. It used to stretch to the stage width and letterbox the picture
  // inside, leaving a band of empty frame on either side.
  const boxRatio = async (): Promise<number> => {
    const box = await page.locator('#videoContainer').boundingBox();
    if (!box) throw new Error('preview frame has no box');
    return box.width / box.height;
  };
  expect(await boxRatio()).toBeCloseTo(640 / 360, 1);

  // On a narrow viewport the width binds instead of the height. Same shape.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(250);
  expect(await boxRatio()).toBeCloseTo(640 / 360, 1);
});

test('renames a take from the preview dialog', async ({ page }) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#screenshotBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);

  await page.click('#takeList .take-thumb');
  await expect(page.locator('#previewModal')).toBeVisible();
  const title = page.locator('#previewTitle');
  const original = (await title.textContent()) ?? '';
  expect(original).toMatch(/\.png$/);

  // Commit a rename without typing an extension: the dialog title, the toast,
  // and the gallery row all follow, and the extension is kept.
  await page.click('#previewRename');
  await page.fill('#previewRenameInput', 'demo');
  await page.press('#previewRenameInput', 'Enter');
  await expect(title).toHaveText('demo.png');
  await expect(page.locator('#toastText')).toHaveText('Renamed to demo.png');
  await expect(rows.first()).toContainText('demo.png');
  await expect(page.locator('#takeList .take-thumb')).toHaveAttribute(
    'aria-label',
    'Preview demo.png'
  );
  await expect(page.locator('#previewRenameInput')).toBeHidden();

  // Escape backs out of a rename without touching the take.
  await page.click('#previewRename');
  await page.fill('#previewRenameInput', 'nope');
  await page.press('#previewRenameInput', 'Escape');
  await expect(title).toHaveText('demo.png');
  await expect(rows.first()).toContainText('demo.png');
  await expect(page.locator('#previewRenameInput')).toBeHidden();

  // The new name is written through to the on-device cache, so it survives a
  // reload - in the row and in the reopened dialog.
  await page.reload();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('demo.png');
  await page.click('#takeList .take-thumb');
  await expect(page.locator('#previewTitle')).toHaveText('demo.png');
});

test('a long filename in a toast stays inside the window with its action', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#screenshotBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);

  // A pasted long name makes "Renamed to ..." wider than any window. The pill
  // is centred, so unbounded it slid off BOTH edges - and with an action
  // attached the Undo button landed outside the viewport, unreachable.
  await page.click('#takeList .take-thumb');
  await page.click('#previewRename');
  await page.fill('#previewRenameInput', 'z'.repeat(400));
  await page.press('#previewRenameInput', 'Enter');

  const viewport = page.viewportSize()!;
  const expectWithinWindow = async (selector: string) => {
    const box = await page.locator(selector).boundingBox();
    expect(box, selector).not.toBeNull();
    expect(box!.x, `${selector} left edge`).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, `${selector} right edge`).toBeLessThanOrEqual(
      viewport.width
    );
  };

  // The message itself yields: it is clipped by an ellipsizing box instead of
  // widening the pill past the window.
  await expectWithinWindow('#toastHost');
  const text = await page.$eval('#toastText', (el) => ({
    clipped: el.scrollWidth > el.clientWidth + 1,
    ellipsis: getComputedStyle(el).textOverflow,
  }));
  expect(text.clipped).toBe(true);
  expect(text.ellipsis).toBe('ellipsis');

  // The critical case: a Remove toast carries Undo. The action must stay on
  // screen (and the pill with it), or the undo is mouse-unreachable.
  await page.click('#previewRemove');
  await expect(page.locator('#toastAction')).toHaveText('Undo');
  await expectWithinWindow('#toastHost');
  await expectWithinWindow('#toastAction');

  // ...and it still works.
  await page.click('#toastAction');
  await expect(rows).toHaveCount(1);
});

test('confirms a saved take and jumps to its row on demand', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#recordBtn');
  await page.waitForTimeout(1500);
  await page.click('#stopBtn');

  // Stopping is the app's one big success and it used to report nothing. Now
  // the toast names the take, says where it went, and offers the jump.
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);
  await expect(page.locator('#toastText')).toHaveText(/^Saved .+ to Takes$/);
  await expect(page.locator('#toastAction')).toHaveText('View');

  // "View" marks the row it means and puts it on screen.
  await page.click('#toastAction');
  await expect(rows.first()).toHaveClass(/is-fresh/);
  const box = await rows.first().boundingBox();
  const viewport = page.viewportSize();
  if (!box || !viewport) throw new Error('row or viewport has no box');
  // On screen, give or take a sub-pixel of layout rounding.
  expect(box.y).toBeGreaterThanOrEqual(-1);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);

  // A screenshot is confirmed the same way.
  await page.click('#screenshotBtn');
  await expect(page.locator('#toastText')).toHaveText(
    /^Saved .+\.png to Takes$/
  );
  await expect(page.locator('#toastAction')).toHaveText('View');
});

test('undo puts a removed take back in its own slot and it survives a reload', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  // Three stills in a known creation order (the default view is newest first).
  await page.click('#shareBtn');
  const rows = page.locator('#takeList [data-take-id]');
  const createdIds: string[] = [];
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(25);
    await page.click('#screenshotBtn');
    await expect(rows).toHaveCount(createdIds.length + 1);
    const id = (await rowIds(page)).find(
      (x) => x !== null && !createdIds.includes(x)
    );
    expect(id).toBeTruthy();
    createdIds.push(id as string);
  }
  const shown = [...createdIds].reverse();
  expect(await rowIds(page)).toEqual(shown);

  // Remove the middle row: the toast names it and offers the undo.
  const gone = shown[1];
  await rows.nth(1).locator('button', { hasText: 'Remove' }).click();
  await expect(page.locator('#toastText')).toHaveText(/^Removed .+\.png$/);
  await expect(page.locator('#toastAction')).toHaveText('Undo');
  expect(await rowIds(page)).toEqual([shown[0], shown[2]]);

  // Undo must be an exact put-back - the same id in the same slot - not a
  // fresh re-add with a new id at the front.
  await page.click('#toastAction');
  expect(await rowIds(page)).toEqual(shown);
  expect((await rowIds(page)).filter((id) => id === gone)).toHaveLength(1);

  // The put-back is written through to the on-device cache, so the whole
  // gallery - restored take included - is still in the same order after a
  // full reload.
  await page.reload();
  expect(await rowIds(page)).toEqual(shown);
});

test('a removal the user keeps is gone for good after a reload', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  const rows = page.locator('#takeList [data-take-id]');
  const createdIds: string[] = [];
  for (let i = 0; i < 2; i++) {
    await page.waitForTimeout(25);
    await page.click('#screenshotBtn');
    await expect(rows).toHaveCount(createdIds.length + 1);
    const id = (await rowIds(page)).find(
      (x) => x !== null && !createdIds.includes(x)
    );
    expect(id).toBeTruthy();
    createdIds.push(id as string);
  }
  const shown = [...createdIds].reverse();
  expect(await rowIds(page)).toEqual(shown);

  // Remove the newest row and simply let the Undo offer expire.
  await rows.first().locator('button', { hasText: 'Remove' }).click();
  await expect(page.locator('#toastText')).toHaveText(/^Removed .+\.png$/);
  await expect(rows).toHaveCount(1);
  expect(await rowIds(page)).toEqual([shown[1]]);

  // The removal reached the cache, so the take does not come back on reload.
  await page.reload();
  await expect(rows).toHaveCount(1);
  expect(await rowIds(page)).toEqual([shown[1]]);
});

test('says when a take cannot be cached instead of promising it survives', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  // A full quota or a window with storage blocked: reads work, every cache
  // write is refused.
  await page.addInitScript(() => {
    IDBObjectStore.prototype.put = function put(): IDBRequest<IDBValidKey> {
      throw new DOMException('simulated quota', 'QuotaExceededError');
    };
  });
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#screenshotBtn');
  const row = page.locator('#takeList [data-take-id]');
  await expect(row).toHaveCount(1);

  // The row drops the retention promise it cannot keep...
  await expect(row.locator('.take-expiry')).toHaveText(
    "Won't survive a reload"
  );
  // ...and the toast says so out loud, because the row sits below the fold -
  // while KEEPING the capture's own confirmation and its View jump. The bad
  // news used to replace "Saved ... to Takes" wholesale, which answered "is
  // it safe?" but threw away "where did my clip go?" at the one moment the
  // user goes looking for the take.
  await expect(page.locator('#toastText')).toContainText('Saved ');
  await expect(page.locator('#toastText')).toContainText(
    "to Takes, but it won't survive a reload."
  );
  // The View action rides the bad news too, and it still walks to the row.
  await expect(page.locator('#toastAction')).toHaveText('View');
  await expect(page.locator('#toastAction')).toBeVisible();
  await page.click('#toastAction');
  await expect(page.locator('#takeList .take-row.is-fresh')).toHaveCount(1);

  // Honest all the way through: nothing comes back on a reload.
  await page.reload();
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(0);
});

/** One cached take as the on-device store holds it, or null once it is swept. */
function cachedTake(
  page: Page,
  id: string
): Promise<{ pinned?: boolean } | null> {
  return page.evaluate(
    (takeId: string) =>
      new Promise<{ pinned?: boolean } | null>((resolve, reject) => {
        const open = indexedDB.open('html-screen-recorder');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('takes', 'readonly');
          const get = tx.objectStore('takes').get(takeId);
          get.onsuccess = () => {
            const record =
              (get.result as { pinned?: boolean } | undefined) ?? null;
            db.close();
            resolve(record);
          };
          get.onerror = () => {
            db.close();
            reject(get.error);
          };
        };
      }),
    id
  );
}

/**
 * Age every cached take by rewriting its `createdAt` in IndexedDB.
 *
 * The retention sweep keys on exactly that field, so this is how the e2e
 * crosses the 30-day window without waiting for one - and it ages the rows
 * through the same storage the app reads, not a test-only back door.
 */
function ageCachedTakes(page: Page, ageMs: number): Promise<void> {
  return page.evaluate(
    (age: number) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('html-screen-recorder');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('takes', 'readwrite');
          const store = tx.objectStore('takes');
          const all = store.getAll();
          all.onsuccess = () => {
            for (const record of all.result as Array<{ id: string }>) {
              store.put({ ...record, createdAt: Date.now() - age });
            }
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
    ageMs
  );
}

/**
 * Capture `count` stills and return their row ids in gallery order
 * (newest first), as `rowIds` would report them once the list settles.
 */
async function captureStills(page: Page, count: number): Promise<string[]> {
  await page.click('#shareBtn');
  const rows = page.locator('#takeList [data-take-id]');
  const created: string[] = [];
  for (let i = 0; i < count; i++) {
    // A beat between captures keeps their timestamps - and so the sort - apart.
    await page.waitForTimeout(25);
    await page.click('#screenshotBtn');
    await expect(rows).toHaveCount(created.length + 1);
    const id = (await rowIds(page)).find(
      (x) => x !== null && !created.includes(x)
    );
    expect(id).toBeTruthy();
    created.push(id as string);
  }
  return [...created].reverse();
}

test('keeping a take is written through: it is still Kept after a reload', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');
  const shown = await captureStills(page, 2);
  const rows = page.locator('#takeList [data-take-id]');

  // A fresh take counts down to the cache's 30-day sweep...
  const target = rows.first();
  await expect(target.locator('.take-keep')).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  await expect(target.locator('.take-keep')).toHaveText('Keep');
  await expect(target.locator('.take-expiry')).toHaveText(
    /^Expires in \d+ days?$/
  );

  // ...until the user keeps it, which flips the very countdown it governs.
  await target.locator('.take-keep').click();
  await expect(target.locator('.take-keep')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(target.locator('.take-keep')).toHaveText('Kept');
  await expect(target.locator('.take-expiry')).toHaveText('Kept');

  // Keeping is a fact about the take, not this visit - proven against the
  // cache itself, not just the label, before the reload can race the write.
  await expect
    .poll(async () => (await cachedTake(page, shown[0]))?.pinned)
    .toBe(true);
  await page.reload();
  await expect(rows).toHaveCount(2);
  expect(await rowIds(page)).toEqual(shown);
  await expect(rows.first().locator('.take-keep')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(rows.first().locator('.take-expiry')).toHaveText('Kept');
  // The neighbour was never kept: still counting down.
  await expect(rows.nth(1).locator('.take-keep')).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  await expect(rows.nth(1).locator('.take-expiry')).toHaveText(
    /^Expires in \d+ days?$/
  );

  // Un-keeping hands the take back to the window - and writes through too, so
  // a stale flag in the cache cannot resurrect a keep the user took back.
  await rows.first().locator('.take-keep').click();
  await expect(rows.first().locator('.take-keep')).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  await expect(rows.first().locator('.take-expiry')).toHaveText(
    /^Expires in \d+ days?$/
  );
  await expect
    .poll(async () => (await cachedTake(page, shown[0]))?.pinned)
    .toBe(false);
});

test('the 30-day sweep drops an ageing take but never a kept one', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');
  const shown = await captureStills(page, 2);
  const rows = page.locator('#takeList [data-take-id]');

  // Keep the OLDER of the two, so the survivor is not merely "the row on top".
  await rows.nth(1).locator('.take-keep').click();
  await expect(rows.nth(1).locator('.take-expiry')).toHaveText('Kept');
  await expect
    .poll(async () => (await cachedTake(page, shown[1]))?.pinned)
    .toBe(true);

  // Cross the whole retention window between one load and the next.
  await ageCachedTakes(page, 31 * 24 * 60 * 60 * 1000);
  await page.reload();

  // The ageing neighbour is swept - out of the gallery AND the store - while
  // the kept take, older still, is exactly what the keep was for.
  await expect(rows).toHaveCount(1);
  expect(await rowIds(page)).toEqual([shown[1]]);
  await expect(rows.first().locator('.take-keep')).toHaveText('Kept');
  await expect(rows.first().locator('.take-expiry')).toHaveText('Kept');
  expect(await cachedTake(page, shown[0])).toBeNull();
});

test('undo after removing from the preview dialog is reachable by keyboard', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  const rows = page.locator('#takeList [data-take-id]');
  const createdIds: string[] = [];
  for (let i = 0; i < 2; i++) {
    await page.waitForTimeout(25);
    await page.click('#screenshotBtn');
    await expect(rows).toHaveCount(createdIds.length + 1);
    const id = (await rowIds(page)).find(
      (x) => x !== null && !createdIds.includes(x)
    );
    expect(id).toBeTruthy();
    createdIds.push(id as string);
  }
  const shown = [...createdIds].reverse();
  expect(await rowIds(page)).toEqual(shown);

  // Remove a take from INSIDE its preview dialog: the dialog steps on to the
  // next take, and the only undo for the removal is the toast's Undo button -
  // which sits outside the dialog the focus trap is holding focus in.
  await rows.nth(1).locator('.take-thumb').click();
  await expect(page.locator('#previewModal')).toBeVisible();
  await page.click('#previewRemove');
  await expect(page.locator('#toastText')).toHaveText(/^Removed .+\.png$/);
  await expect(page.locator('#toastAction')).toHaveText('Undo');

  // Focus lands on the dialog's first control; the trap must still let the
  // keyboard walk out to the Undo it just offered - one Shift+Tab away - and
  // Enter activates it, so the undo is not mouse-only.
  await expect(page.locator('#previewClose')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#toastAction')).toBeFocused();
  await page.keyboard.press('Enter');

  // The take is back in its own slot, and the dialog is still open on the take
  // it stepped to.
  expect(await rowIds(page)).toEqual(shown);
  await expect(page.locator('#previewModal')).toBeVisible();
});

test('pausing freezes the clock and the saved take leaves the paused time out', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  const startedAt = Date.now();
  await page.click('#recordBtn');

  // Let the stopwatch tick before pausing so there is a reading to freeze.
  await page.waitForTimeout(1300);

  // The Pause control is armed for the running take and clickable - it used
  // to stay hidden for the whole recording, leaving pause keyboard-only.
  await expect(page.locator('#pauseBtn')).toBeVisible();
  await expect(page.locator('#pauseBtn')).toBeEnabled();

  // Pause surfaces the state on every control that tracks the phase.
  await page.click('#pauseBtn');
  await expect(page.locator('#pauseBtnText')).toHaveText('Resume');
  await expect(page.locator('#statusText')).toHaveText('Paused');
  await expect(page.locator('#statusDot')).toHaveClass(/is-paused/);
  await expect(page).toHaveTitle(/Paused/);

  // The clock is frozen: the reading in the Record button must not move at
  // all across the pause, however long the pause lasts.
  const clock = page.locator('#recordBtnText');
  const frozen = await clock.textContent();
  await page.waitForTimeout(4000);
  expect(await clock.textContent()).toBe(frozen);

  // Resume: the label falls back and the clock runs again. The readout ticks
  // once a second, so give it room for the next tick to land.
  await page.click('#pauseBtn');
  await expect(page.locator('#pauseBtnText')).toHaveText('Pause');
  await expect(page.locator('#statusText')).toHaveText('Recording...');
  await expect(page.locator('#statusDot')).not.toHaveClass(/is-paused/);
  const before = await clock.textContent();
  await expect(clock).not.toHaveText(before ?? '', { timeout: 6000 });

  await page.click('#stopBtn');
  const wallSeconds = (Date.now() - startedAt) / 1000;

  // The take reports only the time actually captured. The clock was frozen
  // for 4s, so the reported length must lag the wall clock by roughly that
  // much - a stopwatch that counted paused time would keep up with it.
  // Parse the meta line, not the row: textContent glues the timestamp
  // filename to the meta ("...mp400:01..."), which fools a colon regex.
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);
  const meta = rows.first().locator('p.text-xs');
  const shown = /(\d+):(\d\d)/.exec((await meta.textContent()) ?? '');
  expect(shown).not.toBeNull();
  const reported =
    Number((shown as RegExpExecArray)[1]) * 60 +
    Number((shown as RegExpExecArray)[2]);
  expect(reported).toBeGreaterThanOrEqual(1);
  expect(reported).toBeLessThanOrEqual(6);
  expect(wallSeconds - reported).toBeGreaterThan(2);

  // The exclusion reaches the file, not just the label: the repaired clip
  // plays for the captured length, not the wall clock.
  await page.click('#takeList .take-thumb');
  await expect(page.locator('#previewModal')).toBeVisible();
  const clip = page.locator('#previewMedia video');
  await expect(clip).toBeVisible();
  const duration = await clip.evaluate(
    (v: HTMLVideoElement) =>
      new Promise<number>((resolve) => {
        if (Number.isFinite(v.duration)) resolve(v.duration);
        else
          v.addEventListener('loadedmetadata', () => resolve(v.duration), {
            once: true,
          });
      })
  );
  expect(duration).toBeGreaterThan(0.5);
  expect(duration).toBeLessThan(wallSeconds - 2);
});

test('locks the capture-time settings while a share is live', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  // The settings that are baked into the shared stream when the share starts:
  // the container/codec, the track's resolution and frame rate, and the audio
  // inputs with their conditioning. The next-take settings - bitrate and
  // countdown - are the contrast: they apply to a take, not to the share.
  const captureTime = [
    '#formatSelect',
    '#resolutionSelect',
    '#frameRateSelect',
    '#systemAudioToggle',
    '#micAudioToggle',
    '#micNoiseSuppression',
    '#micEchoCancellation',
    '#micAutoGain',
  ];
  const nextTake = ['#bitrateSelect', '#countdownSelect'];

  // Before a share exists, everything is editable.
  await page.click('#openSettings');
  await expect(page.locator('body')).toHaveAttribute('data-panel', 'open');
  for (const id of [...captureTime, ...nextTake]) {
    await expect(page.locator(id)).toBeEnabled();
  }

  // While the share is live the capture-time controls are greyed out: editing
  // them cannot change the stream that already exists, and accepting the input
  // silently would make the panel lie. They used to stay editable throughout.
  await page.click('#closeSettings');
  await page.click('#shareBtn');
  await page.click('#openSettings');
  for (const id of captureTime) {
    await expect(page.locator(id)).toBeDisabled();
  }
  for (const id of nextTake) {
    await expect(page.locator(id)).toBeEnabled();
  }

  // The lock has to be visible too: the drawer styles its own selects, which
  // otherwise overrides the browser's disabled rendering and leaves a locked
  // control looking live. The locked control must render in different ink
  // from the next-take control beside it.
  const lockedInk = await page
    .locator('#formatSelect')
    .evaluate((el) => getComputedStyle(el).color);
  const liveInk = await page
    .locator('#bitrateSelect')
    .evaluate((el) => getComputedStyle(el).color);
  expect(lockedInk).not.toBe(liveInk);

  // Stop sharing and the whole panel is editable again - the next share is
  // decided from these very controls. The share ends the way it does outside
  // the app: the browser's own "Stop sharing" kills the captured track and the
  // UA fires its 'ended' event, which is what the app tears the capture down
  // on. (A script-side track.stop() deliberately does not dispatch 'ended' -
  // that event is the UA's signal - so the test stands in for the user's click
  // by firing it. The transport hides its own share control while a share is
  // live - one prominent button per phase - so there is no in-page stop.)
  await page.click('#closeSettings');
  await page.evaluate(() => {
    const preview = document.getElementById(
      'videoPreview'
    ) as HTMLVideoElement | null;
    const live = preview?.srcObject as MediaStream | null;
    for (const track of live?.getTracks() ?? []) {
      track.stop();
      track.dispatchEvent(new Event('ended'));
    }
  });
  await page.click('#openSettings');
  for (const id of [...captureTime, ...nextTake]) {
    await expect(page.locator(id)).toBeEnabled();
  }
});

test('stopping while paused still saves the take', async ({ page }) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#recordBtn');
  await page.waitForTimeout(1300);
  await page.click('#pauseBtn');
  await expect(page.locator('#statusText')).toHaveText('Paused');

  // Stop straight from the paused state - MediaRecorder is in its distinct
  // 'paused' state here, and the take must still be assembled and saved.
  await page.click('#stopBtn');

  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);
  await expect(page.locator('#toastText')).toHaveText(/^Saved .+ to Takes$/);

  // The paused presentation clears with the take, and the control retires
  // with it: at rest it is hidden again, not left as a dead button.
  await expect(page.locator('#pauseBtnText')).toHaveText('Pause');
  await expect(page.locator('#pauseBtn')).toBeHidden();
  await expect(page.locator('#statusDot')).not.toHaveClass(/is-paused/);
  await expect(page.locator('#statusText')).toHaveText('Sharing');

  // It reached the on-device cache: still there after a full reload.
  await page.reload();
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(1);
});

/**
 * A click on a session-bar control parks focus on it - and the audio toggles
 * and volume faders are inputs that cannot be typed into. The shortcuts must
 * still answer from there: gating on the INPUT tag alone used to make every
 * key go dead the moment the pointer touched the bar (click "System audio",
 * then R, and nothing happened until focus moved elsewhere).
 */
test('shortcuts stay live while a session-bar control has focus', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  // Drag-focus the mic fader the way a click does, then prove each key still
  // reaches the shortcut layer from there.
  await page.click('#micVolume');
  expect(await page.evaluate(() => document.activeElement?.id)).toBe(
    'micVolume'
  );

  // R with no share yet must run its path: the "share first" banner.
  await page.keyboard.press('r');
  await expect(page.locator('#error')).toHaveText(
    'Please share your screen first.'
  );

  // The keypress must not have quietly moved focus - the next one still
  // goes out from the fader.
  expect(await page.evaluate(() => document.activeElement?.id)).toBe(
    'micVolume'
  );

  // ? must open the cheat sheet with the fader still focused...
  await page.keyboard.press('?');
  await expect(page.locator('body')).toHaveAttribute('data-shortcuts', 'open');

  // ...and the same holds for a checkbox toggle in the session bar.
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).toHaveAttribute(
    'data-shortcuts',
    'closed'
  );
  await page.click('label[for="systemAudioToggle"] .sw');
  expect(await page.evaluate(() => document.activeElement?.id)).toBe(
    'systemAudioToggle'
  );
  await page.keyboard.press('?');
  await expect(page.locator('body')).toHaveAttribute('data-shortcuts', 'open');
});

test('the shortcuts sheet shows the documented keys and returns focus to its invoker', async ({
  page,
}) => {
  await page.goto('/');

  // Opened from the header button, the sheet carries the same dialog state the
  // shortcut layer's gate reads - a sheet the gate cannot see would let Record
  // fire behind it.
  await page.click('#shortcutsBtn');
  await expect(page.locator('body')).toHaveAttribute('data-shortcuts', 'open');
  await expect(page.locator('#shortcutsModal')).toBeVisible();
  await expect(page.locator('#shortcutsBtn')).toHaveAttribute(
    'aria-expanded',
    'true'
  );
  expect(await page.evaluate(() => document.activeElement?.id)).toBe(
    'closeShortcuts'
  );

  // The rows are drawn from the one shortcut table: a row per documented
  // shortcut, each carrying its key caps and what the keys do.
  const rows = page.locator('#shortcutRows .shortcut-row');
  await expect(rows).toHaveCount(7);
  await expect(rows.first().locator('kbd')).toHaveText(['R']);
  await expect(rows.first().locator('.shortcut-desc')).toHaveText(
    'Start recording'
  );
  const shotRow = rows.filter({ hasText: 'Capture a screenshot' });
  await expect(shotRow).toHaveCount(1);
  await expect(shotRow.locator('kbd')).toHaveText(['Shift', 'S']);

  // Escape closes the sheet and puts the keyboard back where it opened from.
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).toHaveAttribute(
    'data-shortcuts',
    'closed'
  );
  await expect(page.locator('#shortcutsModal')).toBeHidden();
  await expect(page.locator('#shortcutsBtn')).toHaveAttribute(
    'aria-expanded',
    'false'
  );
  expect(await page.evaluate(() => document.activeElement?.id)).toBe(
    'shortcutsBtn'
  );

  // ? toggles the same sheet from the keyboard, and the invoker focus rule
  // holds for that path too - even though no button was pressed.
  await page.keyboard.press('?');
  await expect(page.locator('body')).toHaveAttribute('data-shortcuts', 'open');
  await page.keyboard.press('?');
  await expect(page.locator('body')).toHaveAttribute(
    'data-shortcuts',
    'closed'
  );
  expect(await page.evaluate(() => document.activeElement?.id)).toBe(
    'shortcutsBtn'
  );
});

test('the capture keys stay inert while the shortcuts sheet is open', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');
  await page.click('#shareBtn');
  await expect(page.locator('#statusText')).toHaveText('Sharing');

  // A key press is not a click: wait for the first frame so an ungated
  // Shift+S would really land a take - otherwise the count below would pass
  // even with the gate broken (captureFrame keeps nothing without a frame).
  await expect
    .poll(() =>
      page.evaluate(() => {
        const video = document.getElementById(
          'videoPreview'
        ) as HTMLVideoElement | null;
        return video?.videoWidth ?? 0;
      })
    )
    .toBeGreaterThan(0);

  // With the sheet up, the keys that would start something new go inert: R
  // must not start a recording and Shift+S must not take a still. The wait is
  // part of the assertion - an ungated capture lands asynchronously.
  await page.keyboard.press('?');
  await expect(page.locator('body')).toHaveAttribute('data-shortcuts', 'open');
  await page.keyboard.press('r');
  await page.keyboard.press('Shift+S');
  await page.waitForTimeout(600);
  await expect(page.locator('#statusText')).toHaveText('Sharing');
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(0);

  // Closing the sheet hands the keys straight back: the same R records now.
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).toHaveAttribute(
    'data-shortcuts',
    'closed'
  );
  await page.keyboard.press('r');
  await expect(page.locator('#statusText')).toHaveText(/^Recording/);
  await page.click('#stopBtn');
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(1);
});

/**
 * The auto-repeat keydowns a held key delivers. Automation cannot hold a real
 * key past the OS repeat delay, so the exact event the browser would send -
 * `repeat: true` - is dispatched to `window`, where the shortcut listener is.
 */
async function holdKeyRepeats(
  page: Page,
  key: string,
  shift = false,
  count = 8
): Promise<void> {
  await page.evaluate(
    ({ key, shift, count }) => {
      for (let i = 0; i < count; i++) {
        window.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            shiftKey: shift,
            repeat: true,
            cancelable: true,
          })
        );
      }
    },
    { key, shift, count }
  );
}

test('a held shortcut key fires once, not once per auto-repeat', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');
  await page.click('#shareBtn');

  // A key press is not a click: nothing waits for the control to become
  // ready, and captureFrame() quietly keeps nothing while the preview has no
  // frame yet. Wait for the first frame so the press has something to shoot.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const video = document.getElementById(
          'videoPreview'
        ) as HTMLVideoElement | null;
        return video?.videoWidth ?? 0;
      })
    )
    .toBeGreaterThan(0);

  // One press of Shift+S is one still...
  await page.keyboard.press('Shift+S');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);

  // ...and the auto-repeats of the held key take none - they used to add a
  // duplicate screenshot each. The wait is part of the assertion: a repeat's
  // take would land asynchronously, so the count only means something once
  // there has been time for one to arrive.
  await holdKeyRepeats(page, 'S', true);
  await page.waitForTimeout(600);
  await expect(rows).toHaveCount(1);
});

test('holding Record does not cancel the countdown it started', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');
  await armCountdown(page);
  await page.click('#shareBtn');

  // Press R to start the 3-2-1, then keep holding: the repeats used to reach
  // the handler as extra presses - cancelling the count and, on the repeats
  // after that, starting a fresh one.
  await page.keyboard.press('r');
  await expect(page.locator('#countdownNumber')).toHaveText('3');
  await expect(page.locator('#countdownNumber')).toHaveText('2');
  await holdKeyRepeats(page, 'r');

  // The count in flight must simply continue: still up, and never snapped
  // back to 3 by a restart. The number is read once, not retried - a retry
  // would drift along a restarted count and pass at its "2".
  await expect(page.locator('#countdownOverlay')).toBeVisible();
  const number = await page.locator('#countdownNumber').textContent();
  expect(number).not.toBe('3');

  // ...and it finishes as a real recording.
  await expect(page.locator('#statusText')).toHaveText(/^Recording/, {
    timeout: 8000,
  });
  await expect(page.locator('#countdownOverlay')).toBeHidden();

  await page.click('#stopBtn');
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(1);
});

test('a toast under a parked pointer holds its offer instead of expiring', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');
  await page.click('#shareBtn');

  // A key press waits for nothing, and captureFrame keeps nothing while the
  // preview has no frame yet - wait for one so the capture keeps a take.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const video = document.getElementById(
          'videoPreview'
        ) as HTMLVideoElement | null;
        return video?.videoWidth ?? 0;
      })
    )
    .toBeGreaterThan(0);

  // Park the pointer where the toast will appear - the pill is bottom-centre
  // and laid out even while hidden - and never move it again. The trigger is
  // a keyboard shortcut precisely so the pointer stays parked: the toast used
  // to run its clock anyway and expire under the resting cursor.
  const pill = (await page.locator('#toastHost').boundingBox())!;
  await page.mouse.move(pill.x + pill.width / 2, pill.y + pill.height / 2);
  await page.keyboard.press('Shift+S');
  await expect(page.locator('#toastText')).toHaveText(
    /^Saved .+\.png to Takes$/
  );
  await expect(page.locator('#toastAction')).toHaveText('View');

  // Well past the offer's 5.2s deadline the toast must still be up, with its
  // action reachable - the pointer resting on the pill holds the clock.
  await page.waitForTimeout(6000);
  await expect(page.locator('#toastHost')).toHaveClass(/is-visible/);
  await expect(page.locator('#toastAction')).toBeVisible();

  // Moving off releases the hold and the offer expires on the clock it kept.
  await page.mouse.move(5, 5);
  await expect(page.locator('#toastHost')).not.toHaveClass(/is-visible/, {
    timeout: 6000,
  });
});

/**
 * Attempt a reload and report the leave-site prompts it raised, in order.
 *
 * The prompt only exists in a real browser: Chromium raises `beforeunload` -
 * and only once the page has seen real user input - exactly when a handler
 * cancels the event. Dismissing the prompt cancels the navigation, so the
 * page survives to keep being tested; the ERR_ABORTED rejection a dismissed
 * attempt leaves behind is the point, not a failure. A guard-silent attempt
 * navigates for real and reports no prompts.
 */
async function attemptReload(page: Page): Promise<string[]> {
  const seen: string[] = [];
  const onDialog = (dialog: Dialog) => {
    seen.push(dialog.type());
    void dialog.dismiss().catch(() => {});
  };
  page.on('dialog', onDialog);
  try {
    await page.goto('/');
  } catch {
    // The dismissed prompt cancelled the navigation; staying put is the point.
  }
  page.off('dialog', onDialog);
  return seen;
}

test('warns before a reload destroys a recording, then goes quiet once the take is saved', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#recordBtn');
  await page.waitForTimeout(1200);

  // Mid-take the clip lives only in this tab - a reload would destroy it -
  // so the guard must raise the leave-site prompt. This is the wiring the
  // jsdom tests cannot reach: the built app's real capture-in-flight state
  // feeding a real browser dialog.
  expect(await attemptReload(page)).toEqual(['beforeunload']);

  // Dismissing the prompt kept the page - and the take - alive.
  await expect(page.locator('#statusText')).toHaveText('Recording...');

  await page.click('#stopBtn');
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(1);

  // The take is saved now, and the guard must never nag about a gallery of
  // already-saved takes: no prompt, and the reload really happens.
  await page.waitForTimeout(300);
  expect(await attemptReload(page)).toEqual([]);
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(1);
});

test('a paused recording still guards the reload', async ({ page }) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#recordBtn');
  await page.waitForTimeout(1200);
  await page.click('#pauseBtn');
  await expect(page.locator('#statusText')).toHaveText('Paused');

  // Paused is still mid-take - no clip has landed yet - so the prompt stands.
  expect(await attemptReload(page)).toEqual(['beforeunload']);

  // The aborted navigation left the paused take intact: stopping still saves
  // it, and once it has landed reloading is free again.
  await expect(page.locator('#statusText')).toHaveText('Paused');
  await page.click('#stopBtn');
  await expect(page.locator('#takeList [data-take-id]')).toHaveCount(1);
  expect(await attemptReload(page)).toEqual([]);
});

/**
 * The filename a gallery row's Download button will hand over, read off the
 * button's own title (`Download <filename>`) - the one place the row states
 * exactly what a click saves, and the name the browser must honour.
 */
async function rowDownloadName(page: Page, index: number): Promise<string> {
  const row = page.locator('#takeList [data-take-id]').nth(index);
  const title = await row
    .getByRole('button', { name: 'Download', exact: true })
    .getAttribute('title');
  if (!title || !title.startsWith('Download ')) {
    throw new Error(`row ${index} offers no Download title: ${title}`);
  }
  return title.slice('Download '.length);
}

/**
 * The bytes that actually landed on disk, checked as a PNG of the stub frame.
 * A `suggestedFilename()` on its own only proves the name was passed along -
 * this proves the take's pixels were what the browser received: the PNG
 * signature first, then the IHDR dimensions (bytes 16-23, big-endian), which
 * for a still of the 640x360 canvas stub must match the shared frame.
 */
async function expectTakePng(download: Download): Promise<void> {
  const path = await download.path();
  if (!path) throw new Error('download never landed on disk');
  const bytes = await readFile(path);
  expect(Array.from(bytes.subarray(0, 8))).toEqual([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(Math.abs(view.getUint32(16) - 640)).toBeLessThanOrEqual(1);
  expect(Math.abs(view.getUint32(20) - 360)).toBeLessThanOrEqual(1);
}

test('the gallery Download button hands over the take as a real file', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#screenshotBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);

  const name = await rowDownloadName(page, 0);
  expect(name).toMatch(/\.png$/);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    rows.first().getByRole('button', { name: 'Download', exact: true }).click(),
  ]);
  // The browser saves it under the name the row promises, not a blob URL.
  expect(download.suggestedFilename()).toBe(name);
  await expectTakePng(download);
});

test('the preview Download button hands over the file the row promises', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#screenshotBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(1);
  const name = await rowDownloadName(page, 0);

  await page.click('#takeList .take-thumb');
  await expect(page.locator('#previewModal')).toBeVisible();

  // Preview and row act on the same take, so the two paths must agree on the
  // name as well as both producing real bytes - a drift here is a renamed
  // take silently downloading under its old stamp.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#previewDownload'),
  ]);
  expect(download.suggestedFilename()).toBe(name);
  await expectTakePng(download);
});

test('Download all hands over every take and reports how many', async ({
  page,
}) => {
  await stubDisplayMedia(page);
  await page.goto('/');

  await page.click('#shareBtn');
  await page.click('#screenshotBtn');
  await page.click('#screenshotBtn');
  const rows = page.locator('#takeList [data-take-id]');
  await expect(rows).toHaveCount(2);
  const expected = [
    await rowDownloadName(page, 0),
    await rowDownloadName(page, 1),
  ];
  expect(new Set(expected).size).toBe(2);

  const seen: Download[] = [];
  page.on('download', (d) => seen.push(d));

  await page.click('#downloadAllBtn');
  // The gallery says what it is doing rather than firing N downloads silently.
  await expect(page.locator('#toastText')).toHaveText('Downloading 2 takes');

  // The two downloads are spaced by design (browsers throttle parallel ones),
  // so wait for both to arrive rather than sampling too early.
  await expect
    .poll(() => seen.map((d) => d.suggestedFilename()).sort())
    .toEqual([...expected].sort());
  for (const download of seen) await expectTakePng(download);
});
