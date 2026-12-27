// Native test adapter. The renderer is Chromium, but the plugin gets the
// native Text event with line strings instead of access to DOM ranges.
import { forwardRef, useLayoutEffect, useRef } from "react";
import { Text as WebText } from "react-native-web";
export * from "react-native-web";
export const Platform = { OS: "ios" };
export const AppState = {
  addEventListener(name, callback) {
    window.resumeReader = () => callback("active");
    return { remove() { delete window.resumeReader; } };
  },
};

export const Text = forwardRef(function Text({ onTextLayout, children, ...props }, ref) {
  const measured = useRef(null);
  useLayoutEffect(() => {
    if (!onTextLayout) return;
    const element = measured.current;
    const node = element.firstChild;
    const range = document.createRange();
    const lines = [];
    let start = 0;
    let previousY = null;
    for (let i = 0; i < node.length; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const rect = range.getBoundingClientRect();
      const y = (rect.top + rect.bottom) / 2;
      if (previousY !== null && Math.abs(y - previousY) > 12) {
        lines.push({ text: node.data.slice(start, i) });
        start = i;
      }
      previousY = y;
    }
    lines.push({ text: node.data.slice(start) });
    onTextLayout({ nativeEvent: { lines } });
  }, [children, !!onTextLayout]);
  return <WebText {...props} ref={onTextLayout ? measured : ref}>{children}</WebText>;
});
