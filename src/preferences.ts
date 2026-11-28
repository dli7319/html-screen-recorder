/**
 * On-device UI preferences that outlive a reload.
 *
 * Only workflow preferences are persisted: things the user sets once and
 * expects to keep - the "record on share" behaviour, and which slice of the
 * gallery they were looking at - unlike the capture settings which are
 * re-choosable each session. localStorage is the right home for small durable
 * flags - the takes themselves use IndexedDB because they hold large blobs.
 */

const RECORD_ON_SHARE_KEY = 'html-screen-recorder:recordOnShare';
const GALLERY_FILTER_KEY = 'html-screen-recorder:galleryFilter';
const GALLERY_SORT_KEY = 'html-screen-recorder:gallerySort';

/**
 * Whether a share should start recording on its own.
 *
 * Defaults to ON: the whole point of sharing is to capture, so the second
 * "Record" click is friction most people do not want. A null entry (never set)
 * therefore reads true; only an explicit stored "false" turns it off.
 */
export function getRecordOnShare(): boolean {
  const raw = localStorage.getItem(RECORD_ON_SHARE_KEY);
  return raw === null ? true : raw === 'true';
}

export function setRecordOnShare(on: boolean): void {
  localStorage.setItem(RECORD_ON_SHARE_KEY, String(on));
}

/**
 * Which kind of take the gallery shows: the active filter chip.
 *
 * This is pure view state - it never touches the takes themselves - but it is
 * exactly the kind of thing people set to taste ("I live in the screenshots
 * view") and hate re-picking on every visit. Only an explicit user choice is
 * stored: the courtesy widening `reveal()` does to show a hidden row must not
 * overwrite the filter the user actually picked.
 */
export type GalleryFilter = 'all' | 'recording' | 'screenshot';

/** Which end of the timeline the gallery lists first. */
export type GallerySort = 'newest' | 'oldest';

const GALLERY_FILTERS: readonly GalleryFilter[] = [
  'all',
  'recording',
  'screenshot',
];
const GALLERY_SORTS: readonly GallerySort[] = ['newest', 'oldest'];

/**
 * Read a stored preference against its whitelist.
 *
 * localStorage is shared with anything else on the origin and can hold
 * anything at all - a stale value from an older build, a typo, another app's
 * write - so an unknown entry falls back to the default rather than leaking
 * into the view.
 */
function readEnum<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T
): T {
  const raw = localStorage.getItem(key);
  return allowed.includes(raw as T) ? (raw as T) : fallback;
}

/** The gallery filter to open on; defaults to the whole gallery. */
export function getGalleryFilter(): GalleryFilter {
  return readEnum(GALLERY_FILTER_KEY, GALLERY_FILTERS, 'all');
}

export function setGalleryFilter(filter: GalleryFilter): void {
  localStorage.setItem(GALLERY_FILTER_KEY, filter);
}

/** The gallery order to open on; defaults to newest first. */
export function getGallerySort(): GallerySort {
  return readEnum(GALLERY_SORT_KEY, GALLERY_SORTS, 'newest');
}

export function setGallerySort(sort: GallerySort): void {
  localStorage.setItem(GALLERY_SORT_KEY, sort);
}
