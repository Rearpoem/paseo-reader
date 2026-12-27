import { useLayoutEffect, useRef, useState } from "react";
import { View, Text, Pressable, ScrollView } from "react-native";
import { Field, type Colors } from "./ui";

type Chapter = { title: string; page: number };
const ROW = 64;

export function ChapterDirectory({ chapters, page, colors: c, onSelect }: {
  chapters: Chapter[]; page: number; colors: Colors; onSelect: (page: number) => void;
}) {
  const [filter, setFilter] = useState("");
  const [height, setHeight] = useState(0);
  const [top, setTop] = useState(0);
  const scroll = useRef<ScrollView>(null);
  // Older Hermes builds don't implement Array.prototype.findLast.
  let current: Chapter | undefined;
  for (let i = chapters.length - 1; i >= 0; i--) {
    if (chapters[i].page <= page) { current = chapters[i]; break; }
  }
  const search = filter.trim().toLowerCase();
  const rows = chapters.filter(chapter => chapter.title.toLowerCase().includes(search));
  const index = current ? rows.indexOf(current) : -1;
  // Do not rely on the active row's onLayout: web can report its coordinates
  // before the viewport exists, or relative to a different ancestor.
  useLayoutEffect(() => {
    if (!height) return;
    const target = Math.max(0, Math.min((index + 0.5) * ROW - height / 2, rows.length * ROW - height));
    setTop(Math.floor(target / ROW));
    scroll.current?.scrollTo({ y: target, animated: false });
  }, [height, index, rows.length, search]);
  // Keep a small buffer around the visible rows for multi-thousand chapter books.
  const first = rows.length <= 100 ? 0 : Math.min(rows.length, Math.max(0, top - 12));
  const end = rows.length <= 100 ? rows.length : Math.min(rows.length, top + Math.ceil(height / ROW) + 13);
  return <View style={{ flex: 1, minHeight: 0, padding: 12, gap: 10 }}>
    <View style={{ flexDirection: "row" }}>
      <Field colors={c} label="搜索章节" placeholder="搜索章节" value={filter} onChangeText={setFilter} />
    </View>
    <ScrollView ref={scroll} style={{ flex: 1 }} onLayout={event => setHeight(event.nativeEvent.layout.height)}
      scrollEventThrottle={16} onScroll={event => setTop(Math.max(0, Math.floor(event.nativeEvent.contentOffset.y / ROW)))}>
      {rows.length === 0 && <Text style={{ color: c.foregroundMuted, padding: 12 }}>没有匹配的章节</Text>}
      <View style={{ height: first * ROW }} />
      {rows.slice(first, end).map(chapter => <Pressable key={chapter.page} accessibilityRole="button"
        accessibilityLabel={`跳转章节 ${chapter.title}`} accessibilityState={{ selected: chapter === current }} aria-selected={chapter === current}
        onPress={() => onSelect(chapter.page)}
        style={({ pressed }) => ({ height: ROW, paddingHorizontal: 12, justifyContent: "center", borderRadius: 6,
          backgroundColor: pressed || chapter === current ? c.surface2 : c.surface0 })}>
        <Text numberOfLines={2} style={{ color: chapter === current ? c.accent : c.foreground,
          fontSize: 15, lineHeight: 22, fontWeight: chapter === current ? "600" : "400" }}>{chapter.title}</Text>
      </Pressable>)}
      <View style={{ height: (rows.length - end) * ROW }} />
    </ScrollView>
  </View>;
}
