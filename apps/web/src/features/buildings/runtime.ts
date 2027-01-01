/** Everything buildings need, in a file of its own that is only loaded for them. */
import type { News } from "./engine/streamer";
import type { BuildingWorker } from "./model";

export { BuildingLayer as Layer } from "./rendering/BuildingLayer";

export function startWorker(onNews: (news: News) => void, onCrash: () => void): BuildingWorker {
  const worker = new Worker(new URL("./engine/worker.ts", import.meta.url), { type: "module" });
  worker.addEventListener("message", ({ data }: MessageEvent<News>) => {
    onNews(data);
  });
  worker.addEventListener("error", onCrash);
  return {
    order: (order) => {
      worker.postMessage(order);
    },
    close: () => {
      worker.terminate();
    },
  };
}
