// Run-scoped memoization. Backed by the active BuildContext's Map so
// concurrent builds, tests, and dev-server reloads never leak cached values
// across runs. Failures are remembered too; a build that hit one fails anyway.

import { getBuildContext } from "./context";

export function memo<T>(key: string, load: () => Promise<T>): Promise<T> {
  const store = getBuildContext().memo;
  let hit = store.get(key) as Promise<T> | undefined;
  if (!hit) {
    hit = load();
    store.set(key, hit);
  }
  return hit;
}

// Drops cached entries whose key starts with `prefix`, or clears the active
// context's entire memo store when omitted.
export function invalidateMemo(prefix?: string): void {
  const store = getBuildContext().memo;
  if (!prefix) {
    store.clear();
    return;
  }
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}
