/**
 * The take model: everything the app produces and the user might want back.
 *
 * Recordings and screenshots are both takes. Keeping one model for both is why
 * "download any or all" means the same thing for a PNG and a WebM, and why
 * there is exactly one place responsible for the lifetime of a blob URL.
 */

import { dedupeFilename } from './filename';

export type TakeKind = 'recording' | 'screenshot';

export interface Take {
  readonly id: string;
  readonly kind: TakeKind;
  readonly blob: Blob;
  /** Object URL for the blob. Revoked when the take is removed or the store is
   *  destroyed - this is the only place that happens. */
  readonly url: string;
  readonly filename: string;
  readonly size: number;
  /** Present for recordings only. */
  readonly durationMs?: number;
  readonly createdAt: number;
  readonly formatName: string;
  /** Small preview image for the gallery, present once one has been made.
   *  Missing is a normal state, not an error: extraction is best-effort and
   *  rows fall back to their glyph. */
  readonly thumbnail?: Blob;
  /** Object URL for the thumbnail, subject to the same lifetime rules as
   *  `url` - revoked by the store, never by the view. */
  readonly thumbnailUrl?: string;
  /** Set when a thumbnail attempt finished and produced nothing - an
   *  undecodable blob, a timeout, a canvas that refuses to be read back. The
   *  row then shows its glyph for good instead of shimmering on for a still
   *  that is never coming. Persisted alongside the take so a refresh (or a
   *  remove -> undo round-trip) cannot resurrect the wait; a later attempt
   *  that does produce a still clears it. */
  readonly thumbnailUnavailable?: boolean;
  /**
   * Set when the take could not be written to the on-device cache - a full
   * quota, a private window with storage blocked. The take itself is fine
   * (listed, playable, downloadable); it just will not survive a reload. The
   * gallery trades the row's "Expires in ..." label for that warning, because
   * a retention promise the cache cannot keep is a lie. Session-only, like the
   * URL fields: stripped from cache records (see toRecord), so a take that DID
   * land in the cache can never come back wearing it.
   */
  readonly cacheFailed?: boolean;
  /**
   * Kept: exempt from the cache's retention window. The 30-day sweep is a
   * default, not a verdict - this mark is the user's own say-so that a take
   * outlives it. Persisted like every other fact about the take (it is not
   * one of the session-only fields stripped by toRecord), because "kept" that
   * forgets itself on a reload keeps nothing.
   */
  readonly pinned?: boolean;
}

export interface TakeInput {
  kind: TakeKind;
  blob: Blob;
  filename: string;
  formatName: string;
  durationMs?: number;
  createdAt?: number;
}

/**
 * Everything about a take that survives a refresh: the model minus `url` and
 * `thumbnailUrl`, which name memory in this tab and must be rebuilt on
 * restore. The thumbnail blob itself survives - it is the picture, not a
 * reference to one.
 */
export type TakeRecord = Omit<Take, 'url' | 'thumbnailUrl' | 'cacheFailed'>;

/**
 * The slice of persistence the store needs. An interface rather than a direct
 * dependency on the IndexedDB module so the store can be tested against a
 * plain fake and the storage choice can change without touching the model.
 */
export interface TakePersistence {
  put(record: TakeRecord): Promise<void>;
  delete(id: string): Promise<void>;
  clear(): Promise<void>;
  /** Every record still within the cache's retention window, newest first. */
  load(): Promise<TakeRecord[]>;
}

/**
 * A cache that is full, disabled (some private windows), or simply slow must
 * never break a capture: the take is still made, still listed, still
 * downloadable - it just will not survive a refresh. So writes are fire and
 * forget. Failures are reported twice: to the console here, and to the user
 * for the writes that can lose a take outright (see writeThrough).
 */
function warnCacheFailure(err: unknown): void {
  console.warn('Take cache write failed:', err);
}

/**
 * Owns the collection of takes and the blob URLs hanging off them.
 *
 * The URL lifecycle is the reason this exists as a class rather than an array.
 * A blob URL keeps the whole recording in memory until it is explicitly
 * revoked, and the previous single-download code never revoked anything. One
 * leaked URL was survivable; a gallery of a dozen takes would not be.
 *
 * With a cache attached it is also the only writer of cached takes: the same
 * three operations the gallery can perform - add, remove, clear - are the
 * three that reach storage, so the cache cannot drift from what is listed.
 */
export class TakeStore {
  private takes: Take[] = [];
  private listeners = new Set<() => void>();
  private counter = 0;
  /**
   * Ids must be unique across sessions, not just within one: a restored take
   * keeps the id its cache row is keyed by, and a newly generated id must
   * never collide with one from an earlier session - the cache would silently
   * overwrite the older row. A per-session tag makes that true without a
   * persistence round-trip on every add.
   */
  private readonly sessionTag = `${Date.now().toString(36)}${Math.random()
    .toString(36)
    .slice(2, 6)}`;

  constructor(
    private cache?: TakePersistence,
    /**
     * Told when a take could not be cached and is now marked `cacheFailed` -
     * the app's cue to say so on screen (the row label alone sits below the
     * fold on a short viewport). Never called for a stale-update failure
     * (rename, thumbnail), which leaves the take cached under its old shape.
     */
    private onCacheFailed?: (take: Take) => void
  ) {}

  /**
   * Every filename the store has issued this session. A name is never
   * re-issued while a take - live, or removed with its Undo still pending -
   * can come back under it: undoing a removal must find the exact name still
   * waiting, so a remove -> capture -> undo race cannot put two same-named
   * takes back on the shelf. The releases are rename() - once a take has
   * stopped wearing a name for good, nothing can return under it and the name
   * is free to be typed again - and releaseName(), which hands back the name
   * of a removed take the moment its Undo offer is dropped for good.
   */
  private claimedNames = new Set<string>();

  add(input: TakeInput): Take {
    // Two captures in the same second share a timestamp name; the second one
    // gets a numbered suffix instead of a twin. Done here, not at the capture
    // sites, so every way a take can enter the gallery is covered and two
    // adds racing in one tick still land distinct names.
    const filename = dedupeFilename(input.filename, this.claimedNames);
    this.claimedNames.add(filename);
    const take: Take = {
      id: this.nextId(),
      kind: input.kind,
      blob: input.blob,
      url: URL.createObjectURL(input.blob),
      filename,
      size: input.blob.size,
      durationMs: input.durationMs,
      createdAt: input.createdAt ?? Date.now(),
      formatName: input.formatName,
    };

    // Newest first: a take you just made is the one you want to reach for.
    this.takes.unshift(take);
    this.writeThrough(take, true);
    this.emit();
    return take;
  }

  /**
   * Write a take's record to the cache and settle its `cacheFailed` mark from
   * the outcome. Fire and forget, like every write here - a slow cache must
   * never block a capture.
   *
   * `firstWrite` says whether this is the write that first places the take in
   * the cache (add, reinsert). Only those can lose a take outright: when one
   * is refused the take is marked and the app is told, because the gallery
   * must stop promising "Expires in 30 days" for a take the cache never took.
   * A refused rename or thumbnail update only leaves the cached row stale -
   * the take survives the reload under its old shape - so those warn to the
   * console and leave the mark alone. Any success clears the mark: the take
   * is in the cache now, whatever an earlier write did.
   */
  private writeThrough(take: Take, firstWrite: boolean): void {
    this.cache?.put(TakeStore.toRecord(take)).then(
      () => this.markCacheFailed(take.id, false),
      (err: unknown) => {
        warnCacheFailure(err);
        if (firstWrite) this.markCacheFailed(take.id, true);
      }
    );
  }

  /** Set or clear a take's `cacheFailed` mark, telling the app when it is set. */
  private markCacheFailed(id: string, failed: boolean): void {
    const take = this.takes.find((candidate) => candidate.id === id);
    if (!take || Boolean(take.cacheFailed) === failed) return;
    const marked: Take = { ...take, cacheFailed: failed };
    this.takes[this.takes.indexOf(take)] = marked;
    this.emit();
    if (failed) this.onCacheFailed?.(marked);
  }

  /**
   * The take as stored: blob-backed facts only. Both URL fields name memory
   * in this tab and are rebuilt on restore, and `cacheFailed` is the state of
   * THIS session's write - all three are stripped here, the one place that
   * happens. `pinned` is a fact about the take itself and rides along: it is
   * exactly the kind of thing a refresh must remember.
   */
  private static toRecord(take: Take): TakeRecord {
    const {
      url: _url,
      thumbnailUrl: _thumbUrl,
      cacheFailed: _cacheFailed,
      ...record
    } = take;
    return record;
  }

  /**
   * Attach the outcome of a thumbnail attempt: the still itself, or `null`
   * when extraction finished without one. Idempotent, and a no-op for an id
   * that has since been removed or cleared - extraction is async and the user
   * is faster than any decoder. Reports whether the take was still there to
   * receive it.
   *
   * A `null` outcome is a result, not a silence: it marks the take so the
   * gallery can stop waiting on a still that is never coming. Without that
   * mark a failed extraction left the row shimmering as "loading" forever.
   */
  setThumbnail(id: string, thumbnail: Blob | null): boolean {
    const take = this.takes.find((candidate) => candidate.id === id);
    if (!take) return false;

    if (!thumbnail) {
      const givenUp: Take = { ...take, thumbnailUnavailable: true };
      this.takes[this.takes.indexOf(take)] = givenUp;
      this.writeThrough(givenUp, false);
      this.emit();
      return true;
    }

    if (take.thumbnailUrl) URL.revokeObjectURL(take.thumbnailUrl);
    const updated: Take = {
      ...take,
      thumbnail,
      thumbnailUrl: URL.createObjectURL(thumbnail),
      // A still landing is the definitive answer, even after an earlier
      // attempt gave up (the backfill pass retries).
      thumbnailUnavailable: false,
    };
    this.takes[this.takes.indexOf(take)] = updated;

    this.writeThrough(updated, false);
    this.emit();
    return true;
  }

  /**
   * Rename a take. The blob is untouched - this is the name downloads save as
   * - and the new name is written through to the cache so it survives a
   * refresh alongside the take. Returns the name actually applied, or null
   * when the take was gone.
   *
   * Uniqueness is enforced here for the same reason add() enforces it: one
   * filename may belong to one take, or "Download all" saves two files under
   * one name and the browser's own -2 suffix means the name on the row is not
   * the name on disk. A typed name that is already worn lands on the same
   * numbered suffix captures get, and the caller reports what was applied -
   * the user is told, not silently second-guessed.
   */
  rename(id: string, filename: string): string | null {
    const take = this.takes.find((candidate) => candidate.id === id);
    if (!take) return null;

    // The name it stops wearing goes back on the shelf when no other take
    // wears it, so renaming away and back again does not suffix a take with
    // its own abandoned name. Names held by a removed take stay claimed here
    // just the same: remove() keeps them held so an Undo can still find its
    // exact name waiting, and only the Undo offer dropping releases them (see
    // releaseName).
    const wornByAnother = this.takes.some(
      (other) => other.id !== id && other.filename === take.filename
    );
    if (!wornByAnother) this.claimedNames.delete(take.filename);

    const applied = dedupeFilename(filename, this.claimedNames);
    this.claimedNames.add(applied);

    const updated: Take = { ...take, filename: applied };
    this.takes[this.takes.indexOf(take)] = updated;

    this.writeThrough(updated, false);
    this.emit();
    return applied;
  }

  /**
   * Keep a take past the cache's retention window, or hand it back to it.
   *
   * A pin is a fact about the take, not about this visit - it is written
   * through to the cache like a rename, so a kept take keeps surviving the
   * reloads it is being kept for. Un-keeping writes through just the same: a
   * stale `pinned` in a cached row would resurrect a take the user already
   * let go of. Returns false when the take is gone.
   *
   * A refused write is a stale-update failure (see writeThrough): the take
   * survives under its old pin state and only the console is told. Unlike a
   * refused first write, nothing here can lose a take outright.
   */
  setPinned(id: string, pinned: boolean): boolean {
    const take = this.takes.find((candidate) => candidate.id === id);
    if (!take) return false;
    const updated: Take = { ...take, pinned };
    this.takes[this.takes.indexOf(take)] = updated;
    this.writeThrough(updated, false);
    this.emit();
    return true;
  }

  /**
   * Hand back a removed take's name now that its Undo offer is gone for good.
   *
   * remove() keeps the name claimed so an undo can still put the take back
   * exactly as it was, but that hold only needs to last as long as the Undo
   * can still be clicked - once the offer is dropped, nothing can come back
   * under the name and holding it forever would suffix every later rename
   * onto a name that is actually free. A name a live take wears is never
   * released; so called with a name nothing holds, this is a no-op.
   */
  releaseName(filename: string): void {
    const worn = this.takes.some((take) => take.filename === filename);
    if (!worn) this.claimedNames.delete(filename);
  }

  private nextId(): string {
    return `take-${this.sessionTag}-${(++this.counter).toString(36)}`;
  }

  /**
   * Re-populate from the cache. Called once at startup; safe to call on a
   * store that already holds takes (a capture made while the cache was still
   * loading) - existing takes win and the rest merge in by creation time.
   */
  async restore(): Promise<void> {
    if (!this.cache) return;

    let records: TakeRecord[];
    try {
      records = await this.cache.load();
    } catch (err) {
      warnCacheFailure(err);
      return;
    }

    const held = new Set(this.takes.map((take) => take.id));
    const restored = records
      // A record whose id is already listed was written by this session's own
      // add(); listing it twice would double every download.
      .filter((record) => !held.has(record.id))
      .map((record) => {
        // Claimed verbatim - a cached take comes back under the name it was
        // saved with, and no new capture may take that name from it.
        this.claimedNames.add(record.filename);
        return {
          ...record,
          url: URL.createObjectURL(record.blob),
          // Rows cached before thumbnails existed simply have no `thumbnail`;
          // they restore without one and pick it up from the backfill pass.
          thumbnailUrl: record.thumbnail
            ? URL.createObjectURL(record.thumbnail)
            : undefined,
        };
      });
    if (restored.length === 0) return;

    this.takes = [...this.takes, ...restored].sort(
      (a, b) => b.createdAt - a.createdAt
    );
    this.emit();
  }

  /** Remove one take and release its blob URLs. Returns what was removed (blobs
   *  intact, object URLs revoked) so a caller can undo the removal. The take's
   *  filename stays claimed while that undo is still offered - see
   *  releaseName() for when it is handed back. */
  remove(id: string): TakeRecord | undefined {
    const index = this.takes.findIndex((take) => take.id === id);
    if (index === -1) return undefined;

    const [removed] = this.takes.splice(index, 1);
    const record = TakeStore.toRecord(removed);
    TakeStore.release(removed);
    this.cache?.delete(id).catch(warnCacheFailure);
    this.emit();
    return record;
  }

  /** Remove every take, releasing every blob URLs. Returns what was removed so a
   *  caller can undo the clear. */
  clear(): TakeRecord[] {
    const removed = this.takes.map((take) => TakeStore.toRecord(take));
    for (const take of this.takes) TakeStore.release(take);
    const had = this.takes.length > 0;
    this.takes = [];
    this.cache?.clear().catch(warnCacheFailure);
    if (had) this.emit();
    return removed;
  }

  /**
   * Put a take back exactly as it was - same id, timestamp, filename and
   * thumbnail - to undo a Remove or Clear. `add()` cannot do this: it would
   * mint a fresh id, today's date and a deduped name, silently changing what
   * is being restored. Re-inserts at `index` so the list order comes back too.
   */
  reinsert(record: TakeRecord, index = 0): Take {
    // The name is claimed, not deduped: this is the exact take coming back,
    // and add() already kept any newcomer off its name while it was away.
    this.claimedNames.add(record.filename);
    const take: Take = {
      ...record,
      url: URL.createObjectURL(record.blob),
      thumbnailUrl: record.thumbnail
        ? URL.createObjectURL(record.thumbnail)
        : undefined,
    };
    this.takes.splice(index, 0, take);
    this.writeThrough(take, true);
    this.emit();
    return take;
  }

  /**
   * Release everything. The store is unusable afterwards.
   *
   * Deliberately does not touch the cache: this is the page going away, not
   * the user saying "forget my takes".
   */
  destroy(): void {
    for (const take of this.takes) TakeStore.release(take);
    this.takes = [];
    this.listeners.clear();
  }

  /** Every blob URL a take holds. Both are owned here and revoked nowhere else. */
  private static release(take: Take): void {
    URL.revokeObjectURL(take.url);
    if (take.thumbnailUrl) URL.revokeObjectURL(take.thumbnailUrl);
  }

  list(): readonly Take[] {
    return this.takes;
  }

  count(): number {
    return this.takes.length;
  }

  totalBytes(): number {
    return this.takes.reduce((total, take) => total + take.size, 0);
  }

  byKind(kind: TakeKind): readonly Take[] {
    return this.takes.filter((take) => take.kind === kind);
  }

  /**
   * Subscribe to changes. Returns the unsubscribe function, so wiring it up is
   * a single call with no bookkeeping on the caller.
   */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit() {
    // Snapshot first: a listener may subscribe or unsubscribe while being
    // called, and that must not change who is notified for this change.
    const listeners = Array.from(this.listeners);
    for (const listener of listeners) listener();
  }
}
