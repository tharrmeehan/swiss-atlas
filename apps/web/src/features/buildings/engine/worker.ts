/** Loads and prepares buildings in a thread of its own. */
import wasmUrl from "draco3dgltf/draco_decoder_gltf.wasm?url";
import { TERRAIN_URL, TILESET_URL } from "../source";
import { loadDraco } from "./draco";
import { browserNet } from "./requests";
import { Streamer, type News, type Order } from "./streamer";

let decoder: ReturnType<typeof loadDraco> | null = null;

const streamer = new Streamer({
  net: browserNet,
  tileset: TILESET_URL,
  terrain: TERRAIN_URL,
  draco: () => {
    decoder ??= fetch(new URL(wasmUrl, import.meta.url))
      .then((response) => {
        if (!response.ok) throw new Error(`the decoder returned HTTP ${response.status}`);
        return response.arrayBuffer();
      })
      .then(loadDraco);
    decoder.catch(() => {
      decoder = null;
    });
    return decoder;
  },
  tell: (news: News) => {
    const transfer =
      news.kind === "mesh" ? [news.mesh.vertices.buffer, news.mesh.indices.buffer] : [];
    self.postMessage(news, { transfer });
  },
});

self.addEventListener("message", ({ data }: MessageEvent<Order>) => {
  streamer.order(data);
});
