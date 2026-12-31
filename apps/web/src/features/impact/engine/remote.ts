/** The side of the page: the same methods as `ReachHost`, answered by the worker. */
import type { ReachHost } from "./host";

export type ReachMethod = "open" | "reach" | "path";
export type ReachService = Pick<ReachHost, ReachMethod> & { close: () => void };
export type ReachCall = { id: number; method: ReachMethod; argument: unknown };
export type ReachReply = { id: number; result?: unknown; error?: string };

export function startReach(): ReachService {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const waiting = new Map<
    number,
    { resolve: (value: never) => void; reject: (reason: Error) => void }
  >();
  let next = 0;
  worker.addEventListener("message", ({ data }: MessageEvent<ReachReply>) => {
    const call = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error !== undefined) call?.reject(new Error(data.error));
    else call?.resolve(data.result as never);
  });
  worker.addEventListener("error", (event) => {
    for (const { reject } of waiting.values()) reject(new Error(event.message));
    waiting.clear();
  });
  const call = (method: ReachMethod) => (argument: unknown) =>
    new Promise((resolve, reject) => {
      const id = next++;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, method, argument } satisfies ReachCall);
    });
  return {
    open: call("open") as ReachHost["open"],
    reach: call("reach") as ReachHost["reach"],
    path: call("path") as ReachHost["path"],
    close: () => {
      worker.terminate();
      waiting.clear();
    },
  };
}
