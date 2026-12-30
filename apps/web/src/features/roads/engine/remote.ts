/** The side of the page: the same methods as `FleetHost`, answered by the worker. */
import type { FleetHost, HostAnswer, HostCall, HostMethod } from "./host";

export type FleetService = Pick<FleetHost, HostMethod> & { close: () => void };

export function startWorker(): FleetService {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const waiting = new Map<
    number,
    { resolve: (value: never) => void; reject: (reason: Error) => void }
  >();
  let next = 0;
  worker.addEventListener("message", ({ data }: MessageEvent<HostAnswer>) => {
    const call = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error !== undefined) call?.reject(new Error(data.error));
    else call?.resolve(data.result as never);
  });
  worker.addEventListener("error", (event) => {
    for (const { reject } of waiting.values()) reject(new Error(event.message));
    waiting.clear();
  });
  const call =
    <M extends HostMethod>(method: M) =>
    (argument: Parameters<FleetHost[M]>[0]) =>
      new Promise((resolve, reject) => {
        const id = next++;
        waiting.set(id, { resolve, reject });
        worker.postMessage({ id, method, argument } satisfies HostCall);
      });
  return {
    open: call("open") as FleetHost["open"],
    load: call("load") as FleetHost["load"],
    keep: call("keep") as FleetHost["keep"],
    frame: call("frame") as FleetHost["frame"],
    pick: call("pick") as FleetHost["pick"],
    drive: call("drive") as FleetHost["drive"],
    paint: call("paint") as FleetHost["paint"],
    road: call("road") as FleetHost["road"],
    close: () => {
      worker.terminate();
      waiting.clear();
    },
  };
}
