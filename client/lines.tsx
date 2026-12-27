import { useLayoutEffect, useRef, useState } from "react";
import { Platform, Text, type TextProps } from "react-native";
import type { Position } from "../shared/library";
import { browserLineStarts } from "./web";

export type Lines = { starts: number[]; origin: number };

// Native text layout reports each line as a substring. Android and iOS may
// include the trailing newline in the line text or omit it.
export function nativeLineStarts(text: string, lines: readonly { text: string }[]) {
  const starts: number[] = [];
  let index = 0;
  for (const line of lines) {
    if (index >= text.length) break;
    starts.push(index);
    index += line.text.length;
    if (!line.text.endsWith("\n") && text[index] === "\n") index++;
  }
  return starts;
}

export function atCharacter(page: number, text: string, index: number): Position {
  return index > 0 ? { page, charOffset: index, offset: index / text.length } : { page, offset: 0 };
}

export function lineAt(starts: number[], index: number) {
  let line = 0;
  while (line + 1 < starts.length && starts[line + 1] <= index) line++;
  return line;
}

// Keep one break fixed at the restored character for this layout. A different
// width may otherwise put that character halfway along a line. The break
// exists only in this rendering, never in the stored text or progress.
export function MeasuredText({ text, anchor, lineHeight, onLines, onLayout, ...props }: TextProps & {
  text: string; anchor?: number; lineHeight: number; onLines?: (lines: Lines) => void;
}) {
  const ref = useRef<Text>(null);
  const [origin] = useState(() => anchor && anchor < text.length ? anchor : 0);
  const split = origin > 0 && text[origin - 1] !== "\n";
  const content = split ? text.slice(0, origin) + "\n" + text.slice(origin) : text;
  const lastSize = useRef<string | undefined>(undefined);
  const report = (indices: number[] | undefined) => {
    if (!indices?.length || !onLines) return;
    const starts = split ? indices.map(i => i > origin ? i - 1 : i) : indices;
    onLines({ starts, origin: lineAt(starts, origin) });
  };
  const measure = () => {
    if (!onLines) return;
    const result = browserLineStarts(ref.current, lineHeight, lastSize.current);
    if (result) {
      lastSize.current = result.size;
      report(result.starts);
    }
  };
  // Measure web text before paint. For a reverse turn this lets us record
  // the last screen even if the panel is closed as soon as the text appears.
  useLayoutEffect(() => {
    lastSize.current = undefined;
    measure();
  }, [content, lineHeight]);
  return <Text {...props} ref={ref}
    onLayout={event => {
      onLayout?.(event);
      measure();
    }}
    onTextLayout={Platform.OS === "web" || !onLines ? undefined : event =>
      report(nativeLineStarts(content, event.nativeEvent.lines))}>
    {content}
  </Text>;
}
