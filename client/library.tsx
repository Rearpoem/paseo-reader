import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { View, Text, Pressable, ScrollView, Platform } from "react-native";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRpc, type PluginHostProps, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { listBooks, browseFiles, importBook, startUpload, appendUpload, finishUpload, cancelUpload, MAX_BOOK_BYTES, UPLOAD_CHUNK_BYTES, downloadTxt, type Book, type Encoding } from "../shared/library";
import { Button, ErrorMessage, Field, percent, message, type Colors } from "./ui";
import { cacheTxt, cachedBooks, removeCached, persistent } from "./cache";
import { localPreferences, rememberPreferences, type ProgressQueue } from "./progress";
import { Reader } from "./reader";
import { supportsFileSelection, selectBookFile, type SelectedBookFile, type FileSelection } from "./web";

export function LibraryPanel(props: PluginWorkspacePanelProps & { queue: ProgressQueue }) {
  return <Library key={props.host.id} {...props} layout={{ ...props.layout, compact: true }} />;
}

function Library({ theme, host, layout, queue }: PluginHostProps & { queue: ProgressQueue }) {
  const c = theme.colors;
  const rpc = useRpc(listBooks);
  const queryClient = useQueryClient();
  useSyncExternalStore(queue.subscribe, queue.snapshot);
  const download = useRpc(downloadTxt);
  const offline = useQuery({ queryKey: ["novel-cache", host.id], queryFn: () => cachedBooks(host.id), networkMode: "always", retry: false });
  const library = useQuery({
    queryKey: ["novels", host.id], queryFn: () => rpc({}), retry: false,
    refetchOnWindowFocus: true, refetchInterval: query => query.state.error ? 15000 : false,
  });
  useEffect(() => {
    if (library.data) rememberPreferences(host.id, library.data.preferences);
  }, [host.id, library.data]);
  const [transfer, setTransfer] = useState<{ id: string; label: string }>();
  const [reading, setReading] = useState<Book | null>(null);
  const [opening, setOpening] = useState<Book | null>(null);
  const [importing, setImporting] = useState(false);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const spacing = layout.compact ? 16 : 32;
  const cached = new Map((offline.data ?? []).map(book => [book.id, book]));
  // Another device can turn pages while this shelf stays mounted. Refresh
  // the position before opening, even if the text itself is cached locally.
  const refresh = library.refetch;
  const unavailable = library.isPaused || !!library.error;
  const openingCached = !!opening && cached.has(opening.id);
  useEffect(() => {
    if (!opening) return;
    let finished = false;
    const show = (books?: Book[]) => {
      if (finished) return;
      finished = true;
      const current = queue.current(books?.find(b => b.id === opening.id) ?? opening);
      if (openingCached && current.lastReadAt > 0) queue.remember(current);
      setReading(current);
      setOpening(null);
    };
    if (unavailable || queue.entry(opening.id)?.pending) {
      show();
      return;
    }
    // Bound the wait if the daemon stops responding without disconnecting.
    const timer = setTimeout(show, 800);
    void refresh({ cancelRefetch: false }).then(result => show(result.data?.books), () => show());
    return () => { finished = true; clearTimeout(timer); };
  }, [opening, openingCached, refresh, queue, unavailable]);
  async function toggleCache(book: Book) {
    const id = book.id;
    setNotice("");
    setTransfer({ id, label: "处理中…" });
    try {
      if (cached.has(id)) await removeCached(host.id, id);
      else await cacheTxt(host.id, book, download, n => setTransfer({ id, label: `缓存 ${n}%` }));
      await offline.refetch();
      queryClient.removeQueries({ queryKey: ["novel-page", host.id, id], type: "inactive" });
    } catch (error) { setNotice(`《${book.title}》缓存操作失败：${message(error)}`); }
    finally { setTransfer(undefined); }
  }
  if (reading) return <Reader key={reading.id} book={reading} host={host.id} queue={queue} cached={cached.has(reading.id)}
    initialPreferences={library.data?.preferences ?? localPreferences(host.id)} colors={c}
    onExit={() => { setReading(null); void queryClient.invalidateQueries({ queryKey: ["novels", host.id] }); }} />;
  if (importing) return <Importer colors={c} compact={layout.compact} hostId={host.id} hostLabel={host.label} onClose={() => setImporting(false)} onImported={(book, duplicate) => {
    setImporting(false); setNotice(duplicate ? `《${book.title}》已在书架中，保留了原来的阅读进度。` : `《${book.title}》已加入书架。`); void library.refetch();
  }} />;
  const merged = new Map(cached);
  library.data?.books.forEach(book => merged.set(book.id, book));
  const books = [...merged.values()].map(book => queue.current(book))
    .sort((a, b) => (queue.readTime(b) || b.addedAt) - (queue.readTime(a) || a.addedAt));
  const visible = books.filter(book => `${book.title} ${book.author} ${book.filename}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const latest = books.filter(book => queue.readTime(book) > 0 && (!library.error || cached.has(book.id)))
    .sort((a, b) => queue.readTime(b) - queue.readTime(a))[0];
  return <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} contentContainerStyle={{ padding: spacing, width: "100%", maxWidth: 1000, alignSelf: "center", gap: 22 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
      <View style={{ gap: 6, flex: 1 }}><Text style={{ color: c.foreground, fontSize: 27, fontWeight: "600" }}>书架</Text><Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{books.length} 本小说 · 本地阅读</Text></View>
      <Button colors={c} primary disabled={!!opening} onPress={() => { setNotice(""); setImporting(true); }}>导入小说</Button>
    </View>
    <ErrorMessage error={offline.error} colors={c} />
    {library.error && cached.size > 0
      ? <Text style={{ color: c.foregroundMuted }}>主机暂不可用，可阅读已缓存的 TXT。联网后自动同步进度。</Text>
      : <ErrorMessage error={library.error} colors={c} />}
    {library.error && <Button colors={c} onPress={() => { void library.refetch(); }}>重新加载书架</Button>}
    {!!notice && <Text accessibilityLiveRegion="polite" style={{ color: c.foregroundMuted, fontSize: 14 }}>{notice}</Text>}
    {library.isPending && <Text style={{ color: c.foregroundMuted }}>{library.isPaused ? "离线中，仅显示已缓存的书籍" : "正在连接主机…"}</Text>}
    {latest && !query && <Pressable accessibilityRole="button" accessibilityLabel={`继续阅读 ${latest.title}`} onPress={() => setOpening(latest)}
      style={({ pressed }) => ({ flexDirection: "row", gap: 18, padding: 22, borderRadius: 8, backgroundColor: pressed ? c.surface2 : c.surface1, borderLeftWidth: 4, borderLeftColor: c.accent })}>
      <View style={{ flex: 1, gap: 9 }}><Text style={{ color: c.foregroundMuted, fontSize: 12 }}>接着上次读</Text>
        <Text style={{ color: c.foreground, fontSize: 22, fontFamily: Platform.OS === "android" ? "serif" : "Songti SC" }}>{latest.title}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>读至 {percent(latest)}%</Text></View>
      <Text style={{ color: c.accent, fontSize: 24, alignSelf: "center" }}>→</Text>
    </Pressable>}
    {books.length > 0 && <View style={{ flexDirection: "row" }}><Field value={query} onChangeText={setQuery} placeholder="搜索书名或作者" label="搜索书架" colors={c} /></View>}
    {!library.isPending && !library.error && books.length === 0 && <View style={{ paddingVertical: 60, gap: 16, alignItems: "center" }}>
      <Text style={{ color: c.foreground, fontFamily: Platform.OS === "android" ? "serif" : "Songti SC", fontSize: layout.compact ? 24 : 30, textAlign: "center" }}>留一会儿时间，读几页书。</Text>
      <Text style={{ color: c.foregroundMuted, textAlign: "center", fontSize: 15, lineHeight: 26 }}>导入你的 TXT 或 EPUB 小说。{"\n"}章节与阅读位置会自动保存。</Text>
      <Button colors={c} onPress={() => setImporting(true)}>选择第一本小说</Button>
    </View>}
    {query && visible.length === 0 && <Text style={{ color: c.foregroundMuted }}>没有匹配的小说，试试其他书名或作者。</Text>}
    {visible.map(book => <View key={book.id}><Pressable accessibilityRole="button" accessibilityLabel={`阅读 ${book.title}`} onPress={() => setOpening(book)}
      style={({ pressed }) => ({ flexDirection: "row", gap: 18, paddingVertical: 19, paddingHorizontal: 12, borderBottomWidth: 1, borderColor: c.border, backgroundColor: pressed ? c.surface1 : c.surface0 })}>
      <View style={{ width: 44, minHeight: 62, borderLeftWidth: 3, borderLeftColor: c.accent, backgroundColor: c.surface1, justifyContent: "center", alignItems: "center", borderRadius: 3 }}><Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{book.format}</Text></View>
      <View style={{ flex: 1, gap: 7 }}><Text style={{ color: c.foreground, fontSize: 18, fontWeight: "500" }}>{book.title}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{book.author ? `${book.author} · ` : ""}{book.chapterCount} 章{cached.has(book.id) ? persistent ? " · 已缓存" : " · 本次会话已缓存" : ""}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{queue.readTime(book) ? `读至 ${percent(book)}%` : "未开始"}{book.format === "TXT" ? ` · ${book.encoding}` : ""}</Text></View>
      <Text style={{ color: c.foregroundMuted, fontSize: 20, alignSelf: "center" }}>›</Text>
    </Pressable>
    {book.format === "TXT" && <Button colors={c} disabled={!!transfer} onPress={() => void toggleCache(book)}>
      {transfer?.id === book.id ? transfer.label : cached.has(book.id) ? "移除本机缓存" : persistent ? "离线缓存 TXT" : "缓存 TXT（仅本次会话）"}
    </Button>}
    {queue.entry(book.id)?.pending && <Text style={{ color: c.foregroundMuted, padding: 6 }}>
      {queue.entry(book.id)?.conflict ? "进度冲突，请打开书籍选择位置" : "进度待同步"}
    </Text>}
    </View>)}
    <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 20 }}>书架保存在主机上。缓存后可在本设备离线阅读 TXT，移除缓存不会删除主机上的书。不会上传到第三方。</Text>
  </ScrollView>;
}

function FileUploader({ colors: c, encoding, hostLabel, onBusy, onImported }: { colors: Colors; encoding: Encoding; hostLabel: string; onBusy: (busy: boolean) => void; onImported: (book: Book, duplicate: boolean) => void }) {
  const begin = useRpc(startUpload);
  const append = useRpc(appendUpload);
  const finish = useRpc(finishUpload);
  const cancel = useRpc(cancelUpload);
  const [file, setFile] = useState<SelectedBookFile | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [picking, setPicking] = useState(false);
  const [progress, setProgress] = useState(0);
  const [phase, setPhase] = useState<"idle" | "uploading" | "finishing" | "cancelling">("idle");
  const [notice, setNotice] = useState("");
  const selection = useRef<FileSelection | null>(null);
  const active = useRef<{ cancelled: boolean; finishing?: boolean; id?: string } | null>(null);
  const mounted = useRef(true);
  const cancelRpc = useRef(cancel);
  cancelRpc.current = cancel;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      selection.current?.cancel();
      if (active.current) {
        active.current.cancelled = true;
        if (active.current.id) void cancelRpc.current({ id: active.current.id }).catch(() => {});
      }
    };
  }, []);
  const upload = useMutation({
    mutationFn: async ({ selected, encoding: selectedEncoding }: { selected: SelectedBookFile; encoding: Encoding }) => {
      const run: { cancelled: boolean; finishing?: boolean; id?: string } = { cancelled: false };
      active.current = run;
      setProgress(0); setPhase("uploading"); setError(null); setNotice("");
      try {
        const started = await begin({ filename: selected.name, size: selected.size, encoding: selectedEncoding });
        run.id = started.id;
        for (let offset = 0; offset < selected.size; offset += UPLOAD_CHUNK_BYTES) {
          if (run.cancelled) return null;
          const base64 = await selected.readChunk(offset, UPLOAD_CHUNK_BYTES);
          if (run.cancelled) return null;
          const result = await append({ id: run.id, offset, base64 });
          if (mounted.current) setProgress(Math.round(result.received / selected.size * 100));
        }
        if (run.cancelled) return null;
        run.finishing = true;
        if (mounted.current) setPhase("finishing");
        return await finish({ id: run.id });
      } catch (err) {
        if (run.cancelled) return null;
        throw err;
      } finally {
        if (run.id) void cancelRpc.current({ id: run.id }).catch(() => {});
        if (active.current === run) active.current = null;
      }
    },
    onSuccess: result => { if (mounted.current && result) onImported(result.book, result.duplicate); },
    onError: err => { if (mounted.current) setError(err); },
    onSettled: () => { if (mounted.current) { setPhase("idle"); onBusy(false); } },
  });
  const choose = async () => {
    setError(null); setNotice(""); setPicking(true); onBusy(true);
    try {
      const picker = selectBookFile();
      selection.current = picker;
      const selected = await picker.result;
      if (!mounted.current || !selected) return;
      setFile(null);
      if (!/^[^/\\\x00-\x1f]+\.(txt|epub)$/i.test(selected.name) || selected.name.length > 255) throw new Error("请选择 TXT 或 EPUB 小说文件，文件名需在 255 个字符以内。");
      if (selected.size > MAX_BOOK_BYTES) throw new Error("单本文件上限为 50 MB，请拆分后上传。");
      if (!selected.size) throw new Error("这个文件是空的，请选择有正文的 TXT 或 EPUB。");
      setFile(selected);
    } catch (err) { if (mounted.current) setError(err); }
    finally { selection.current = null; if (mounted.current) { setPicking(false); onBusy(false); } }
  };
  const stop = () => {
    const run = active.current;
    if (!run || run.finishing) return;
    run.cancelled = true;
    setPhase("cancelling"); setNotice("已取消上传，文件未加入书架。");
    if (run.id) void cancel({ id: run.id }).catch(() => {});
  };
  return <View style={{ gap: 12 }}>
    <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 21 }}>从当前设备选择文件，上传到 {hostLabel} 的书架。支持 TXT / EPUB，单本上限 50 MB。</Text>
    <Button colors={c} disabled={upload.isPending || picking} onPress={() => { void choose(); }}>{picking ? "等待选择文件…" : file ? "重新选择文件" : "选择文件"}</Button>
    {picking && <Button colors={c} onPress={() => selection.current?.cancel()}>取消选择</Button>}
    {file && <View style={{ padding: 14, gap: 7, backgroundColor: c.surface1, borderRadius: 7 }}>
      <Text selectable style={{ color: c.foreground, fontSize: 15 }}>{file.name}</Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{file.size >= 1024 * 1024 ? `${(file.size / 1024 / 1024).toFixed(2)} MB` : `${Math.max(1, Math.ceil(file.size / 1024))} KB`}</Text>
    </View>}
    <Button colors={c} primary disabled={!file || picking || upload.isPending} onPress={() => { if (file) { onBusy(true); upload.mutate({ selected: file, encoding }); } }}>
      {phase === "finishing" ? "正在解析并加入书架…" : phase === "cancelling" ? "正在取消…" : upload.isPending ? `正在上传 ${progress}%` : "上传到书架"}
    </Button>
    {upload.isPending && <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: progress }} accessibilityLabel="小说上传进度" style={{ height: 5, backgroundColor: c.surface2, borderRadius: 3, overflow: "hidden" }}>
      <View style={{ height: 5, width: `${progress}%`, backgroundColor: c.accent }} />
    </View>}
    {phase === "uploading" && <Button colors={c} onPress={stop}>取消上传</Button>}
    {!!notice && <Text accessibilityLiveRegion="polite" style={{ color: c.foregroundMuted, fontSize: 13 }}>{notice}</Text>}
    <ErrorMessage error={error} colors={c} />
    {!!error && file && <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 20 }}>未完成的上传不会加入书架。可以重新选择文件，或点击“上传到书架”重试。</Text>}
  </View>;
}

function Importer({ colors: c, compact, hostId, hostLabel, onClose, onImported }: { colors: Colors; compact: boolean; hostId: string; hostLabel: string; onClose: () => void; onImported: (book: Book, duplicate: boolean) => void }) {
  const browse = useRpc(browseFiles);
  const importFile = useRpc(importBook);
  const [folder, setFolder] = useState("~/Downloads");
  const [input, setInput] = useState("");
  const [filter, setFilter] = useState("");
  const canUpload = supportsFileSelection();
  const [mode, setMode] = useState<"upload" | "host">(canUpload ? "upload" : "host");
  const [uploadBusy, setUploadBusy] = useState(false);
  const [encoding, setEncoding] = useState<Encoding>("auto");
  const listing = useQuery({ queryKey: ["novel-files", hostId, folder, filter], queryFn: () => browse({ path: folder, query: filter }), retry: false, enabled: mode === "host" });
  const importing = useMutation({ mutationFn: () => importFile({ path: input.trim(), encoding }), onSuccess: result => onImported(result.book, result.duplicate) });
  const busy = uploadBusy || importing.isPending;
  const changeFolder = (path: string) => { setFolder(path); setFilter(""); importing.reset(); };
  return <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} contentContainerStyle={{ padding: compact ? 16 : 28, gap: 15 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}><Button colors={c} disabled={busy} onPress={onClose}>返回书架</Button><Text style={{ color: c.foreground, fontSize: 23, fontWeight: "600" }}>导入小说</Text></View>
    {canUpload ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Button colors={c} primary={mode === "upload"} disabled={busy} onPress={() => setMode("upload")}>上传文件</Button>
      <Button colors={c} primary={mode === "host"} disabled={busy} onPress={() => setMode("host")}>主机文件</Button>
    </View> : <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 21 }}>此客户端可导入主机文件；从设备选择文件上传，请使用 Paseo 桌面端或浏览器。</Text>}
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 }}><Text style={{ color: c.foregroundMuted, fontSize: 13 }}>TXT 编码</Text>
      {([['auto','自动'],['utf-8','UTF-8'],['gb18030','GB18030'],['utf-16le','UTF-16 LE'],['utf-16be','UTF-16 BE']] as const).map(([value, title]) => <Button key={value} colors={c} primary={encoding === value} disabled={busy} onPress={() => setEncoding(value)}>{title}</Button>)}
    </View>
    {mode === "upload" ? <FileUploader colors={c} encoding={encoding} hostLabel={hostLabel} onBusy={setUploadBusy} onImported={onImported} /> : <>
    <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 21 }}>选择 {hostLabel} 上的 TXT / EPUB 文件，或直接粘贴完整路径。单本上限 50 MB。</Text>
    <View style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>
      <Field value={input} onChangeText={setInput} placeholder="例如 /Users/你的用户名/Downloads/小说.epub" label="小说文件路径" colors={c} onSubmit={() => { if (input.trim() && !importing.isPending) importing.mutate(); }} />
      <Button colors={c} primary disabled={!input.trim() || importing.isPending} onPress={() => importing.mutate()}>{importing.isPending ? "正在导入…" : "导入到书架"}</Button>
    </View>
    <ErrorMessage error={importing.error} colors={c} />
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {([['~','个人文件夹'],['~/Downloads','下载'],['~/Desktop','桌面'],['~/Documents','文稿']] as const).map(([path, label]) => <Button key={path} colors={c} onPress={() => changeFolder(path)}>{label}</Button>)}
      <Button colors={c} disabled={!listing.data || listing.data.path === listing.data.parent} onPress={() => { if (listing.data) changeFolder(listing.data.parent); }}>上一级</Button>
    </View>
    <Text selectable numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 12 }}>{listing.data?.path ?? folder}</Text>
    <View style={{ flexDirection: "row" }}><Field colors={c} label="筛选文件" value={filter} onChangeText={setFilter} placeholder="筛选当前文件夹中的名称" /><View style={{ width: 8 }} /><Button colors={c} onPress={() => { void listing.refetch(); }}>刷新</Button></View>
    <ErrorMessage error={listing.error} colors={c} />
    <View style={{ borderTopWidth: 1, borderColor: c.border, paddingBottom: 24 }}>
      {listing.isPending && <Text style={{ color: c.foregroundMuted, padding: 16 }}>正在读取文件夹…</Text>}
      {listing.data?.entries.length === 0 && <Text style={{ color: c.foregroundMuted, padding: 16 }}>这里没有匹配的文件夹或 TXT / EPUB 文件。</Text>}
      {listing.data?.entries.map(entry => <Pressable key={entry.path} accessibilityRole="button" accessibilityLabel={`${entry.directory ? "打开文件夹" : "选择小说"} ${entry.name}`} disabled={importing.isPending}
        onPress={() => { if (entry.directory) changeFolder(entry.path); else { setInput(entry.path); importing.reset(); } }}
        style={({ pressed }) => ({ flexDirection: "row", gap: 14, paddingVertical: 14, paddingHorizontal: 10, borderBottomWidth: 1, borderColor: c.border, backgroundColor: input === entry.path || pressed ? c.surface2 : c.surface0 })}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, width: 38 }}>{entry.directory ? "目录" : entry.name.toLowerCase().endsWith(".epub") ? "EPUB" : "TXT"}</Text>
        <Text style={{ color: c.foreground, fontSize: 14, flex: 1 }}>{entry.name}</Text><Text style={{ color: c.foregroundMuted }}>{entry.directory ? "›" : input === entry.path ? "已选择" : ""}</Text>
      </Pressable>)}
      {listing.data?.truncated && <Text style={{ color: c.foregroundMuted, padding: 16 }}>只显示前 500 项，请输入名称缩小范围。</Text>}
    </View>
    </>}
  </ScrollView>;
}
