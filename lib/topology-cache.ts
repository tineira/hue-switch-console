// The Bridge topology is large (about 32 KB for a home) and every switch check-in needs it, while
// it changes only at a register. A server instance keeps the last ones it read, and the database
// sends one again only when its row changed (getBridge in lib/db.ts). The database decides at every
// read, so nothing here can be out of date, on any instance.

/** Characters of topology an instance keeps, some hundreds of homes; the least recently read go first. */
export const MAX_HELD_CHARS = 8 * 1024 * 1024;

type Entry = { version: string; json: string };

const entries = new Map<string, Entry>();
let chars = 0;

// The account is part of the key: two accounts can have the same Bridge.
function keyOf(userId: string, bridgeid: string) {
  return JSON.stringify([userId, bridgeid]);
}

function drop(key: string) {
  const entry = entries.get(key);
  if (!entry) return;
  chars -= entry.json.length;
  entries.delete(key);
}

/** What this instance holds for an account's Bridge; null when nothing. */
export function heldTopology(userId: string, bridgeid: string): Entry | null {
  const key = keyOf(userId, bridgeid);
  const entry = entries.get(key);
  if (!entry) return null;
  entries.delete(key);
  entries.set(key, entry); // now the most recently read
  return entry;
}

/** Keeps a topology as text, so no caller can change what the next one gets. */
export function holdTopology(userId: string, bridgeid: string, version: string, json: string) {
  const key = keyOf(userId, bridgeid);
  drop(key);
  entries.set(key, { version, json });
  chars += json.length;
  while (chars > MAX_HELD_CHARS) {
    drop(entries.keys().next().value as string);
  }
}

export function dropTopology(userId: string, bridgeid: string) {
  drop(keyOf(userId, bridgeid));
}
