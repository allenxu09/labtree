import { useSyncExternalStore } from 'react';
import type { HoverReadout } from '../types';

type Listener = () => void;

let currentReadout: HoverReadout | null = null;
const listeners = new Set<Listener>();

function readoutEquals(a: HoverReadout | null, b: HoverReadout | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.step !== b.step || a.metricLabel !== b.metricLabel || a.unit !== b.unit) return false;
  const aKeys = Object.keys(a.values);
  const bKeys = Object.keys(b.values);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (a.values[k] !== b.values[k]) return false;
  }
  return true;
}

export function publishHoverReadout(next: HoverReadout | null): void {
  if (readoutEquals(currentReadout, next)) return;
  currentReadout = next;
  listeners.forEach((fn) => fn());
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): HoverReadout | null {
  return currentReadout;
}

export function useHoverReadout(): HoverReadout | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
