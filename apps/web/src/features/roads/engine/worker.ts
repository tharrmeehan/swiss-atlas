/** Runs the cars in a thread of their own. */
import { unpack } from "../../../domain/container";
import { buffersOf, FleetHost, type HostAnswer, type HostCall } from "./host";

const host = new FleetHost(async (path) => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  return unpack(response);
});

self.addEventListener("message", ({ data }: MessageEvent<HostCall>) => {
  const { id, method, argument } = data;
  const answer = (message: HostAnswer) => {
    self.postMessage(message, { transfer: buffersOf(message.result) });
  };
  (host[method] as (argument: unknown) => Promise<unknown>).call(host, argument).then(
    (result) => {
      answer({ id, result });
    },
    (error: unknown) => {
      answer({ id, error: error instanceof Error ? error.message : String(error) });
    },
  );
});
