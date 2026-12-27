import { AppState, Platform } from "react-native";

// React Native aliases window to the JS global. Its presence does not mean
// DOM events, IndexedDB or localStorage are available.
export function watchReconnect(retry: () => void): () => void {
  if (Platform.OS !== "web") {
    const subscription = AppState?.addEventListener?.("change", state => {
      if (state === "active") retry();
    });
    return () => subscription?.remove?.();
  }
  if (typeof window === "undefined" || typeof window.addEventListener !== "function"
      || typeof window.removeEventListener !== "function") return () => {};
  window.addEventListener("online", retry);
  window.addEventListener("focus", retry);
  return () => {
    window.removeEventListener("online", retry);
    window.removeEventListener("focus", retry);
  };
}

export function browserStorage() {
  if (Platform.OS !== "web") return undefined;
  try { return globalThis.localStorage; } catch { return undefined; }
}

// Locate actual wraps rather than estimating the number of characters per
// line. The search is done once per block/width, never on each screen turn.
export function browserLineStarts(view: unknown, lineHeight: number, previousSize?: string) {
  if (Platform.OS !== "web") return;
  const element = view as HTMLElement | null;
  const node = element?.firstChild;
  if (!element?.ownerDocument?.createRange || node?.nodeType !== 3 || !node.textContent) return;
  const range = element.ownerDocument.createRange();
  const { top, width, height } = element.getBoundingClientRect();
  const size = `${width}:${height}:${lineHeight}`;
  if (!height || previousSize === size) return;
  const length = node.textContent.length;
  const starts = [0];
  const count = Math.round(height / lineHeight);
  for (let line = 1; line < count; line++) {
    let low = starts[line - 1] + 1;
    let high = length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      range.setStart(node, mid);
      range.setEnd(node, mid + 1);
      const rect = range.getBoundingClientRect();
      if ((rect.top + rect.bottom) / 2 < top + line * lineHeight) low = mid + 1;
      else high = mid;
    }
    if (low >= length) break;
    starts.push(low);
  }
  return { size, starts };
}

// Listen on the reading pane itself. Chat inputs, other panels and the
// directory must keep their own keyboard and wheel behaviour.
export function bindPageTurns(view: unknown, turn: (direction: -1 | 1) => void) {
  if (Platform.OS !== "web") return;
  const pane = view as HTMLElement | null;
  if (!pane?.addEventListener || !pane.ownerDocument) return;
  const doc = pane.ownerDocument;
  const modified = (event: KeyboardEvent | WheelEvent) =>
    event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;

  const keydown = (event: KeyboardEvent) => {
    if (modified(event) || event.isComposing) return;
    const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
    if (!forward && event.key !== "ArrowUp" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) turn(forward ? 1 : -1);
  };

  // At the book boundaries a focused footer button becomes disabled and
  // Chromium drops focus to the document. Keep reverse arrows usable there.
  const focusout = (event: FocusEvent) => {
    if (!event.relatedTarget && (event.target as HTMLElement).matches(":disabled")) {
      pane.focus({ preventScroll: true });
    }
  };

  // One trackpad gesture can emit dozens of wheel events, including a long
  // inertial tail. Accumulate small movements and rearm after a quiet gap.
  let lastTime = -Infinity;
  let distance = 0;
  let turned = false;
  const wheel = (event: WheelEvent) => {
    if (modified(event) || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.timeStamp - lastTime > 160 || distance * event.deltaY < 0) {
      distance = 0;
      turned = false;
    }
    lastTime = event.timeStamp;
    if (turned) return;
    distance += event.deltaY;
    if (event.deltaMode === 0 && Math.abs(distance) < 20) return;
    turned = true;
    turn(distance > 0 ? 1 : -1);
  };
  pane.addEventListener("keydown", keydown);
  pane.addEventListener("focusout", focusout);
  pane.addEventListener("wheel", wheel, { passive: false });
  // The shelf or settings button may just have been unmounted. Do not
  // take focus from a composer the user entered while the book was loading.
  if (doc.activeElement === doc.body || pane.parentElement?.contains(doc.activeElement)) {
    pane.focus({ preventScroll: true });
  }
  return () => {
    pane.removeEventListener("keydown", keydown);
    pane.removeEventListener("focusout", focusout);
    pane.removeEventListener("wheel", wheel);
  };
}

// Browser APIs stay in this adapter; native clients never access the document.
interface BrowserFile {
  name: string;
  size: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}
interface FileInput {
  type: string;
  accept: string;
  multiple: boolean;
  style: { display: string };
  files: ArrayLike<BrowserFile> | null;
  addEventListener(name: string, listener: () => void): void;
  remove(): void;
  click(): void;
}
interface BrowserApi {
  document?: { createElement(tag: "input"): FileInput; body: { appendChild(input: FileInput): void } };
  btoa(value: string): string;
}
const browser = () => globalThis as unknown as BrowserApi;

export interface SelectedBookFile {
  name: string;
  size: number;
  readChunk(offset: number, length: number): Promise<string>;
}
export interface FileSelection {
  result: Promise<SelectedBookFile | null>;
  cancel(): void;
}

export function supportsFileSelection() {
  return Platform.OS === "web" && !!browser().document;
}

export function selectBookFile(): FileSelection {
  const document = Platform.OS === "web" ? browser().document : undefined;
  if (!document) throw new Error("请在 Paseo 桌面端或浏览器中选择文件上传。");
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".txt,.epub,text/plain,application/epub+zip";
  input.multiple = false;
  input.style.display = "none";
  let settle: (value: SelectedBookFile | null) => void;
  const result = new Promise<SelectedBookFile | null>(resolve => { settle = resolve; });
  let completed = false;
  const finish = (file: BrowserFile | null) => {
    if (completed) return;
    completed = true;
    input.remove();
    settle(file ? {
      name: file.name, size: file.size,
      async readChunk(offset, length) {
        const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
        const parts: string[] = [];
        for (let index = 0; index < bytes.length; index += 8192) {
          parts.push(String.fromCharCode(...bytes.subarray(index, index + 8192)));
        }
        return browser().btoa(parts.join(""));
      },
    } : null);
  };
  input.addEventListener("change", () => finish(input.files?.[0] ?? null));
  input.addEventListener("cancel", () => finish(null));
  document.body.appendChild(input);
  try { input.click(); }
  catch (error) { finish(null); throw error; }
  return { result, cancel: () => finish(null) };
}
