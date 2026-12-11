import { useEffect, useState } from 'react';
import { sdApi } from './api';

// Thumbnails are read from the card a few at a time. The last requested comes first,
// so after a scroll the tiles now on screen load before the ones scrolled past.
const MAX_PARALLEL = 3;

type Entry = { url?: string; failed?: boolean; listeners: Set<() => void> };

const cache = new Map<string, Entry>();
const queue: string[] = [];
let running = 0;

const entry = (path: string) => {
  let e = cache.get(path);
  if (!e) {
    e = { listeners: new Set() };
    cache.set(path, e);
  }
  return e;
};

function pump() {
  while (running < MAX_PARALLEL && queue.length > 0) {
    const path = queue.pop()!;
    running++;
    sdApi
      .thumbnail(path)
      .then((buffer) => {
        entry(path).url = URL.createObjectURL(new Blob([buffer], { type: 'image/jpeg' }));
      })
      .catch(() => {
        entry(path).failed = true;
      })
      .finally(() => {
        running--;
        entry(path).listeners.forEach((notify) => notify());
        pump();
      });
  }
}

function request(path: string) {
  const e = entry(path);
  if (e.url || e.failed) return;
  const i = queue.indexOf(path);
  if (i !== -1) queue.splice(i, 1);
  queue.push(path);
  pump();
}

function forget(path: string) {
  const i = queue.indexOf(path);
  if (i !== -1) queue.splice(i, 1);
}

/** Frees every thumbnail, e.g. when the import window closes. */
export function clearThumbnails() {
  queue.length = 0;
  cache.forEach((e) => e.url && URL.revokeObjectURL(e.url));
  cache.clear();
}

/** Thumbnail URL for `path`, loaded only while `visible`. */
export function useThumbnail(path: string, visible: boolean) {
  const [, rerender] = useState(0);
  useEffect(() => {
    const e = entry(path);
    const notify = () => rerender((n) => n + 1);
    e.listeners.add(notify);
    if (visible) request(path);
    else forget(path);
    return () => {
      e.listeners.delete(notify);
    };
  }, [path, visible]);
  const e = cache.get(path);
  return { url: e?.url, failed: !!e?.failed };
}
