/** Searches in a thread of their own. */
import { unpack } from "../../../domain/container";
import { ReachHost } from "./host";
import type { ReachCall, ReachReply } from "./remote";

const host = new ReachHost(async (path) => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  return unpack(response);
});

self.addEventListener("message", ({ data }: MessageEvent<ReachCall>) => {
  const { id, method, argument } = data;
  const reply = (message: ReachReply) => {
    self.postMessage(message);
  };
  (host[method] as (argument: unknown) => Promise<unknown>).call(host, argument).then(
    (result) => {
      reply({ id, result });
    },
    (error: unknown) => {
      reply({ id, error: error instanceof Error ? error.message : String(error) });
    },
  );
});
