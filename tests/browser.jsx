import { createRoot } from "react-dom/client";
import { QueryClientProvider, QueryClient } from "@tanstack/react-query";
import { PluginRpcProvider } from "../node_modules/@getpaseo/plugin/dist/client/rpc-context.js";
import contribute from "../index.client";

const theme = { colors: {
  surface0: "#fff", surface1: "#eee", surface2: "#ddd", border: "#aaa",
  foreground: "#222", foregroundMuted: "#555", accent: "#146", accentForeground: "#fff", statusDanger: "#911",
} };
const invoke = (name, input) => window.callServer(name, input);
let Panel;
const dispose = contribute({
  addWorkspacePanel({ Component }) { Panel = Component; return () => {}; },
  addCommandCenterItem() { return () => {}; },
  async rpc(contract, input) {
    return contract.output.parse(await invoke(contract.name, contract.input.parse(input)));
  },
});
const root = createRoot(document.getElementById("app"));
const client = new QueryClient();
window.mount = (host = "test") => root.render(
  <QueryClientProvider client={client}>
    <PluginRpcProvider invoke={invoke}>
      <Panel host={{ id: host, label: host }} layout={{ compact: true, platform: window.testPlatform ?? "web" }} theme={theme} />
    </PluginRpcProvider>
  </QueryClientProvider>
);
window.unmount = () => root.render(null);
window.addEventListener("pagehide", dispose);
window.mount();
