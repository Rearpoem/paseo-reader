import { z } from "zod";
import { browserStorage, watchReconnect } from "./web";
import { bookSchema, preferencesSchema, type Book, type Position, type Preferences, type Progress } from "../shared/library";

const entrySchema = z.object({
  book: bookSchema,
  pending: z.string().optional(),
  conflict: bookSchema.optional(),
  time: z.number(),
});
type Entry = z.infer<typeof entrySchema>;
type Send = (input: Progress) => Promise<{ ok: boolean; book: Book }>;
const storageKey = (host: string) => "novel-reader:v1:" + JSON.stringify(host);

export function localPreferences(host: string) {
  try { return preferencesSchema.parse(JSON.parse(browserStorage()?.getItem(storageKey(host) + ":prefs") ?? "{}")); }
  catch { return preferencesSchema.parse({}); }
}
export function rememberPreferences(host: string, prefs: Preferences) {
  try { browserStorage()?.setItem(storageKey(host) + ":prefs", JSON.stringify(prefs)); } catch { /* Session only. */ }
}

// One sender per book across panels. Keep the newest turn even when an earlier
// request finishes later, and retry independently of the reader's lifetime.
export type ProgressQueue = ReturnType<typeof createProgressQueue>;

// Use a closure because native Paseo loads the bundle without Metro's class transform.
export function createProgressQueue(host: string, send: Send) {
  const entries = new Map<string, Entry>();
  const sending = new Set<string>();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  let unwatch: (() => void) | undefined;
  let revision = 0;
  let volatile = false;
  try {
    const storage = browserStorage();
    volatile = !storage;
    const saved = JSON.parse(storage?.getItem(storageKey(host)) ?? "[]");
    for (const entry of entrySchema.array().parse(saved)) entries.set(entry.book.id, entry);
  } catch { volatile = true; }

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const snapshot = () => revision;

  function current(book: Book): Book {
    const entry = entries.get(book.id);
    if (!entry) return book;
    if (entry.pending) return entry.book;
    return entry.book.lastReadAt > book.lastReadAt ? entry.book : book;
  }

  function readTime(book: Book) {
    const entry = entries.get(book.id);
    return entry?.pending ? entry.time : book.lastReadAt;
  }

  function start() {
    if (stopped) return;
    unwatch ??= watchReconnect(flush);
    flush();
  }
  function stop() {
    stopped = true;
    clearInterval(timer);
    unwatch?.();
    unwatch = undefined;
  }

  function update(entry: Entry) {
    if (stopped) return;
    entries.set(entry.book.id, entry);
    try {
      const storage = browserStorage();
      storage?.setItem(storageKey(host), JSON.stringify([...entries.values()]));
      volatile = !storage;
    } catch { volatile = true; }
    revision++;
    listeners.forEach(listener => listener());
  }

  function turn(book: Book, position: Position) {
    const old = entries.get(book.id);
    // A pending item's display time comes from the device. Only compare
    // timestamps issued by the server, even if the device clock is ahead.
    const base = current(book);
    const time = Date.now();
    update({
      book: { ...base, position }, time, conflict: old?.conflict,
      pending: old?.pending ?? time.toString(36) + "-" + Math.random().toString(36).slice(2),
    });
    flush();
  }

  // Cache an already acknowledged host position without creating a turn.
  function remember(book: Book) {
    const entry = entries.get(book.id);
    if (entry?.pending || (entry && entry.book.lastReadAt >= book.lastReadAt)) return;
    update({ book, time: book.lastReadAt });
  }

  function resolve(id: string, keepLocal: boolean) {
    const entry = entries.get(id);
    if (!entry?.conflict) return;
    const book = entry.conflict;
    update({ book, time: book.lastReadAt });
    if (keepLocal) turn(book, entry.book.position);
  }

  const flush = () => {
    if (stopped) return;
    let pending = false;
    for (const [id, entry] of entries) {
      if (!entry.pending || entry.conflict) continue;
      pending = true;
      if (!sending.has(id)) void sync(id, entry);
    }
    if (pending && !timer) timer = setInterval(flush, 10000);
    if (!pending) { clearInterval(timer); timer = undefined; }
  };

  async function sync(id: string, entry: Entry) {
    sending.add(id);
    try {
      const { ok, book } = await send({
        id, position: entry.book.position, base: entry.book.lastReadAt, syncId: entry.pending,
      });
      const latest = entries.get(id)!;
      if (!ok) update({ ...latest, conflict: book });
      else if (latest === entry) update({ book, time: book.lastReadAt });
      else update({ ...latest, book: { ...book, position: latest.book.position } });
    } catch {
      // Leave the durable entry queued even if the transport is still down.
      return;
    } finally { sending.delete(id); }
    flush();
  }

  return {
    subscribe, snapshot, current, readTime, start, stop, turn, remember, resolve,
    entry: (id: string) => entries.get(id),
    get volatile() { return volatile; },
  };
}
