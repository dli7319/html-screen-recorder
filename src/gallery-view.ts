import { Take, TakeStore, type TakeKind } from './takes';
import { TAKE_TTL_MS } from './take-cache';
import {
  getGalleryFilter,
  getGallerySort,
  setGalleryFilter,
  setGallerySort,
  type GalleryFilter,
} from './preferences';
import { formatBytes, formatExpiry, expiryTone, takeFacts } from './format';
import { downloadBlob } from './screenshot';
import { TakePreview } from './preview-modal';
import { showToast } from './toast';

/**
 * Renders the take list and its actions.
 *
 * Kept separate from UIManager because it is a view over a collection rather
 * than a set of fixed controls: it rebuilds itself when the store changes,
 * which is a different shape of job from wiring one button to one handler.
 *
 * It queries its own markup from a root element, so the gallery is one
 * self-contained block rather than another batch of element fields spread
 * across the manager.
 */
export class GalleryView {
  private list: HTMLElement;
  /** The empty-state box, shown whenever the current view lists nothing. */
  private emptyState: HTMLElement;
  /** The words inside the empty-state box, swapped per situation. */
  private emptyMessage: HTMLElement;
  /**
   * The empty state's way out, shown only for the "view matches nothing" case:
   * the takes are all still there behind a filter or a name query, and one
   * click drops both. A genuinely empty gallery has nothing to go back to (and
   * its tools strip is hidden anyway), so the button stays away there.
   */
  private emptyAction: HTMLButtonElement;
  private count: HTMLElement;
  private downloadAllBtn: HTMLButtonElement;
  private clearBtn: HTMLButtonElement;
  private unsubscribe: (() => void) | null = null;
  private expiryTimer: number | undefined;
  /** "Clear" is destructive and had no guard, so its click is two-step: the
   *  first arms it ("Confirm clear?"), the second acts. Armed reverts after a
   *  beat or on any other action so a stray half-click can't linger - see
   *  onOtherActivity for what counts as "any other action". */
  private clearArmed = false;
  private clearTimer: number | undefined;
  private readonly clearLabel = 'Clear';
  /** Which kinds the list shows. A view over the store, not a change to it, so
   *  "Download all" and "Clear" still act on the whole gallery. Restored from
   *  the user's last visit in bind(); only explicit picks are ever stored. */
  private filter: GalleryFilter = 'all';
  /** The row `reveal()` is pointing at, highlighted until the timer drops it.
   *  Kept as state rather than a one-off class because the rows are rebuilt on
   *  every render - a thumbnail landing a beat after the reveal would otherwise
   *  silently swallow the highlight. */
  private freshId: string | null = null;
  private freshTimer: number | undefined;
  /** List order; false = newest first (the default). */
  private sortAsc = false;
  private filterBtns: HTMLElement[];
  private sortBtn: HTMLElement;
  /** The whole filter/search/sort strip. Hidden while the gallery is empty -
   *  see render(). */
  private tools: HTMLElement;
  /** The name search. Session-only: a search box that reopens on a later visit
   *  wearing last week's text is a trap, not a memory, so the query is never
   *  persisted (unlike the filter and sort, which are picked views). */
  private search: HTMLInputElement;
  /** The current name query, trimmed and matched case-insensitively. */
  private query = '';
  /** The one preview dialog rows open into. Lives at document level - the
   *  markup sits beside the settings drawer, not inside the gallery. */
  private preview: TakePreview;

  constructor(
    private root: HTMLElement,
    private store: TakeStore
  ) {
    this.list = this.require('#takeList');
    this.emptyState = this.require('#takesEmpty');
    this.emptyMessage = this.require('#takesEmptyMessage');
    this.emptyAction = this.require('#takesEmptyAction') as HTMLButtonElement;
    this.count = this.require('#takeCount');
    this.downloadAllBtn = this.require('#downloadAllBtn') as HTMLButtonElement;
    this.clearBtn = this.require('#clearTakesBtn') as HTMLButtonElement;
    this.filterBtns = [
      ...this.root.querySelectorAll<HTMLElement>('.filter-chip'),
    ];
    this.sortBtn = this.require('#sortTakesBtn');
    this.search = this.require('#takeSearch') as HTMLInputElement;
    this.tools = this.require('.takes-tools');
    // The preview pages through what is on screen - same filter, same search,
    // same sort - so arrow keys and the counter follow the rows the user is
    // looking at.
    this.preview = new TakePreview(document, store, () => this.visibleTakes());
  }

  private require(selector: string): HTMLElement {
    const el = this.root.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`Gallery markup is missing ${selector}`);
    return el;
  }

  /** Start rendering, wire the actions, and keep rendering as takes change. */
  bind() {
    this.unsubscribe?.();
    this.unsubscribe = this.store.onChange(() => this.render());

    this.downloadAllBtn.addEventListener('click', this.onDownloadAll);
    this.clearBtn.addEventListener('click', this.onClear);
    this.emptyAction.addEventListener('click', this.onShowAll);
    for (const btn of this.filterBtns) {
      btn.addEventListener('click', this.onFilterClick);
    }
    this.sortBtn.addEventListener('click', this.onSortToggle);
    this.search.addEventListener('input', this.onSearchInput);
    // Any press elsewhere discards an armed Clear confirm (see onOtherActivity).
    document.addEventListener('click', this.onOtherActivity);
    document.addEventListener('keydown', this.onOtherActivity);
    this.preview.bind();

    // Expiry labels are the one piece of row text that goes stale on its own:
    // "Expires in 30 minutes" is a lie within the hour if nothing re-times it.
    // Once a minute is well under the label's own granularity and cheap - the
    // ticks only rewrite span text, never the rows themselves.
    this.expiryTimer = window.setInterval(() => this.refreshExpiries(), 60_000);

    // Restore the view the user last chose - filter chip and sort order. The
    // markup ships with the defaults pressed, so the controls are rewritten
    // from the restored state before the first render.
    this.filter = getGalleryFilter();
    this.sortAsc = getGallerySort() === 'oldest';
    this.syncViewControls();
    this.render();
  }

  unbind() {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.downloadAllBtn.removeEventListener('click', this.onDownloadAll);
    this.clearBtn.removeEventListener('click', this.onClear);
    this.emptyAction.removeEventListener('click', this.onShowAll);
    for (const btn of this.filterBtns) {
      btn.removeEventListener('click', this.onFilterClick);
    }
    this.sortBtn.removeEventListener('click', this.onSortToggle);
    this.search.removeEventListener('input', this.onSearchInput);
    document.removeEventListener('click', this.onOtherActivity);
    document.removeEventListener('keydown', this.onOtherActivity);
    this.preview.unbind();
    if (this.expiryTimer !== undefined) {
      window.clearInterval(this.expiryTimer);
      this.expiryTimer = undefined;
    }
    if (this.freshTimer !== undefined) {
      window.clearTimeout(this.freshTimer);
      this.freshTimer = undefined;
    }
    this.list.replaceChildren();
  }

  /**
   * Re-time every row's "Expires in ..." label in place. The rows keep their
   * identity so a background tick cannot steal focus or hover mid-read.
   */
  private refreshExpiries() {
    const labels = this.list.querySelectorAll<HTMLElement>('[data-expires-at]');
    for (const label of labels) {
      const expiresAt = Number(label.dataset.expiresAt);
      const remaining = expiresAt - Date.now();
      label.textContent = formatExpiry(remaining);
      this.setExpiryTone(label, remaining);
    }
  }

  /** Swap the label's urgency class to match the time left. */
  private setExpiryTone(label: HTMLElement, remainingMs: number) {
    label.classList.remove('is-soon', 'is-urgent');
    const tone = expiryTone(remainingMs);
    if (tone) label.classList.add(tone);
  }

  private onDownloadAll = () => {
    const takes = this.store.list();
    downloadAll(takes);
    const n = takes.length;
    showToast(`Downloading ${n} ${n === 1 ? 'take' : 'takes'}`);
  };

  private onClear = () => {
    // Two-step: first click arms ("Confirm clear?"), second actually clears.
    if (!this.clearArmed) {
      this.armClear();
      return;
    }
    const n = this.store.list().length;
    const removed = this.store.clear();
    this.disarmClear();
    showToast(`Cleared ${n} ${n === 1 ? 'take' : 'takes'}`, {
      label: 'Undo',
      // Put every take back where it was - same ids, timestamps and order - so
      // the restore is exact rather than a fresh re-add with today's date.
      onClick: () => removed.forEach((r, i) => this.store.reinsert(r, i)),
      // No undo is possible any more: hand every name back so a later rename
      // is not suffixed onto a name that is actually free.
      onDrop: () => removed.forEach((r) => this.store.releaseName(r.filename)),
    });
  };

  /** First click: turn Clear into a danger-tinted "Confirm clear?" for a beat. */
  private armClear(): void {
    this.clearArmed = true;
    this.clearBtn.textContent = 'Confirm clear?';
    this.clearBtn.classList.add('is-armed');
    this.clearTimer = window.setTimeout(() => this.disarmClear(), 4000);
  }

  /** Revert Clear to idle: text, tint, armed flag, and any pending timer. */
  private disarmClear(): void {
    this.clearArmed = false;
    window.clearTimeout(this.clearTimer);
    this.clearTimer = undefined;
    this.clearBtn.textContent = this.clearLabel;
    this.clearBtn.classList.remove('is-armed');
  }

  /**
   * Any interaction that is NOT the armed confirm itself drops the arm.
   *
   * A click or keypress anywhere else - a filter chip, a row's Remove, a
   * shortcut, a search keystroke - means the user has moved on to some other
   * job, and a danger-tinted "Confirm clear?" left standing over that is a
   * trap for the next stray click: it would wipe the gallery when the user
   * meant something else entirely. The press ON the button is what keeps the
   * arm alive - the second (confirming) click, or Enter/Space on it - so the
   * two-step flow is untouched. Document-level, because the confirm must die
   * even for activity outside the gallery strip: the preview dialog, the
   * settings drawer, the session bar. The 4-second timer still stands as the
   * backstop for anything that is neither (see armClear).
   */
  private onOtherActivity = (e: Event) => {
    if (!this.clearArmed) return;
    const target = e.target as Node | null;
    if (target && this.clearBtn.contains(target)) return;
    this.disarmClear();
  };

  /**
   * The empty state's way out: drop the name query and the kind filter so the
   * whole gallery is listed again.
   *
   * "Show all takes" is a pick like the All chip - the user asked for this
   * view on purpose - so it is stored as the filter of record, unlike the
   * courtesy widening `reveal()` does. Focus goes to the All chip because the
   * button that was just pressed disappears with the message: leaving focus
   * on a detached button would drop a keyboard user back at the document
   * start, and the chip is the control that now describes the restored view.
   */
  private onShowAll = () => {
    this.clearSearch();
    this.setFilter('all');
    setGalleryFilter('all');
    this.filterBtns.find((b) => b.dataset.filter === 'all')?.focus();
  };

  /** Set the list filter from a chip's `data-filter`, then re-render. */
  private onFilterClick = (e: Event) => {
    const btn = e.currentTarget as HTMLElement;
    const kind = btn.dataset.filter as GalleryFilter | undefined;
    if (!kind) return;
    this.setFilter(kind);
    // The store of record is the click, not setFilter(): reveal() widens the
    // filter as a courtesy to show a hidden row, and that must not overwrite
    // the filter the user actually picked.
    setGalleryFilter(kind);
  };

  /**
   * Write each chip's count badge, or blank it while the gallery is empty.
   *
   * The numbers answer "how much is behind this chip" before it is clicked -
   * the only place a zero reads as information rather than an empty result:
   * an empty gallery has no count to give, so every badge blanks out entirely
   * (the first visit should not announce three zeros), while a populated one
   * can honestly show a chip that currently holds nothing.
   *
   * Counts are over the whole gallery, not the current view: the chips
   * describe the filters, so "Recordings 3" stays true while "Screenshots" is
   * the active filter.
   */
  private refreshChipCounts(hasAny: boolean) {
    for (const chip of this.filterBtns) {
      const badge = chip.querySelector<HTMLElement>('.chip-count');
      const kind = chip.dataset.filter as TakeKind | 'all' | undefined;
      if (!badge || !kind) continue;
      const total =
        kind === 'all' ? this.store.count() : this.store.byKind(kind).length;
      badge.textContent = hasAny ? String(total) : '';
    }
  }

  /** Switch the view to one kind of take and move the pressed chip with it. */
  private setFilter(kind: GalleryFilter) {
    this.filter = kind;
    this.syncViewControls();
    this.render();
  }

  /**
   * Write the filter chips and the sort label to match the current view.
   *
   * The markup ships with the defaults pressed and labelled, so any other
   * state - a restored preference, a sort toggle - has to be written back
   * onto the controls. One place, so the chip move and the label swap can
   * never disagree with the state they describe.
   */
  private syncViewControls() {
    for (const b of this.filterBtns) {
      const active = b.dataset.filter === this.filter;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    }
    // The sort button's text names the order the rows are in NOW. Its
    // accessible name has to keep that exact text inside it (WCAG 2.5.3: the
    // name must contain the visible label) while still saying what the button
    // does - a bare "Toggle sort order" name superseded the visible label in
    // the accessibility tree, so a screen reader never heard which order was
    // active, in either state. Both halves are rewritten from the one string
    // so the name can never drift from the label it must contain.
    const order = this.sortAsc ? 'Oldest first' : 'Newest first';
    this.sortBtn.textContent = order;
    this.sortBtn.setAttribute('aria-label', `Toggle sort order (${order})`);
  }

  private onSortToggle = () => {
    this.sortAsc = !this.sortAsc;
    setGallerySort(this.sortAsc ? 'oldest' : 'newest');
    this.syncViewControls();
    this.render();
  };

  /**
   * Narrow the view to takes whose filename contains the typed text. Case-
   * insensitive and matched mid-name, so a few characters of any part of the
   * name - a renamed title, a date stamp, an extension - all find their rows.
   */
  private onSearchInput = () => {
    this.query = this.search.value.trim();
    this.render();
  };

  /** Drop the name query without rendering - callers re-render once themselves. */
  private clearSearch() {
    this.query = '';
    this.search.value = '';
  }

  /** The takes to show: filtered by kind and name, then ordered by creation
   *  time. Both filters are views over the store - the bulk actions and the
   *  chip counts stay on the whole gallery. */
  private visibleTakes(): Take[] {
    const query = this.query.toLowerCase();
    const list = (
      this.filter === 'all'
        ? this.store.list()
        : this.store.list().filter((t) => t.kind === this.filter)
    ).filter((t) => t.filename.toLowerCase().includes(query));
    return [...list].sort((a, b) =>
      this.sortAsc ? a.createdAt - b.createdAt : b.createdAt - a.createdAt
    );
  }

  /**
   * Send the keyboard straight to the name search - the `/` shortcut's whole
   * job.
   *
   * The tools strip (search box included) steps aside while the gallery is
   * empty, and a search with nothing behind it is not worth stealing the
   * keystroke for - so the press is honoured only while the box is actually
   * on screen. Focusing also scrolls the box into view, so the caret appears
   * where the eye already is.
   */
  focusSearch(): void {
    if (this.tools.classList.contains('hidden')) return;
    this.search.focus();
    this.search.scrollIntoView({ block: 'nearest' });
  }

  /**
   * Point the user at one take: bring its row into view and mark it fresh.
   *
   * This is the "View" half of the saved-take confirmation - the toast says a
   * take landed in the gallery, which on a short viewport is below the fold,
   * and this is how the promise "it is in Takes" is kept. The view is widened
   * first when the filter or a name search would hide the row, so the jump
   * never lands on a list that does not contain what it was asked to show.
   */
  reveal(takeId: string): void {
    const known = this.store.list().some((t) => t.id === takeId);
    if (!known) return;
    if (!this.visibleTakes().some((t) => t.id === takeId)) {
      this.clearSearch();
      this.setFilter('all');
    }

    this.freshId = takeId;
    window.clearTimeout(this.freshTimer);
    this.freshTimer = window.setTimeout(() => this.clearFresh(), 4000);
    // Re-render so the mark is on the row even before any later store change
    // happens to rebuild it.
    this.render();
    this.rowFor(takeId)?.scrollIntoView({ block: 'nearest' });
  }

  /** Drop the fresh mark without rebuilding rows nobody is interacting with. */
  private clearFresh(): void {
    this.freshId = null;
    this.freshTimer = undefined;
    const row = this.list.querySelector('.take-row.is-fresh');
    row?.classList.remove('is-fresh');
  }

  /** The rendered row for a take, if the current view shows it. */
  private rowFor(takeId: string): HTMLElement | null {
    for (const el of this.list.querySelectorAll<HTMLElement>(
      '[data-take-id]'
    )) {
      if (el.dataset.takeId === takeId) return el;
    }
    return null;
  }

  render() {
    const takes = this.visibleTakes();
    const hasAny = this.store.count() > 0;

    this.emptyState.classList.toggle('hidden', takes.length > 0);
    // "No takes match this filter" said nothing useful to someone who typed a
    // name and got nothing: an empty search result should name the query that
    // produced it, so the typo (or the wrong gallery) is visible at a glance.
    this.emptyMessage.textContent = !hasAny
      ? 'No takes yet. Recordings and screenshots will show up here.'
      : this.query
        ? `No takes match "${this.query}".`
        : 'No takes match this filter.';
    // The way out of a view that matches nothing: the takes are still in the
    // gallery behind the filter or query, and one click drops both. With a
    // genuinely empty gallery there is nothing to widen back to, so the button
    // stays out of the way.
    this.emptyAction.classList.toggle('hidden', !hasAny || takes.length > 0);

    // The chips, name search and sort toggle are views over takes - with an
    // empty gallery every one of them is a control with nothing behind it, so
    // the whole strip steps aside until the first take lands (they come back
    // the moment one does, even if a filter or query then shows nothing: the
    // controls are how you get out of that). Any query goes with the strip: a
    // search box that vanished must never silently filter the takes that
    // arrive later.
    this.tools.classList.toggle('hidden', !hasAny);
    if (!hasAny) this.clearSearch();

    // The buttons act on the whole gallery, so they follow the total rather
    // than what happens to be filtered in.
    this.downloadAllBtn.disabled = !hasAny;
    this.clearBtn.disabled = !hasAny;
    // The count describes the rows on screen, but it sits next to the "Takes"
    // heading where it reads as the gallery's total - and a filtered or
    // searched view made it lie: "1 · 7 B" over a gallery of twelve. Once the
    // view is narrowed it counts as "1 of 12", so the line can never be
    // mistaken for the size of the gallery the heading names. An unfiltered
    // view is the whole gallery and keeps the plain form; the size is still
    // what the listed rows weigh, which "of N" leaves unambiguous.
    const narrowed = this.filter !== 'all' || this.query !== '';
    const total = this.store.count();
    this.count.textContent = takes.length
      ? `${takes.length}${narrowed ? ` of ${total}` : ''} · ${formatBytes(
          takes.reduce((n, t) => n + t.size, 0)
        )}`
      : '';

    this.refreshChipCounts(hasAny);

    // Rebuild wholesale. The lists are small and this is far harder to get out
    // of sync than incremental patching. Every rebuild throws away the row
    // elements a keyboard user may be standing on - a Keep flip, a thumbnail
    // landing - so the focus is snapped up first and put back on the same
    // control of the rebuilt row below (see rowFocus/restoreRowFocus). Without
    // that, one store change drops the keyboard at the document body and the
    // next Tab starts over from the top of the page.
    const focus = this.rowFocus();
    this.list.replaceChildren(...takes.map((take) => this.renderTake(take)));
    this.restoreRowFocus(focus);
  }

  /**
   * Which row control the keyboard is on right now, as facts that outlive the
   * element: the take's id and the button's position in its row. Recorded just
   * before a rebuild, because the rebuild replaces every row element and the
   * focused one goes with them. Returns null when the focus is not on a row
   * button - it belongs to someone else and must not be touched.
   */
  private rowFocus(): { takeId: string; button: number } | null {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return null;
    const row = active.closest<HTMLElement>('[data-take-id]');
    if (!row || !this.list.contains(row)) return null;
    const buttons = [...row.querySelectorAll('button')];
    const button = buttons.indexOf(active as HTMLButtonElement);
    if (button < 0) return null;
    return { takeId: row.dataset.takeId ?? '', button };
  }

  /**
   * Put the keyboard back on the control it was on before the rebuild, now
   * that the rows are new elements. The row may be gone (it was just removed)
   * or its buttons renumbered, in which case there is nothing honest to
   * restore to and the focus is left alone. `preventScroll`: the row is where
   * it was, so restoring focus must not shove the page under the reader.
   */
  private restoreRowFocus(focus: { takeId: string; button: number } | null) {
    if (!focus) return;
    const row = this.rowFor(focus.takeId);
    const control =
      row?.querySelectorAll<HTMLButtonElement>('button')[focus.button];
    control?.focus({ preventScroll: true });
  }

  private renderTake(take: Take): HTMLElement {
    const row = document.createElement('div');
    row.className =
      'take-row flex items-center gap-3 py-2 border-b border-gray-200 dark:border-gray-700 last:border-b-0';
    row.dataset.takeId = take.id;
    // Re-applied on every rebuild so the reveal highlight survives a render
    // triggered by something else (a thumbnail landing, say).
    if (take.id === this.freshId) row.classList.add('is-fresh');

    const icon = document.createElement('button');
    icon.type = 'button';
    icon.className = 'take-thumb';
    icon.title = `Preview ${take.filename}`;
    icon.setAttribute('aria-label', `Preview ${take.filename}`);
    if (take.thumbnailUrl) {
      const img = document.createElement('img');
      img.src = take.thumbnailUrl;
      img.alt = '';
      icon.append(img);
      // A recording's still looks like a photo, so nothing hints it plays on
      // hover. A small play badge says "this is a clip" - and fades on hover
      // as the clip itself takes over.
      if (take.kind === 'recording') {
        const cue = document.createElement('span');
        cue.className = 'thumb-cue';
        cue.setAttribute('aria-hidden', 'true');
        cue.innerHTML =
          '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
        icon.append(cue);
      }
    } else {
      // No thumbnail yet (extraction is still out) or none at all (it gave up
      // - an undecodable blob, a timeout): the glyph keeps the row complete
      // and the button still previews the take. Only the still-out case gets
      // the shimmer, so the gap reads as "loading" while one is genuinely on
      // the way and settles to a plain glyph the moment extraction lands or
      // gives up - a failed extraction used to shimmer forever.
      icon.textContent = take.kind === 'recording' ? '🎬' : '📷';
      if (!take.thumbnailUnavailable) icon.classList.add('is-loading');
    }
    icon.addEventListener('click', () => this.preview.open(take, icon));
    // Hover plays the clip inside the thumbnail itself: muted, looping, no
    // controls - a moving preview, not a player. Screenshots have no motion
    // to show. The video is built on first hover and dropped on leave, so a
    // page of takes does not keep a page of decoders standing by.
    if (take.kind === 'recording') {
      icon.addEventListener('mouseenter', () =>
        this.startHoverPlay(icon, take)
      );
      icon.addEventListener('mouseleave', () => this.stopHoverPlay(icon));
    }

    const detail = document.createElement('div');
    detail.className = 'flex-1 min-w-0';

    const name = document.createElement('p');
    name.className =
      'text-sm font-medium text-gray-900 dark:text-gray-100 truncate';
    name.textContent = take.filename;
    name.title = take.filename;

    const meta = document.createElement('p');
    meta.className = 'text-xs text-gray-500 dark:text-gray-400';
    // "01:23 · 4.5 MB · WebM · Today, 14:32": the same facts line the preview
    // caption shows, built in one place (takeFacts) so the two cannot drift.
    meta.textContent = takeFacts(take);

    // "Expires in 29 days" and friends: the retention window applied to when
    // this take was made. The hook is data-*, not a class, so refreshExpiries()
    // can re-time the labels in place - rebuilding the rows every tick would
    // yank focus and hover out from under anyone reading the list. The label
    // states the cache's policy; a take the cache refused (private window,
    // quota) wears the honest warning instead - it will NOT outlive a reload,
    // and a retention promise it cannot keep is a lie.
    const expires = document.createElement('span');
    expires.className = 'text-xs shrink-0 take-expiry';
    if (take.cacheFailed) {
      // No data-expires-at: there is no retention window to count down, and
      // refreshExpiries() must leave this label alone.
      expires.textContent = "Won't survive a reload";
      expires.title = 'The on-device cache would not take this take';
      expires.classList.add('is-urgent');
    } else if (take.pinned) {
      // A kept take has no countdown to show - it outlives the window by the
      // user's own say-so - and no countdown machinery to re-time, so like
      // the cache-failure warning it carries no data-expires-at and the
      // minute tick leaves it alone.
      expires.textContent = 'Kept';
      expires.title = 'Kept past the 30-day cache window';
    } else {
      expires.dataset.expiresAt = String(take.createdAt + TAKE_TTL_MS);
      const remaining = take.createdAt + TAKE_TTL_MS - Date.now();
      expires.textContent = formatExpiry(remaining);
      this.setExpiryTone(expires, remaining);
    }

    detail.append(name, meta);

    const download = document.createElement('button');
    download.type = 'button';
    download.className = 'btn btn--outline btn--sm shrink-0';
    download.textContent = 'Download';
    download.title = `Download ${take.filename}`;
    download.addEventListener('click', () => {
      downloadBlob(take.blob, take.filename);
    });

    // Keep: hold the take past the cache's 30-day window, or let it go back to
    // counting down. Parked next to the very countdown it governs so the
    // trade is visible in one place. A toggle: the label names the state it
    // is in (aria-pressed carries the same to assistive tech), and both the
    // label and the accessible name are rewritten from the same string so the
    // name can never stop containing the visible text (WCAG 2.5.3) - the same
    // discipline as the sort toggle.
    const keep = document.createElement('button');
    keep.type = 'button';
    keep.className = 'take-keep btn btn--outline btn--sm shrink-0';
    keep.setAttribute('aria-pressed', String(Boolean(take.pinned)));
    const keepLabel = take.pinned ? 'Kept' : 'Keep';
    const keepName = take.pinned
      ? `Kept: let ${take.filename} expire with the 30-day window`
      : `Keep ${take.filename} past the 30-day window`;
    keep.textContent = keepLabel;
    keep.setAttribute('aria-label', keepName);
    keep.title = keepName;
    keep.addEventListener('click', () => {
      this.store.setPinned(take.id, !take.pinned);
    });

    const remove = document.createElement('button');
    remove.type = 'button';
    // A destructive secondary action: same outline pill as Download, but it
    // turns danger on hover so "Remove" still reads as destructive.
    remove.className = 'btn btn--outline btn--danger btn--sm shrink-0';
    remove.textContent = 'Remove';
    remove.title = `Remove ${take.filename} from the gallery`;
    remove.addEventListener('click', () => {
      // Capture where it sat so Undo puts it back in place, not at the front.
      const idx = this.store.list().findIndex((t) => t.id === take.id);
      const record = this.store.remove(take.id);
      const name =
        take.filename.length > 32
          ? `${take.filename.slice(0, 31)}…`
          : take.filename;
      showToast(`Removed ${name}`, {
        label: 'Undo',
        onClick: () => {
          if (record) this.store.reinsert(record, idx < 0 ? 0 : idx);
        },
        // The undo is gone for good: give the name back so it is not held
        // against a take that can never return under it.
        onDrop: () => {
          if (record) this.store.releaseName(record.filename);
        },
      });
    });

    // Expiry + the actions ride together so they can drop below the name on
    // a narrow row instead of squeezing it (see the narrow-viewport rules).
    const actions = document.createElement('div');
    actions.className = 'take-actions';
    actions.append(expires, keep, download, remove);

    row.append(icon, detail, actions);
    return row;
  }

  /**
   * Play the take's clip inside its thumbnail box on hover.
   *
   * The video is muted and looping with no controls - it is a moving preview
   * of the thumbnail, not playback. Autoplay is only ever granted to muted
   * elements, and if the browser refuses anyway the still simply stays.
   */
  private startHoverPlay(thumb: HTMLElement, take: Take) {
    if (thumb.querySelector('video')) return;
    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.src = take.url;
    thumb.append(video);
    // Only reveal the video (and drop the play badge) once frames render - the
    // crossfade in the CSS keys off this, so a hover never pops a black box.
    video.addEventListener('playing', () => thumb.classList.add('is-playing'), {
      once: true,
    });
    void Promise.resolve(video.play()).catch(() => {});
  }

  /** Take the hover video back out, leaving the thumbnail as it was. */
  private stopHoverPlay(thumb: HTMLElement) {
    const video = thumb.querySelector('video');
    if (!video) return;
    thumb.classList.remove('is-playing');
    video.pause();
    video.removeAttribute('src');
    video.remove();
  }
}

/**
 * Download every take in turn.
 *
 * Browsers throttle parallel downloads kicked off by a single gesture, so
 * these are spaced out rather than fired together. Returns how many queued.
 */
export function downloadAll(takes: readonly Take[], delayMs = 250): number {
  takes.forEach((take, index) => {
    window.setTimeout(
      () => downloadBlob(take.blob, take.filename),
      index * delayMs
    );
  });
  return takes.length;
}
