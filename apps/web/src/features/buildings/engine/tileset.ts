/**
 * The hierarchy of a 3D Tiles set, and which of its contents a view needs.
 *
 * Only the manifests say what exists. Nothing here makes up an address, and a manifest within another
 * is read when the view reaches it.
 */
import { isNumbers, UnsupportedContent } from "./b3dm";
import { geodetic, mercatorX, mercatorY, multiply, transform, type Matrix } from "./geodesy";
import { distanceTo, inView, type Box, type View } from "./view";

export type Content = {
  readonly url: string;
  readonly kind: "manifest" | "mesh";
  readonly bounds: Box;
  /** From the coordinates of the content to earth-centred metres, if it is not the identity. */
  readonly transform: Matrix | null;
};

export type Tile = {
  readonly bounds: Box;
  /** Metres by which the content is wrong while the children are missing. */
  readonly error: number;
  /** The children stand for the content. Otherwise they come in addition to it. */
  readonly replaces: boolean;
  readonly contents: readonly Content[];
  readonly children: readonly Tile[];
};

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;

/** Throws when the document is no tileset. `parent` is the transform of the tile that links to it. */
export function readTileset(document: unknown, base: string, parent: Matrix | null): Tile {
  if (!isObject(document) || !isObject(document.asset) || !isObject(document.root)) {
    throw new Error("the manifest is not a tileset");
  }
  const { version } = document.asset;
  if (version !== "1.0" && version !== "1.1") {
    throw new UnsupportedContent(`3D Tiles ${String(version)}`);
  }
  const required = document.extensionsRequired;
  if (Array.isArray(required) && required.length > 0) {
    throw new UnsupportedContent(`3D Tiles need ${required.join(", ")}`);
  }
  return readTile(document.root, base, parent, false);
}

function readTile(json: Json, base: string, parent: Matrix | null, inherited: boolean): Tile {
  const own = json.transform;
  if (own !== undefined && !isNumbers(own, 16)) throw new Error("a transform has no 16 numbers");
  const matrix = own ? (parent ? multiply(parent, own) : own) : parent;
  const error = json.geometricError;
  if (typeof error !== "number" || !isObject(json.boundingVolume)) {
    throw new Error("a tile has no extent or no error");
  }
  const bounds = boundsOf(json.boundingVolume, matrix);
  const replaces =
    typeof json.refine === "string" ? json.refine.toUpperCase() === "REPLACE" : inherited;
  const contents = Array.isArray(json.contents)
    ? json.contents
    : json.content === undefined
      ? []
      : [json.content];
  const children = Array.isArray(json.children) ? json.children : [];
  return {
    bounds,
    error,
    replaces,
    contents: contents.map((content: unknown): Content => {
      const uri = isObject(content) ? (content.uri ?? content.url) : undefined;
      if (typeof uri !== "string") throw new Error("a content has no address");
      const url = new URL(uri, base).href;
      const kind = /\.json(\?|$)/.test(url) ? "manifest" : "mesh";
      return { url, kind, bounds, transform: matrix };
    }),
    children: children.map((child: unknown) => {
      if (!isObject(child)) throw new Error("a child is no tile");
      return readTile(child, base, matrix, replaces);
    }),
  };
}

function boundsOf(volume: Json, matrix: Matrix | null): Box {
  const { region, box, sphere } = volume;
  if (isNumbers(region, 6)) {
    // By definition, a transform does not apply to a region.
    const [west, south, east, north] = region as [number, number, number, number];
    return [mercatorX(west), mercatorY(north), mercatorX(east), mercatorY(south)];
  }
  const corners: [number, number, number][] = [];
  const at = (x: number, y: number, z: number) =>
    corners.push(matrix ? transform(matrix, [x, y, z]) : [x, y, z]);
  if (isNumbers(box, 12)) {
    for (let corner = 0; corner < 8; corner++) {
      const side = (axis: number) =>
        [0, 1, 2].reduce(
          (sum, k) => sum + ((corner >> k) & 1 ? 1 : -1) * box[3 + k * 3 + axis]!,
          box[axis]!,
        );
      at(side(0), side(1), side(2));
    }
  } else if (isNumbers(sphere, 4)) {
    const [x, y, z, r] = sphere as [number, number, number, number];
    for (const dx of [-r, r])
      for (const dy of [-r, r]) for (const dz of [-r, r]) at(x + dx, y + dy, z + dz);
  } else throw new UnsupportedContent(`extent ${Object.keys(volume).join()}`);
  const places = corners.map((corner) => geodetic(...corner, [0, 0, 0]));
  const xs = places.map(([longitude]) => mercatorX(longitude));
  const ys = places.map(([, latitude]) => mercatorY(latitude));
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export type Selection = {
  /** Meshes to draw now. */
  readonly show: readonly Content[];
  /** Contents that are needed and not there, nearest first. */
  readonly missing: readonly Content[];
  /** Addresses of every content the view uses. */
  readonly used: ReadonlySet<string>;
};

export type Library = {
  /** The root of a manifest that was read, or `undefined`. */
  opened: (content: Content) => Tile | undefined;
  /** The mesh is there, possibly with nothing in it. */
  ready: (content: Content) => boolean;
};

/** Pixels of error at which the children of a tile are worth loading. */
const TOLERANCE = 16;

/**
 * Walks down from the root. A tile that its children replace stays until all of them are there, so
 * that refining never leaves a hole.
 */
export function select(root: Tile, view: View, library: Library, metre: number): Selection {
  const missing: Content[] = [];
  const used = new Set<string>();

  const own = (contents: readonly Content[]): Visit => {
    const show: Content[] = [];
    let complete = true;
    for (const content of contents) {
      used.add(content.url);
      if (library.ready(content)) show.push(content);
      else {
        missing.push(content);
        complete = false;
      }
    }
    return { show, complete };
  };

  const visit = (tile: Tile): Visit => {
    if (!inView(tile.bounds, view)) return { show: [], complete: true };
    const meshes = tile.contents.filter(({ kind }) => kind === "mesh");
    const manifests = tile.contents.filter(({ kind }) => kind === "manifest");
    const coarse = tile.error * metre > TOLERANCE * view.pixel;
    const deeper = tile.children.length > 0 && (coarse || meshes.length === 0);
    const parts = deeper ? tile.children.map(visit) : [];
    for (const manifest of manifests) {
      used.add(manifest.url);
      const opened = library.opened(manifest);
      if (opened) parts.push(visit(opened));
      else {
        missing.push(manifest);
        parts.push({ show: [], complete: false });
      }
    }
    const below: Visit = {
      show: parts.flatMap(({ show }) => show),
      complete: parts.every(({ complete }) => complete),
    };
    if (meshes.length === 0 || (deeper && tile.replaces && below.complete)) return below;
    const mine = own(meshes);
    if (!deeper || !tile.replaces) {
      return { show: [...mine.show, ...below.show], complete: mine.complete && below.complete };
    }
    return mine.complete ? mine : { show: below.show, complete: false };
  };

  const { show } = visit(root);
  const distance = new Map(missing.map((item) => [item, distanceTo(item.bounds, view.centre)]));
  missing.sort((a, b) => distance.get(a)! - distance.get(b)!);
  return { show, missing, used };
}

type Visit = { readonly show: readonly Content[]; readonly complete: boolean };
