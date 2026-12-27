import type { ReactNode } from "react";
import { View, Text, Pressable, TextInput } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { Book } from "../shared/library";
export type Colors = PluginTheme["colors"];
export const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Request failed:\s*/, "").replace(/\s+requestType=.*$/, "");
export const percent = (book: Book, digits = 0) =>
  Math.min(100, (book.position.page + book.position.offset) / Math.max(book.pageCount, 1) * 100).toFixed(digits);

export function Button({ children, onPress, colors: c, primary = false, disabled = false, label }: { children: ReactNode; onPress: () => void; colors: Colors; primary?: boolean; disabled?: boolean; label?: string }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ paddingHorizontal: 14, paddingVertical: 10, minHeight: 40, justifyContent: "center", borderRadius: 7,
      backgroundColor: primary ? c.accent : pressed ? c.surface2 : c.surface1, borderWidth: primary ? 0 : 1, borderColor: c.border, opacity: disabled ? 0.4 : pressed ? 0.8 : 1 })}>
    <Text style={{ color: primary ? c.accentForeground : c.foreground, fontSize: 14, fontWeight: "500", textAlign: "center" }}>{children}</Text>
  </Pressable>;
}

export function ErrorMessage({ error, colors: c }: { error: unknown; colors: Colors }) {
  if (!error) return null;
  return <View accessibilityRole="alert" style={{ padding: 14, borderWidth: 1, borderColor: c.statusDanger, borderRadius: 6 }}>
    <Text selectable style={{ color: c.statusDanger, fontSize: 14, lineHeight: 22 }}>{message(error)}</Text>
  </View>;
}

export function Field({ value, onChangeText, placeholder, colors: c, label, onSubmit }: { value: string; onChangeText: (text: string) => void; placeholder: string; colors: Colors; label: string; onSubmit?: () => void }) {
  return <TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={c.foregroundMuted}
    autoCapitalize="none" autoCorrect={false} onSubmitEditing={onSubmit} style={{ minWidth: 80, minHeight: 42, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderColor: c.border, borderRadius: 7, color: c.foreground, backgroundColor: c.surface0, fontSize: 14, flex: 1 }} />;
}
