"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * A string kept in localStorage, read as an external store: the server and the first client
 * render both see `null`, then React swaps in what the browser holds, so there is no hydration
 * mismatch and no effect that copies storage into state.
 *
 * Storage can be unavailable (private mode, blocked site data), so reads and writes are
 * guarded: the value just doesn't persist. The `storage` event carries changes from other
 * tabs; `listeners` carries this tab's own writes, which the event doesn't.
 */
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  // A write from another tab is newer than anything this tab kept in memory after storage
  // refused a write, and it shows storage works again: stop letting the old copy win.
  const onStorage = (e: StorageEvent) => {
    let area: Area = "local";
    try {
      if (e.storageArea === window.sessionStorage) area = "session";
    } catch {
      // Blocked site data: reading the property throws; treat it as localStorage's event.
    }
    if (e.key === null) unpersisted.clear();
    else unpersisted.delete(`${area}:${e.key}`);
    onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

type Area = "local" | "session";

// Accessing the property itself can throw (blocked site data), so it is read inside the guards.
function storageOf(area: Area): Storage {
  return area === "local" ? localStorage : sessionStorage;
}

function read(area: Area, key: string): string | null {
  try {
    return storageOf(area).getItem(key);
  } catch {
    return null;
  }
}

/**
 * Remembered for the page's life even when storage refuses the write, so a toggle still works
 * (it just doesn't survive a reload).
 */
const unpersisted = new Map<string, string>();

function readWithFallback(area: Area, key: string): string | null {
  return unpersisted.get(`${area}:${key}`) ?? read(area, key);
}

function usePref(area: Area, key: string): [string | null, (value: string) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => readWithFallback(area, key),
    () => null,
  );
  const set = useCallback(
    (next: string) => {
      try {
        storageOf(area).setItem(key, next);
        unpersisted.delete(`${area}:${key}`);
      } catch {
        unpersisted.set(`${area}:${key}`, next);
      }
      listeners.forEach((l) => l());
    },
    [area, key],
  );
  return [value, set];
}

/** A preference kept on this device for good (localStorage). */
export function useLocalPref(key: string): [string | null, (value: string) => void] {
  return usePref("local", key);
}

/**
 * Kept only while this tab (or the Mini App's webview) stays open (sessionStorage): for
 * something picked for the task at hand, such as the record list's filter, which should not
 * still be on when the group is opened again another day.
 */
export function useSessionPref(key: string): [string | null, (value: string) => void] {
  return usePref("session", key);
}
