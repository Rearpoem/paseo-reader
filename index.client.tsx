import type { PluginClientContext } from "@getpaseo/plugin/client";
import { LibraryPanel } from "./client/library";
import { createProgressQueue, type ProgressQueue } from "./client/progress";
import { savePosition } from "./shared/library";
import { useEffect } from "react";

export default function contribute(client: PluginClientContext) {
  const queues = new Map<string, ProgressQueue>();
  const removePanel = client.addWorkspacePanel({
    id: "library",
    title: "小说",
    icon: "BookOpen",
    context: "workspace",
    locations: ["explorer"],
    Component(props) {
      const id = props.host.id;
      let queue = queues.get(id);
      if (!queue) {
        queue = createProgressQueue(id, input => client.rpc(savePosition, input));
        queues.set(id, queue);
      }
      useEffect(() => { queue.start(); }, [queue]);
      return <LibraryPanel {...props} queue={queue} />;
    },
  });
  const removeCommand = client.addCommandCenterItem({
    id: "read-novel",
    title: "在侧栏阅读小说",
    icon: "BookOpen",
    keywords: ["小说", "阅读", "TXT", "EPUB"],
    context: "workspace",
    onSelect({ openPanel }) { openPanel("library", { location: "explorer" }); },
  });
  return () => {
    queues.forEach(queue => queue.stop());
    removeCommand();
    removePanel();
  };
}
