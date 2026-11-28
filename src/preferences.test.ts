import { beforeEach, describe, expect, it } from 'vitest';
import {
  getGalleryFilter,
  getGallerySort,
  getRecordOnShare,
  setGalleryFilter,
  setGallerySort,
  setRecordOnShare,
} from './preferences';

describe('record-on-share preference', () => {
  beforeEach(() => localStorage.clear());

  it('defaults to on when it has never been set', () => {
    expect(getRecordOnShare()).toBe(true);
  });

  it('remembers an opt-out', () => {
    setRecordOnShare(false);
    expect(getRecordOnShare()).toBe(false);
  });

  it('remembers turning it back on', () => {
    setRecordOnShare(false);
    setRecordOnShare(true);
    expect(getRecordOnShare()).toBe(true);
  });

  it('treats only a stored "false" as off', () => {
    localStorage.setItem('html-screen-recorder:recordOnShare', 'false');
    expect(getRecordOnShare()).toBe(false);
    localStorage.setItem('html-screen-recorder:recordOnShare', 'true');
    expect(getRecordOnShare()).toBe(true);
  });
});

describe('gallery view preferences', () => {
  beforeEach(() => localStorage.clear());

  it('opens on the whole gallery, newest first, when nothing is stored', () => {
    expect(getGalleryFilter()).toBe('all');
    expect(getGallerySort()).toBe('newest');
  });

  it('remembers each filter and both sort orders', () => {
    setGalleryFilter('recording');
    expect(getGalleryFilter()).toBe('recording');
    setGalleryFilter('screenshot');
    expect(getGalleryFilter()).toBe('screenshot');
    setGalleryFilter('all');
    expect(getGalleryFilter()).toBe('all');

    setGallerySort('oldest');
    expect(getGallerySort()).toBe('oldest');
    setGallerySort('newest');
    expect(getGallerySort()).toBe('newest');
  });

  it('falls back to the defaults for stored values it does not know', () => {
    // localStorage is shared with anything on the origin: a stale or foreign
    // entry must not leak into the gallery as a filter it cannot honour.
    localStorage.setItem('html-screen-recorder:galleryFilter', 'sideways');
    localStorage.setItem('html-screen-recorder:gallerySort', 'whenever');
    expect(getGalleryFilter()).toBe('all');
    expect(getGallerySort()).toBe('newest');
  });
});
