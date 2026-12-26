import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TakeRecord, TakeStore } from './takes';

/**
 * jsdom implements neither createObjectURL nor revokeObjectURL. The whole
 * point of TakeStore is the URL lifecycle, so these are stubbed and asserted
 * on rather than worked around.
 */
let created: string[];
let revoked: string[];
let counter = 0;

beforeEach(() => {
  created = [];
  revoked = [];
  counter = 0;
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => {
      const url = `blob:test/${++counter}`;
      created.push(url);
      return url;
    }),
    revokeObjectURL: vi.fn((url: string) => {
      revoked.push(url);
    }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const take = (blob = new Blob(['abc'])) => ({
  kind: 'recording' as const,
  blob,
  filename: 'take.webm',
  formatName: 'VP9',
});

describe('TakeStore.add', () => {
  it('records the take with its blob size', () => {
    const store = new TakeStore();
    const added = store.add(take(new Blob(['hello'])));

    expect(added.size).toBe(5);
    expect(added.kind).toBe('recording');
    expect(added.filename).toBe('take.webm');
  });

  it('gives each take a blob URL', () => {
    const store = new TakeStore();
    const added = store.add(take());

    expect(added.url).toBe('blob:test/1');
    expect(created).toEqual(['blob:test/1']);
  });

  it('puts the newest take first', () => {
    // The take you just made is the one you want to reach for.
    const store = new TakeStore();
    const first = store.add({ ...take(), filename: 'first.webm' });
    const second = store.add({ ...take(), filename: 'second.webm' });

    expect(store.list().map((t) => t.id)).toEqual([second.id, first.id]);
  });

  it('gives every take a distinct id', () => {
    const store = new TakeStore();
    const a = store.add(take());
    const b = store.add(take());

    expect(a.id).not.toBe(b.id);
  });

  it('carries the recording duration when there is one', () => {
    const store = new TakeStore();
    expect(store.add({ ...take(), durationMs: 42_000 }).durationMs).toBe(
      42_000
    );
  });

  it('leaves the duration undefined for a screenshot', () => {
    const store = new TakeStore();
    const shot = store.add({ ...take(), kind: 'screenshot' });

    expect(shot.kind).toBe('screenshot');
    expect(shot.durationMs).toBeUndefined();
  });

  it('numbers same-stamped takes instead of naming them alike', () => {
    // Two captures inside one second generate the same timestamp filename;
    // the rows must still tell each other apart.
    const store = new TakeStore();
    const names = [
      store.add({ ...take(), filename: '20261119160518.png' }).filename,
      store.add({ ...take(), filename: '20261119160518.png' }).filename,
      store.add({ ...take(), filename: '20261119160518.png' }).filename,
    ];

    expect(names).toEqual([
      '20261119160518.png',
      '20261119160518-2.png',
      '20261119160518-3.png',
    ]);
  });

  it('fills the lowest free suffix when one is already held', () => {
    const store = new TakeStore();
    store.add({ ...take(), filename: 'shot-2.png' });
    const second = store.add({ ...take(), filename: 'shot.png' });
    const third = store.add({ ...take(), filename: 'shot.png' });

    expect(second.filename).toBe('shot.png');
    expect(third.filename).toBe('shot-3.png');
  });

  it('does not re-issue the name of a removed take', () => {
    // A name is held while the Undo offer can still put the take back exactly
    // as it was; the newcomer gets the suffix instead. (Once the offer is
    // gone for good, releaseName hands the name back - see its own tests.)
    const store = new TakeStore();
    const gone = store.add({ ...take(), filename: 'shot.png' });
    store.remove(gone.id);

    expect(store.add({ ...take(), filename: 'shot.png' }).filename).toBe(
      'shot-2.png'
    );
  });
});

describe('TakeStore.releaseName', () => {
  it('hands the name back to a later rename, unsuffixed', () => {
    // The visible symptom this fixes: with the name still held, renaming
    // another take to the freed name came back as "shot-2" even though
    // "shot" belonged to nobody.
    const store = new TakeStore();
    const gone = store.add({ ...take(), filename: 'shot.png' });
    const other = store.add({ ...take(), filename: 'clip.webm' });
    store.remove(gone.id);

    store.releaseName(gone.filename);

    expect(store.rename(other.id, 'shot.png')).toBe('shot.png');
  });

  it('hands the name back to a later add', () => {
    const store = new TakeStore();
    const gone = store.add({ ...take(), filename: 'shot.png' });
    store.remove(gone.id);

    store.releaseName(gone.filename);

    expect(store.add({ ...take(), filename: 'shot.png' }).filename).toBe(
      'shot.png'
    );
  });

  it('never frees a name a live take is wearing', () => {
    const store = new TakeStore();
    store.add({ ...take(), filename: 'shot.png' });

    store.releaseName('shot.png');

    expect(store.add({ ...take(), filename: 'shot.png' }).filename).toBe(
      'shot-2.png'
    );
  });

  it('is a no-op for a name nothing holds', () => {
    const store = new TakeStore();

    expect(() => store.releaseName('ghost.png')).not.toThrow();
    expect(store.add({ ...take(), filename: 'ghost.png' }).filename).toBe(
      'ghost.png'
    );
  });
});

describe('TakeStore.remove', () => {
  it('drops the take and revokes exactly its URL', () => {
    const store = new TakeStore();
    const keep = store.add({ ...take(), filename: 'keep.webm' });
    const gone = store.add({ ...take(), filename: 'gone.webm' });

    store.remove(gone.id);

    expect(store.list().map((t) => t.id)).toEqual([keep.id]);
    expect(revoked).toEqual([gone.url]);
  });

  it('does not revoke a take that stays', () => {
    const store = new TakeStore();
    const keep = store.add(take());
    store.add(take());
    store.clear();
    revoked.length = 0;

    store.remove(keep.id);
    expect(revoked).not.toContain(keep.url);
  });

  it('is a no-op for an unknown id', () => {
    const store = new TakeStore();
    store.add(take());

    expect(() => store.remove('nope')).not.toThrow();
    expect(store.count()).toBe(1);
    expect(revoked).toEqual([]);
  });

  it('leaves the store usable afterwards', () => {
    const store = new TakeStore();
    store.remove(store.add(take()).id);
    const again = store.add(take());

    expect(store.list()).toHaveLength(1);
    expect(store.list()[0].id).toBe(again.id);
  });
});

describe('TakeStore.clear', () => {
  it('revokes every URL and empties the list', () => {
    const store = new TakeStore();
    const a = store.add(take());
    const b = store.add(take());

    store.clear();

    expect(store.list()).toEqual([]);
    expect(revoked).toEqual([b.url, a.url]);
  });

  it('is safe on an empty store', () => {
    const store = new TakeStore();
    expect(() => store.clear()).not.toThrow();
    expect(revoked).toEqual([]);
  });
});

describe('TakeStore.destroy', () => {
  it('revokes everything and stops notifying', () => {
    const store = new TakeStore();
    const listener = vi.fn();
    store.onChange(listener);
    store.add(take());

    store.destroy();
    listener.mockClear();
    expect(revoked).toHaveLength(1);

    store.add(take());
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('TakeStore accounting', () => {
  it('counts takes of every kind', () => {
    const store = new TakeStore();
    store.add({ ...take(new Blob(['ab'])), kind: 'recording' });
    store.add({ ...take(new Blob(['cde'])), kind: 'screenshot' });
    store.add({ ...take(new Blob(['f'])), kind: 'recording' });

    expect(store.count()).toBe(3);
    expect(store.byKind('recording')).toHaveLength(2);
    expect(store.byKind('screenshot')).toHaveLength(1);
  });

  it('totals the bytes across takes', () => {
    const store = new TakeStore();
    store.add(take(new Blob(['ab'])));
    store.add(take(new Blob(['cde'])));

    expect(store.totalBytes()).toBe(5);
  });

  it('reports zero for nothing captured', () => {
    const store = new TakeStore();
    expect(store.totalBytes()).toBe(0);
    expect(store.count()).toBe(0);
  });

  it('keeps the total honest as takes are removed', () => {
    const store = new TakeStore();
    const gone = store.add(take(new Blob(['abcd'])));
    store.add(take(new Blob(['ef'])));

    expect(store.totalBytes()).toBe(6);
    store.remove(gone.id);
    expect(store.totalBytes()).toBe(2);
  });
});

describe('TakeStore.onChange', () => {
  it('notifies when a take is added', () => {
    const store = new TakeStore();
    const listener = vi.fn();
    store.onChange(listener);

    store.add(take());
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('notifies on removal and on clear', () => {
    const store = new TakeStore();
    const listener = vi.fn();
    store.onChange(listener);
    const added = store.add(take());
    listener.mockClear();

    store.remove(added.id);
    store.add(take());
    store.clear();

    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('stops notifying after unsubscribe', () => {
    const store = new TakeStore();
    const listener = vi.fn();
    const unsubscribe = store.onChange(listener);

    unsubscribe();
    store.add(take());

    expect(listener).not.toHaveBeenCalled();
  });

  it('does not notify when a no-op removal happens', () => {
    const store = new TakeStore();
    const listener = vi.fn();
    store.add(take());
    listener.mockClear();

    store.remove('nope');
    expect(listener).not.toHaveBeenCalled();
  });

  it('supports several listeners at once', () => {
    const store = new TakeStore();
    const a = vi.fn();
    const b = vi.fn();
    store.onChange(a);
    store.onChange(b);
    store.add(take());

    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });
});

/**
 * A minimal cache that records what the store asked of it. The IndexedDB
 * implementation has its own tests; this pins the store's write-through
 * contract against a plain fake.
 */
class FakeCache {
  records = new Map<string, TakeRecord>();
  put = vi.fn(async (record: TakeRecord) => {
    this.records.set(record.id, record);
  });
  delete = vi.fn(async (id: string) => {
    this.records.delete(id);
  });
  clear = vi.fn(async () => {
    this.records.clear();
  });
  load = vi.fn(async () =>
    Array.from(this.records.values()).sort((a, b) => b.createdAt - a.createdAt)
  );
}

describe('TakeStore caching', () => {
  it('writes each take through to the cache without its URL', () => {
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    const added = store.add(take());

    expect(cache.put).toHaveBeenCalledTimes(1);
    const record = cache.put.mock.calls[0][0];
    expect(record.id).toBe(added.id);
    expect(record.blob).toBe(added.blob);
    expect('url' in record).toBe(false);
  });

  it('removes and clears through to the cache too', () => {
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    const added = store.add(take());

    store.remove(added.id);
    expect(cache.delete).toHaveBeenCalledWith(added.id);

    store.add(take());
    store.clear();
    expect(cache.clear).toHaveBeenCalledTimes(1);
  });

  it('still records the take when the cache refuses it', () => {
    // A full or disabled cache must not lose the capture itself - the take is
    // still made and downloadable, it just will not survive a refresh.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = new FakeCache();
    cache.put.mockRejectedValue(new Error('quota'));
    const store = new TakeStore(cache);

    const added = store.add(take());

    expect(store.list()).toEqual([added]);
    expect(store.count()).toBe(1);
    warn.mockRestore();
  });

  it('marks a take the cache refuses as one that will not survive a reload', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = new FakeCache();
    cache.put.mockRejectedValue(new Error('quota'));
    const store = new TakeStore(cache);

    const added = store.add(take());

    await vi.waitFor(() => {
      expect(store.list()[0].cacheFailed).toBe(true);
    });
    // The mark is about the cache only - the take itself is untouched.
    expect(store.list()[0].id).toBe(added.id);
    expect(store.count()).toBe(1);
    warn.mockRestore();
  });

  it('tells the app when a take could not be cached', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = new FakeCache();
    cache.put.mockRejectedValue(new Error('quota'));
    const onCacheFailed = vi.fn();
    const store = new TakeStore(cache, onCacheFailed);

    store.add(take());

    await vi.waitFor(() => {
      expect(onCacheFailed).toHaveBeenCalledTimes(1);
    });
    expect(onCacheFailed.mock.calls[0][0].cacheFailed).toBe(true);
    warn.mockRestore();
  });

  it('drops the mark once a later write lands', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = new FakeCache();
    cache.put.mockRejectedValueOnce(new Error('quota'));
    const store = new TakeStore(cache);
    store.add(take());
    await vi.waitFor(() => expect(store.list()[0].cacheFailed).toBe(true));

    // The rename's write-through gets through: the take is cached after all,
    // and the row may go back to counting down to its expiry.
    store.rename(store.list()[0].id, 'better.webm');

    await vi.waitFor(() => {
      expect(store.list()[0].cacheFailed).toBeFalsy();
    });
    expect(store.list()[0].filename).toBe('better.webm');
    warn.mockRestore();
  });

  it('marks a put-back the cache refuses too', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    const added = store.add(take());
    await vi.waitFor(() => expect(cache.put).toHaveBeenCalledTimes(1));
    const record = store.remove(added.id) as TakeRecord;

    // The Undo put-back is a first write again - it can lose the take again.
    cache.put.mockRejectedValue(new Error('quota'));
    store.reinsert(record);

    await vi.waitFor(() => {
      expect(store.list()[0].cacheFailed).toBe(true);
    });
    warn.mockRestore();
  });

  it('leaves a cached take unmarked when only a later update write fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    store.add(take());
    await vi.waitFor(() => expect(cache.put).toHaveBeenCalledTimes(1));

    cache.put.mockRejectedValueOnce(new Error('quota'));
    store.rename(store.list()[0].id, 'better.webm');

    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    // The take IS in the cache, under its old name - a stale update is not a
    // lost take, so the row keeps its expiry label.
    expect(store.list()[0].cacheFailed).toBeFalsy();
    warn.mockRestore();
  });

  it('never writes the cache-failure mark into a cache record', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = new FakeCache();
    cache.put.mockRejectedValueOnce(new Error('quota'));
    const store = new TakeStore(cache);
    store.add(take());
    await vi.waitFor(() => expect(store.list()[0].cacheFailed).toBe(true));

    // A later write that lands must not carry the stale mark into the cache -
    // it would come back on the next load wearing a warning for a take that
    // did survive.
    store.setThumbnail(store.list()[0].id, new Blob(['still']));
    await vi.waitFor(() => expect(cache.put).toHaveBeenCalledTimes(2));

    const record = cache.put.mock.calls[1][0] as TakeRecord;
    expect('cacheFailed' in record).toBe(false);
    warn.mockRestore();
  });

  it('restores cached takes newest first', async () => {
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    store.add({ ...take(), createdAt: 1_000 });
    store.add({ ...take(), createdAt: 3_000 });

    // A fresh session over the same cache.
    const reborn = new TakeStore(cache);
    await reborn.restore();

    expect(reborn.count()).toBe(2);
    expect(reborn.list().map((t) => t.createdAt)).toEqual([3_000, 1_000]);
    expect(reborn.list().every((t) => t.url.startsWith('blob:test/'))).toBe(
      true
    );
  });

  it('merges takes made while the restore was still loading', async () => {
    const cache = new FakeCache();
    const seed = new TakeStore(cache);
    seed.add({ ...take(), createdAt: 1_000 });

    const reborn = new TakeStore(cache);
    const early = reborn.add({ ...take(), createdAt: 2_000 });
    await reborn.restore();

    expect(reborn.list().map((t) => t.createdAt)).toEqual([2_000, 1_000]);
    // No take is listed twice: "Download all" would double-download it.
    expect(reborn.list().filter((t) => t.id === early.id)).toHaveLength(1);
  });

  it('survives a cache that fails to load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = new FakeCache();
    cache.load.mockRejectedValue(new Error('no idb in this window'));
    const store = new TakeStore(cache);

    await expect(store.restore()).resolves.toBeUndefined();
    expect(store.count()).toBe(0);
    warn.mockRestore();
  });

  it('removes a restored take from the cache by the id it came back with', async () => {
    const cache = new FakeCache();
    const seed = new TakeStore(cache);
    seed.add(take());

    const reborn = new TakeStore(cache);
    await reborn.restore();
    reborn.remove(reborn.list()[0].id);

    expect(cache.delete).toHaveBeenCalledWith(seed.list()[0].id);
    expect(cache.records.size).toBe(0);
  });

  it('does not empty the cache when the store is destroyed', async () => {
    // destroy() is the page going away, not the user forgetting their takes.
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    store.add(take());

    store.destroy();

    expect(cache.clear).not.toHaveBeenCalled();
    expect(cache.records.size).toBe(1);
  });
});

describe('TakeStore thumbnails', () => {
  const thumb = () => new Blob(['thumb']);

  it('attaches a thumbnail later and writes it through', () => {
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    const added = store.add(take());

    expect(store.setThumbnail(added.id, thumb())).toBe(true);

    const updated = store.list()[0];
    expect(updated.thumbnail).toBeDefined();
    expect(updated.thumbnailUrl).toBeDefined();
    // The blob persists, its URL does not: same contract as `url`.
    const stored = cache.records.get(added.id);
    expect(stored?.thumbnail).toBeDefined();
    expect(stored).not.toHaveProperty('thumbnailUrl');
    expect(stored).not.toHaveProperty('url');
  });

  it('notifies listeners when a thumbnail lands', () => {
    const store = new TakeStore();
    const added = store.add(take());
    const listener = vi.fn();
    store.onChange(listener);

    store.setThumbnail(added.id, thumb());

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('is a no-op for a take that has been removed', () => {
    // Extraction is async and the user is faster than any decoder.
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    const added = store.add(take());
    store.remove(added.id);

    expect(store.setThumbnail(added.id, thumb())).toBe(false);
    expect(cache.records.size).toBe(0);
  });

  it('marks the take when extraction produces nothing', () => {
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    const added = store.add(take());
    const listener = vi.fn();
    store.onChange(listener);

    expect(store.setThumbnail(added.id, null)).toBe(true);

    const updated = store.list()[0];
    expect(updated.thumbnailUnavailable).toBe(true);
    expect(updated.thumbnail).toBeUndefined();
    // The give-up mark is a fact about the take, so it survives a refresh.
    expect(cache.records.get(added.id)?.thumbnailUnavailable).toBe(true);
    // The gallery re-renders on the outcome, whichever way it went.
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('clears the give-up mark when a still lands later', () => {
    // The backfill pass retries a failed extraction, so "gone for good" is
    // only true until a later attempt proves otherwise.
    const store = new TakeStore();
    const added = store.add(take());
    store.setThumbnail(added.id, null);

    store.setThumbnail(added.id, thumb());

    const updated = store.list()[0];
    expect(updated.thumbnailUnavailable).toBe(false);
    expect(updated.thumbnail).toBeDefined();
  });

  it('keeps the give-up mark across a remove and undo', () => {
    const store = new TakeStore();
    const added = store.add(take());
    store.setThumbnail(added.id, null);

    const record = store.remove(added.id);
    if (record) store.reinsert(record);

    expect(store.list()[0].thumbnailUnavailable).toBe(true);
  });

  it('restores the give-up mark from the cache', async () => {
    const cache = new FakeCache();
    const seed = new TakeStore(cache);
    const added = seed.add(take());
    seed.setThumbnail(added.id, null);

    const reborn = new TakeStore(cache);
    await reborn.restore();

    expect(reborn.list()[0].thumbnailUnavailable).toBe(true);
    expect(reborn.list()[0].thumbnail).toBeUndefined();
  });

  it('replaces a thumbnail and releases the old URL', () => {
    const store = new TakeStore();
    const added = store.add(take());
    store.setThumbnail(added.id, thumb());
    const first = store.list()[0].thumbnailUrl;

    store.setThumbnail(added.id, thumb());

    expect(store.list()[0].thumbnailUrl).not.toBe(first);
    expect(revoked).toContain(first);
  });

  it('releases the thumbnail URL alongside the take URL', () => {
    const store = new TakeStore();
    const added = store.add(take());
    store.setThumbnail(added.id, thumb());
    const takeUrl = store.list()[0].url;
    const thumbUrl = store.list()[0].thumbnailUrl;

    store.remove(added.id);

    expect(revoked).toContain(takeUrl);
    expect(revoked).toContain(thumbUrl);
  });

  it('releases every thumbnail URL on clear and on destroy', () => {
    const store = new TakeStore();
    const a = store.add(take());
    const b = store.add(take());
    store.setThumbnail(a.id, thumb());
    const takeA = store.list().find((t) => t.id === a.id);
    const takeB = store.list().find((t) => t.id === b.id);

    store.clear();

    // Two take URLs and the one thumbnail URL.
    expect(revoked).toContain(takeA?.url);
    expect(revoked).toContain(takeA?.thumbnailUrl);
    expect(revoked).toContain(takeB?.url);

    const c = store.add(take());
    store.setThumbnail(c.id, thumb());
    const thumbUrl = store.list().find((t) => t.id === c.id)?.thumbnailUrl;

    store.destroy();
    expect(revoked).toContain(thumbUrl);
  });

  it('rebuilds the thumbnail URL on restore', async () => {
    const cache = new FakeCache();
    const seed = new TakeStore(cache);
    const added = seed.add(take());
    seed.setThumbnail(added.id, thumb());

    const reborn = new TakeStore(cache);
    await reborn.restore();

    const restored = reborn.list()[0];
    expect(restored.thumbnail).toBeDefined();
    expect(restored.thumbnailUrl).toBeDefined();
    // A fresh URL for this session, not the dead one from the last.
    expect(restored.thumbnailUrl).not.toBe(seed.list()[0].thumbnailUrl);
  });

  it('restores old rows that predate thumbnails without one', async () => {
    const cache = new FakeCache();
    const seed = new TakeStore(cache);
    seed.add(take());

    const reborn = new TakeStore(cache);
    await reborn.restore();

    expect(reborn.list()[0].thumbnail).toBeUndefined();
    expect(reborn.list()[0].thumbnailUrl).toBeUndefined();
  });
});

describe('TakeStore.rename', () => {
  it('changes the name without touching the blob or its URLs', () => {
    const store = new TakeStore();
    const added = store.add(take());

    expect(store.rename(added.id, 'demo.webm')).toBe('demo.webm');

    const renamed = store.list()[0];
    expect(renamed.filename).toBe('demo.webm');
    expect(renamed.blob).toBe(added.blob);
    expect(renamed.url).toBe(added.url);
    expect(revoked).toEqual([]);
  });

  it('reports null for an id that is not in the store', () => {
    const store = new TakeStore();

    expect(store.rename('nope', 'demo.webm')).toBeNull();
  });

  it('suffixes a name another take already wears, keeping names unique', () => {
    // Two takes, one download name: "Download all" would save two files as
    // shot.png and the browser's own -2 suffix would mean the name on the row
    // is not the name on disk - the same hole the capture-side dedupe closes.
    const store = new TakeStore();
    store.add({ ...take(), filename: 'shot.png' });
    const other = store.add({ ...take(), filename: 'other.png' });

    expect(store.rename(other.id, 'shot.png')).toBe('shot-2.png');

    expect(
      store
        .list()
        .map((t) => t.filename)
        .sort()
    ).toEqual(['shot-2.png', 'shot.png']);
  });

  it('walks past every collision until a free name is found', () => {
    const store = new TakeStore();
    store.add({ ...take(), filename: 'shot.png' });
    store.add({ ...take(), filename: 'shot-2.png' });
    const other = store.add({ ...take(), filename: 'other.png' });

    expect(store.rename(other.id, 'shot.png')).toBe('shot-3.png');
  });

  it('lets a take reclaim its own abandoned name without a suffix', () => {
    const store = new TakeStore();
    const added = store.add({ ...take(), filename: 'shot.png' });

    expect(store.rename(added.id, 'demo.webm')).toBe('demo.webm');
    expect(store.rename(added.id, 'shot.png')).toBe('shot.png');
  });

  it('keeps a removed take name reserved so Undo can restore it verbatim', () => {
    const store = new TakeStore();
    const gone = store.add({ ...take(), filename: 'shot.png' });
    const record = store.remove(gone.id) as TakeRecord;
    const other = store.add({ ...take(), filename: 'other.png' });

    // The name is not free: the Undo for `gone` still has to land on it.
    expect(store.rename(other.id, 'shot.png')).toBe('shot-2.png');

    const restored = store.reinsert(record, 0);
    expect(restored.filename).toBe('shot.png');
  });

  it('names the winner of a rename race without duplicating either take', () => {
    // add() dedupes two same-second captures; a rename racing a capture must
    // land the same way - whichever claims the name first keeps it.
    const store = new TakeStore();
    const added = store.add({ ...take(), filename: 'other.png' });

    expect(store.rename(added.id, '20261120120000.png')).toBe(
      '20261120120000.png'
    );
    const captured = store.add({
      ...take(),
      filename: '20261120120000.png',
    });

    expect(captured.filename).toBe('20261120120000-2.png');
    expect(new Set(store.list().map((t) => t.filename)).size).toBe(2);
  });

  it('notifies listeners so the views re-render', () => {
    const store = new TakeStore();
    const added = store.add(take());
    const listener = vi.fn();
    store.onChange(listener);

    store.rename(added.id, 'demo.webm');

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('writes the new name through to the cache so it survives a refresh', async () => {
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    const added = store.add(take());

    store.rename(added.id, 'demo.webm');
    await vi.waitFor(() => expect(cache.put).toHaveBeenCalledTimes(2));
    expect(cache.records.get(added.id)?.filename).toBe('demo.webm');
  });

  it('writes the applied name through when the typed one had to be suffixed', async () => {
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    store.add({ ...take(), filename: 'shot.png' });
    const other = store.add({ ...take(), filename: 'other.png' });

    store.rename(other.id, 'shot.png');
    await vi.waitFor(() =>
      expect(cache.records.get(other.id)?.filename).toBe('shot-2.png')
    );
  });

  it('keeps the name when the cache refuses the write', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = new FakeCache();
    cache.put.mockRejectedValue(new Error('quota'));
    const store = new TakeStore(cache);
    const added = store.add(take());

    store.rename(added.id, 'demo.webm');

    expect(store.list()[0].filename).toBe('demo.webm');
    warn.mockRestore();
  });
});

describe('TakeStore.setPinned', () => {
  it('writes the keep through to the cache with the take', () => {
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    const added = store.add(take());

    expect(store.setPinned(added.id, true)).toBe(true);

    expect(store.list()[0].pinned).toBe(true);
    expect(cache.records.get(added.id)?.pinned).toBe(true);
  });

  it('takes the keep back and writes that through too', () => {
    const cache = new FakeCache();
    const store = new TakeStore(cache);
    const added = store.add(take());
    store.setPinned(added.id, true);

    expect(store.setPinned(added.id, false)).toBe(true);

    // A stale `pinned` in the cached row would resurrect a take the user
    // already let go of, so the un-keep must land in storage as well.
    expect(store.list()[0].pinned).toBe(false);
    expect(cache.records.get(added.id)?.pinned).toBe(false);
  });

  it('tells listeners, so the row can flip its label', () => {
    const store = new TakeStore();
    const added = store.add(take());
    const seen = vi.fn();
    store.onChange(seen);

    store.setPinned(added.id, true);

    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('reports nothing to do when the take is gone', () => {
    const store = new TakeStore();

    expect(store.setPinned('nope', true)).toBe(false);
  });

  it('keeps the take listed when the cache refuses the write', async () => {
    // The pin is a stale-update write (see writeThrough): its failure leaves
    // the cached row wearing the old pin state, not the take lost - so the
    // "won't survive a reload" mark, which is for failures that can lose a
    // take outright, must not be spent on it.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = new FakeCache();
    cache.put.mockImplementation(async (record: TakeRecord) => {
      if (record.pinned) throw new Error('quota');
      cache.records.set(record.id, record);
    });
    const store = new TakeStore(cache);
    const added = store.add(take());

    store.setPinned(added.id, true);

    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(store.list()[0].pinned).toBe(true);
    expect(store.list()[0].cacheFailed).toBeFalsy();
    warn.mockRestore();
  });
});

describe('TakeStore remove/clear/reinsert (undo)', () => {
  it('remove hands back the removed record so it can be undone', () => {
    const store = new TakeStore();
    const added = store.add(take());

    const record = store.remove(added.id) as TakeRecord;

    expect(record.id).toBe(added.id);
    expect(record.blob).toBe(added.blob);
    expect(record.filename).toBe(added.filename);
    expect(store.count()).toBe(0);
  });

  it('clear hands back every removed record in list order', () => {
    const store = new TakeStore();
    store.add({ ...take(), filename: 'a.webm' });
    store.add({ ...take(), filename: 'b.webm' });

    const removed = store.clear();

    expect(removed.map((r) => r.filename)).toEqual(['b.webm', 'a.webm']);
    expect(store.count()).toBe(0);
  });

  it('reinsert restores the same id, timestamp and thumbnail', () => {
    const store = new TakeStore();
    const added = store.add(take());
    store.setThumbnail(added.id, new Blob(['thumb']));
    const record = store.remove(added.id) as TakeRecord;

    const restored = store.reinsert(record, 0);

    expect(restored.id).toBe(added.id);
    expect(restored.createdAt).toBe(added.createdAt);
    expect(restored.thumbnail).toBeDefined();
    // A fresh blob URL is minted: the old one was revoked by remove().
    expect(restored.url).toBeTruthy();
    expect(restored.thumbnailUrl).toBeTruthy();
    expect(store.list()[0].id).toBe(added.id);
  });

  it('reinsert puts a take back at its original position', () => {
    const store = new TakeStore();
    store.add({ ...take(), filename: 'a.webm' });
    const middle = store.add({ ...take(), filename: 'b.webm' });
    store.add({ ...take(), filename: 'c.webm' });
    // list is [c, b, a]; remove the middle one.
    const record = store.remove(middle.id) as TakeRecord;
    expect(store.list().map((t) => t.filename)).toEqual(['c.webm', 'a.webm']);

    store.reinsert(record, 1);
    expect(store.list().map((t) => t.filename)).toEqual([
      'c.webm',
      'b.webm',
      'a.webm',
    ]);
  });

  it('undo keeps the exact name even when a newcomer raced for it', () => {
    // remove -> capture in the same second -> undo: the newcomer already had
    // to take a suffixed name, so the restored take finds its own name free
    // and no two rows end up alike.
    const store = new TakeStore();
    const added = store.add({ ...take(), filename: 'shot.png' });
    const record = store.remove(added.id) as TakeRecord;
    const newcomer = store.add({ ...take(), filename: 'shot.png' });

    const restored = store.reinsert(record, 0);

    expect(newcomer.filename).toBe('shot-2.png');
    expect(restored.filename).toBe('shot.png');
    expect(store.list().map((t) => t.filename)).toEqual([
      'shot.png',
      'shot-2.png',
    ]);
  });
});
