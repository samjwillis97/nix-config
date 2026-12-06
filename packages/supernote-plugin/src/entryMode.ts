/**
 * Which view the plugin should show. Toolbar and config button events arrive
 * in index.js before the React view is mounted, so the selected mode lives in
 * a tiny module-level store instead of React state.
 */

export type EntryMode = 'reviews' | 'send' | 'config';

type Listener = (mode: EntryMode) => void;

let currentMode: EntryMode = 'reviews';
const listeners = new Set<Listener>();

export function getEntryMode(): EntryMode {
  return currentMode;
}

export function setEntryMode(mode: EntryMode): void {
  currentMode = mode;
  for (const listener of listeners) {
    listener(mode);
  }
}

export function subscribeEntryMode(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
