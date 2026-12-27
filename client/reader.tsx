import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { readPage, savePreferences, type Book, type Position, type Preferences } from "../shared/library";
import { cachedPage } from "./cache";
import { rememberPreferences, type ProgressQueue } from "./progress";
import { Button, ErrorMessage, percent, type Colors } from "./ui";
import { ChapterDirectory } from "./directory";
import { bindPageTurns } from "./web";
import { atCharacter, lineAt, MeasuredText, type Lines } from "./lines";

const themes = {
  light: { surface0: "#fffefa", surface1: "#f6f4ed", surface2: "#e7edf5", border: "#dad9d2",
    foreground: "#242526", foregroundMuted: "#5f6367", accent: "#235a95", accentForeground: "#fff", statusDanger: "#ac2830" },
  dark: { surface0: "#17191e", surface1: "#22252c", surface2: "#313641", border: "#393f4a",
    foreground: "#dedfe2", foregroundMuted: "#abb3c1", accent: "#a5c8ff", accentForeground: "#122344", statusDanger: "#ff9b99" },
  eye: { surface0: "#dcebd7", surface1: "#d1e4cc", surface2: "#bcd8b7", border: "#adc6a6",
    foreground: "#263b2d", foregroundMuted: "#46604b", accent: "#285e40", accentForeground: "#f2f9f1", statusDanger: "#972527" },
};

type Target = Position & { save?: boolean };

// Brief network activity shouldn't change the header on every tap.
function useDelayedFlag(active: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!active) { setVisible(false); return; }
    const timer = setTimeout(() => setVisible(true), 500);
    return () => clearTimeout(timer);
  }, [active]);
  return active && visible;
}

type ReaderProps = {
  book: Book; host: string; queue: ProgressQueue; cached: boolean;
  initialPreferences: Preferences; colors: Colors; onExit: () => void;
};

export function Reader({ book, host, queue, cached, initialPreferences, colors, onExit }: ReaderProps) {
  const getPage = useRpc(readPage);
  const savePrefs = useRpc(savePreferences);
  const client = useQueryClient();
  const [target, setTarget] = useState<Target>(book.position);
  const [prefs, setPrefs] = useState(initialPreferences);
  const [panel, setPanel] = useState<"toc" | "settings" | null>(null);
  const [prefsError, setPrefsError] = useState<unknown>();
  const prefWrites = useRef(Promise.resolve());
  const c = prefs.theme === "system" ? colors : { ...colors, ...themes[prefs.theme] };
  const entry = queue.entry(book.id);
  const page = target.page;
  const pageQuery = useCallback((number: number) => ({
    queryKey: ["novel-page", host, book.id, number, cached],
    queryFn: () => cached ? cachedPage(host, book.id, number) : getPage({ id: book.id, page: number }),
    networkMode: "always" as const, staleTime: Infinity, gcTime: 60_000, retry: false,
  }), [host, book.id, cached, getPage]);
  const data = useQuery({
    ...pageQuery(page),
    placeholderData: previous => previous,
  });
  const waiting = data.isPlaceholderData;
  const pendingStatus = useDelayedFlag(!!entry?.pending);
  const loadingStatus = useDelayedFlag(waiting);
  useEffect(() => {
    if (data.data?.page !== page || waiting) return;
    // Only warm immediate neighbours. Speculative reads never change position.
    for (const adjacent of [page + 1, page - 1]) {
      if (adjacent >= 0 && adjacent < book.pageCount) void client.prefetchQuery(pageQuery(adjacent));
    }
  }, [client, pageQuery, page, data.data?.page, waiting, book.pageCount]);
  const updatePrefs = (next: Preferences) => {
    setPrefs(next);
    setPrefsError(undefined);
    rememberPreferences(host, next);
    client.setQueryData(["novels", host], (old: { books: Book[]; preferences: Preferences } | undefined) =>
      old && { ...old, preferences: next });
    prefWrites.current = prefWrites.current.then(async () => {
      try { await savePrefs(next); setPrefsError(undefined); }
      catch { setPrefsError(new Error("排版仅在本机生效，未能保存到主机。")); }
    });
  };
  const go = (position: Position) => {
    if (waiting) return;
    setPanel(null);
    setTarget({ ...position, save: true });
  };
  const lastShown = useRef(book.position);
  const displayed = useRef<Position>(book.position);
  const toggle = (name: "toc" | "settings") => {
    // Opening a panel cancels a still-pending turn. A late response may warm
    // the cache but must not move the reader or save a different chapter.
    if (waiting || !target.save) setTarget(lastShown.current);
    setPanel(panel === name ? null : name);
  };
  // A backwards turn to an unseen block needs its last screen measured first.
  // Never persist the temporary end-of-block marker as a reading position.
  useLayoutEffect(() => {
    if (waiting || data.data?.page !== target.page) return;
    displayed.current = target;
    if (!target.save || target.offset === 1) return;
    const { save, ...position } = target;
    lastShown.current = position;
    queue.turn(book, position);
    setTarget(position);
  }, [data.data, waiting, target, book, queue]);
  const status = entry?.conflict ? "选择进度" : loadingStatus ? "正在加载…" : pendingStatus
    ? queue.volatile ? "待同步 · 仅本次会话" : "进度待同步"
    : cached ? "已缓存" : "在线阅读";
  return <View style={{ flex: 1, minHeight: 0, backgroundColor: c.surface0 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, padding: 8, borderBottomWidth: 1, borderColor: c.border }}>
      <Button colors={c} onPress={onExit}>书架</Button>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>{book.title}</Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11 }}>{status}</Text>
      </View>
      <Button colors={c} primary={panel === "toc"} disabled={!data.data}
        onPress={() => toggle("toc")}>目录</Button>
      <Button colors={c} primary={panel === "settings"}
        onPress={() => toggle("settings")}>排版</Button>
    </View>
    {entry?.conflict ? <View style={{ padding: 16, gap: 12 }}>
      <Text style={{ color: c.foreground }}>另一台设备也更新了进度，请选择继续阅读的位置。</Text>
      <Button colors={c} onPress={() => queue.resolve(book.id, true)}>保留本机 {percent(entry.book, 2)}%</Button>
      <Button colors={c} onPress={() => {
        lastShown.current = entry.conflict!.position;
        setTarget(lastShown.current);
        queue.resolve(book.id, false);
      }}>使用主机 {percent(entry.conflict, 2)}%</Button>
    </View> : panel === "settings" ? <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16 }}>
      <Text style={{ color: c.foreground, fontWeight: "600" }}>阅读方式</Text>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button colors={c} primary={prefs.mode === "scroll"} onPress={() => updatePrefs({ ...prefs, mode: "scroll" })}>滚动</Button>
        <Button colors={c} primary={prefs.mode === "page"} onPress={() => updatePrefs({ ...prefs, mode: "page" })}>翻页</Button>
      </View>
      <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{prefs.mode === "page"
        ? Platform.OS === "web"
          ? "点击正文翻到下一页。阅读区内按 ← 或 ↑、滚轮向上翻上一页，按 → 或 ↓、滚轮向下翻下一页。翻页时保存进度。"
          : "点击正文任意位置翻到下一页，点「上一页」返回。翻页时保存进度。"
        : "上下滚动阅读，停止滚动后自动保存进度。"}</Text>
      <Text style={{ color: c.foreground, fontWeight: "600" }}>阅读主题</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {([["system","跟随系统"],["light","亮色"],["dark","暗色"],["eye","护眼"]] as const).map(([theme, label]) =>
          <Button key={theme} colors={c} primary={prefs.theme === theme} onPress={() => updatePrefs({ ...prefs, theme })}>{label}</Button>)}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <Text style={{ color: c.foreground }}>字号 {prefs.fontSize}</Text>
        <Button colors={c} label="缩小字号" disabled={prefs.fontSize <= 16} onPress={() => updatePrefs({ ...prefs, fontSize: prefs.fontSize - 2 })}>A−</Button>
        <Button colors={c} label="放大字号" disabled={prefs.fontSize >= 32} onPress={() => updatePrefs({ ...prefs, fontSize: prefs.fontSize + 2 })}>A＋</Button>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button colors={c} primary={prefs.serif} onPress={() => updatePrefs({ ...prefs, serif: !prefs.serif })}>{prefs.serif ? "宋体" : "系统字体"}</Button>
        <Button colors={c} onPress={() => updatePrefs({ ...prefs, lineHeight: prefs.lineHeight === 1.9 ? 2.2 : prefs.lineHeight === 2.2 ? 1.6 : 1.9 })}>行距 {prefs.lineHeight}</Button>
      </View>
      <ErrorMessage error={prefsError} colors={c} />
      <Button colors={c} onPress={() => setPanel(null)}>返回阅读</Button>
    </ScrollView> : data.data ? panel === "toc"
      ? <ChapterDirectory chapters={data.data.chapters} page={page} colors={c}
        onSelect={next => { if (next === page && lastShown.current.offset === 0) setPanel(null); else go({ page: next, offset: 0 }); }} />
      : <Page book={book} colors={c} prefs={prefs} target={waiting ? displayed.current : target} title={data.data.title}
          onScroll={position => { lastShown.current = position; }}
          saveScroll={position => queue.turn(book, position)}
          text={book.format === "EPUB" && data.data.text.startsWith(data.data.title + "\n")
            ? data.data.text.slice(data.data.title.length).trimStart() || data.data.text : data.data.text}
          go={go} />
      : data.error ? <View style={{ padding: 16, gap: 12 }}>
        <ErrorMessage error={data.error} colors={c} />
        <Button colors={c} onPress={() => void data.refetch()}>重新加载正文</Button>
        {target.save && <Button colors={c} onPress={() => setTarget(lastShown.current)}>返回原页</Button>}
      </View> : <Text style={{ color: c.foregroundMuted, padding: 24 }}>正在打开正文…</Text>}
  </View>;
}

// Server pages are immutable text blocks. Render the entire block at its true
// width so line wrapping is identical on both sides of every screen boundary.
// A non-scrollable window exposes an integral number of lines at a time.
function Page({ book, colors: c, prefs, target: requested, title: heading, text: body, go, onScroll, saveScroll }: {
  book: Book; colors: Colors; prefs: Preferences; target: Target; title: string; text: string;
  go: (position: Position) => void;
  onScroll: (position: Position) => void; saveScroll: (position: Position) => void;
}) {
  const lineHeight = Math.round(prefs.lineHeight * prefs.fontSize);
  const fontFamily = prefs.serif ? Platform.OS === "android" ? "serif" : Platform.OS === "ios" ? "Songti SC" : "Songti SC, SimSun, serif" : undefined;
  const bodyStyle = { fontSize: prefs.fontSize, lineHeight, fontFamily, includeFontPadding: false, color: c.foreground };
  const scrolling = prefs.mode === "scroll";
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const { width, height } = viewport;
  // Keep the old text in place while the new block wraps at the actual
  // viewport width. The measured node becomes the visible node in one commit,
  // including when turning backwards to the last screen of a long chapter.
  const incoming = { target: requested, title: heading, text: body };
  const visible = useRef(incoming);
  const [layout, setLayout] = useState<Lines & { page: number }>({ page: requested.page, starts: [], origin: 0 });
  const switching = !scrolling && layout.page !== requested.page;
  const shown = switching ? visible.current : incoming;
  const { target, title, text } = shown;
  useLayoutEffect(() => {
    if (!switching) visible.current = incoming;
  });
  const lines = layout.starts.length;
  const capacity = Math.max(1, Math.floor(height / lineHeight));
  const legacyLine = Math.max(0, Math.min(lines - 1, Math.round(target.offset * lines)));
  const start = target.charOffset !== undefined
    ? lineAt(layout.starts, target.charOffset)
    : Math.floor(legacyLine / capacity) * capacity;
  // When the restored line isn't on this device's old screen boundary,
  // the first screen can be shorter. Back then forward must be reversible.
  const rows = start === 0 ? layout.origin % capacity || capacity : capacity;
  const end = Math.min(lines, start + rows);
  const ready = scrolling || lines > 0 && height >= lineHeight;
  const { page } = target;
  const first = page === 0 && (scrolling || start === 0);
  const last = page === book.pageCount - 1 && (scrolling || end === lines);
  const previousEnd = useRef<Position | undefined>(undefined);
  useLayoutEffect(() => {
    if (!scrolling && ready && !switching && target.save && target.offset === 1) {
      go(atCharacter(page, text, layout.starts[start]));
    }
  }, [scrolling, ready, switching, target, page, text, layout, start, go]);
  const next = () => {
    if (!ready || last || switching) return;
    if (!scrolling && end < lines) go(atCharacter(page, text, layout.starts[end]));
    else {
      if (!scrolling) previousEnd.current = atCharacter(page, text, layout.starts[start]);
      go({ page: page + 1, offset: 0 });
    }
  };
  const previous = () => {
    if (!ready || first || switching) return;
    if (!scrolling && start > 0) go(atCharacter(page, text, layout.starts[Math.max(0, start - capacity)]));
    else if (!scrolling && previousEnd.current?.page === page - 1) go(previousEnd.current);
    else go({ page: page - 1, offset: scrolling ? 0 : 1 });
  };
  const pane = useRef<View>(null);
  const turns = useRef({ previous, next });
  useLayoutEffect(() => { turns.current = { previous, next }; });
  // Keep the same wheel gesture across re-renders, including sync updates
  // and chapter boundaries, while always using the latest navigation limits.
  useLayoutEffect(() => {
    if (scrolling) return;
    return bindPageTurns(pane.current, direction => {
      if (direction === 1) turns.current.next();
      else turns.current.previous();
    });
  }, [scrolling]);
  const progress = last ? 100 : Math.floor(100 * (page + (layout.starts[start] ?? 0) / Math.max(1, text.length)) / book.pageCount);
  return <View ref={pane} tabIndex={!scrolling && Platform.OS === "web" ? -1 : undefined} style={{ flex: 1, minHeight: 0 }}>
    {scrolling ? <ScrollBody key={`${page}:${target.offset}:${target.charOffset}`} target={target} onMove={onScroll} save={saveScroll}
      title={title} text={text} colors={c} bodyStyle={bodyStyle} last={last} next={next} />
    : <Pressable accessibilityRole="button" accessibilityLabel={last ? "全书完" : "点击正文下一页"} onPress={next}
      style={{ flex: 1, minHeight: 0, paddingHorizontal: 16, paddingVertical: 10 }}>
      <View style={{ flex: 1, width: "100%", maxWidth: 820, alignSelf: "center", gap: 8 }} pointerEvents="none">
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{title}</Text>
        <View onLayout={event => {
          const size = event.nativeEvent.layout;
          setViewport({ width: size.width, height: size.height });
        }} style={{ flex: 1, minHeight: 0 }}>
          <View style={{ height: rows * lineHeight, overflow: "hidden", opacity: ready ? 1 : 0 }}>
            {(switching ? [shown, incoming] : [shown]).map(block => {
              const number = block.target.page;
              const hidden = number !== page;
              return <MeasuredText key={`${number}:${width}:${height}`} suppressHighlighting allowFontScaling={false}
                text={block.text} anchor={block.target.charOffset} lineHeight={lineHeight}
                accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
                aria-hidden={hidden}
                onLines={number === requested.page ? measured => setLayout({ page: number, ...measured }) : undefined}
                style={{ ...bodyStyle, position: "absolute", left: 0, right: 0, top: 0,
                  opacity: hidden ? 0 : 1, transform: [{ translateY: hidden ? 0 : -start * lineHeight }] }} />;
            })}
          </View>
          {height > 0 && !ready && lines > 0 && <Text style={{ color: c.foregroundMuted }}>请增大窗口高度或缩小字号。</Text>}
        </View>
      </View>
    </Pressable>}
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, padding: 8, borderTopWidth: 1, borderColor: c.border }}>
      <Button colors={c} disabled={!ready || first} onPress={previous}>上一页</Button>
      <View style={{ flex: 1, alignItems: "center" }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{scrolling ? `${page + 1} / ${book.pageCount}` : ready ? last ? "全书完" : `${progress}%` : "…"}</Text>
      </View>
      <Button colors={c} disabled={!ready || last} onPress={next}>下一页</Button>
    </View>
  </View>;
}

function ScrollBody({ target, onMove, save, text, title, bodyStyle, colors: c, last, next }: {
  target: Position; onMove: (p: Position) => void; save: (p: Position) => void;
  text: string; title: string; colors: Colors; last: boolean; next: () => void;
  bodyStyle: { fontFamily?: string; lineHeight: number; fontSize: number; color: string };
}) {
  const ref = useRef<ScrollView>(null);
  const layout = useRef({
    viewport: 0, content: 0, y: 0, offset: target.offset, charOffset: target.charOffset,
    textY: -1, textHeight: 0, starts: [] as number[],
  });
  const dirty = useRef<Position | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = () => {
    clearTimeout(timer.current);
    if (dirty.current) save(dirty.current);
    dirty.current = null;
  };
  useLayoutEffect(() => flush, []);
  // Scrolling text honours the device's accessibility font scale.
  const rowHeight = () => {
    const { textHeight, starts } = layout.current;
    return textHeight && starts.length ? textHeight / starts.length : bodyStyle.lineHeight;
  };
  const restore = () => {
    const size = layout.current;
    if (!size.viewport || !size.content) return;
    const limit = Math.max(0, size.content - size.viewport);
    if (size.charOffset !== undefined) {
      if (size.textY < 0 || !size.starts.length) return;
      const line = lineAt(size.starts, size.charOffset);
      size.y = Math.min(limit, size.textY + line * rowHeight());
    } else size.y = limit * size.offset;
    ref.current?.scrollTo({ y: size.y, animated: false });
  };
  return <ScrollView ref={ref} style={{ flex: 1 }} scrollEventThrottle={80}
    onLayout={e => { layout.current.viewport = e.nativeEvent.layout.height; restore(); }}
    onContentSizeChange={(_, height) => { layout.current.content = height; restore(); }}
    onScroll={event => {
      const size = layout.current;
      const range = size.content - size.viewport;
      if (!size.viewport || range <= 0) return;
      const y = Math.min(range, Math.max(0, event.nativeEvent.contentOffset.y));
      if (Math.abs(y - size.y) < 1) return;
      size.y = y;
      size.offset = y / range;
      const line = Math.floor((y - size.textY) / rowHeight());
      size.charOffset = size.textY >= 0 ? size.starts[line] : undefined;
      dirty.current = { page: target.page, offset: size.offset, charOffset: size.charOffset };
      onMove(dirty.current);
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 650);
    }}>
    <View style={{ paddingHorizontal: 16, paddingVertical: 12, maxWidth: 852, width: "100%", alignSelf: "center", gap: 12 }}>
      <Text style={{ color: c.foreground, fontSize: bodyStyle.fontSize + 3, fontWeight: "600", fontFamily: bodyStyle.fontFamily }}>{title}</Text>
      <MeasuredText selectable style={bodyStyle} text={text} anchor={target.charOffset} lineHeight={bodyStyle.lineHeight}
        onLayout={e => {
          layout.current.textY = e.nativeEvent.layout.y;
          layout.current.textHeight = e.nativeEvent.layout.height;
          restore();
        }}
        onLines={lines => { layout.current.starts = lines.starts; restore(); }} />
      <Button colors={c} disabled={last} onPress={next}>{last ? "全书完" : "继续下一页 →"}</Button>
    </View>
  </ScrollView>;
}
