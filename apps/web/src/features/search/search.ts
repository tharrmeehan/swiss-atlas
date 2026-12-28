import { weight, type Atlas } from "../../domain/atlas";
import type { Entity, EntityKind } from "../../domain/contracts";

export type SearchResult = {
  entity: Entity;
  /** The alternative name that matched, when it is not the main name. */
  matchedAlias?: string;
};

type Key = { text: string; alias?: string };
type Entry = { entity: Entity; keys: Key[]; codes: { text: string; score: number }[] };

/** Orders equally good matches: `Zürich` the canton, then the commune, then stations. */
const KIND_ORDER: Record<EntityKind, number> = {
  country: 0,
  canton: 1,
  municipality: 2,
  station: 3,
  waterbody: 4,
  road: 5,
};

/** Lowercase, without accents or punctuation: `Biel/Bienne` → `biel bienne`. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replaceAll("ß", "ss")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim();
}

/** The common spelling without umlauts: `Zürich` → `zuerich`. */
function transliterate(text: string): string {
  return normalise(
    text
      .toLowerCase()
      .normalize("NFC")
      .replaceAll("ä", "ae")
      .replaceAll("ö", "oe")
      .replaceAll("ü", "ue"),
  );
}

export class SearchIndex {
  readonly #entries: Entry[];

  constructor(atlas: Atlas) {
    this.#entries = atlas.entities.map((entity) => {
      const keys: Key[] = [];
      const seen = new Set<string>();
      const add = (text: string, alias?: string) => {
        for (const key of [normalise(text), transliterate(text)]) {
          if (!key || seen.has(key)) continue;
          seen.add(key);
          keys.push(alias === undefined ? { text: key } : { text: key, alias });
        }
      };
      add(entity.name);
      for (const alias of entity.aliases) add(alias, alias);
      const codes: Entry["codes"] = [];
      if (entity.officialCode) codes.push({ text: normalise(entity.officialCode), score: 1 });
      if (entity.abbreviation) {
        // People type "ZH". Station codes such as "ZUER" are obscure and must not beat names.
        const score = entity.kind === "canton" ? 1 : 5;
        codes.push({ text: normalise(entity.abbreviation), score });
      }
      return { entity, keys, codes };
    });
  }

  search(query: string, limit = 8): SearchResult[] {
    const needle = normalise(query);
    if (!needle) return [];
    const exact = this.#collect(needle, scoreExact);
    // Typo tolerance only when nothing matches literally, so it never outranks a real name.
    const found = exact.length > 0 || needle.length < 4 ? exact : this.#collect(needle, scoreFuzzy);
    return found
      .sort(
        (a, b) =>
          a.score - b.score ||
          KIND_ORDER[a.entity.kind] - KIND_ORDER[b.entity.kind] ||
          weight(b.entity) - weight(a.entity) ||
          a.entity.name.localeCompare(b.entity.name, "de-CH"),
      )
      .slice(0, limit)
      .map(({ entity, alias }) =>
        alias === undefined ? { entity } : { entity, matchedAlias: alias },
      );
  }

  #collect(needle: string, score: (key: string, needle: string) => number) {
    const found: { entity: Entity; score: number; alias: string | undefined }[] = [];
    for (const { entity, keys, codes } of this.#entries) {
      let best = codes.find((code) => code.text === needle)?.score ?? Infinity;
      let alias: string | undefined;
      for (const key of keys) {
        // Alternative names are unofficial; an equally good official name wins.
        const value = score(key.text, needle) + (key.alias === undefined ? 0 : 0.5);
        if (value < best) {
          best = value;
          alias = key.alias;
        }
      }
      if (best < Infinity) found.push({ entity, score: best, alias });
    }
    return found;
  }
}

/** 0 full name, 2 start of name, 3 start of a word, 4 inside a word. Codes score 1 or 5. */
function scoreExact(key: string, needle: string): number {
  if (key === needle) return 0;
  if (key.startsWith(needle)) return 2;
  if (key.includes(` ${needle}`)) return 3;
  return needle.length >= 3 && key.includes(needle) ? 4 : Infinity;
}

/** Accepts one typing error per four letters, two at most, at the start of a name. */
function scoreFuzzy(key: string, needle: string): number {
  const allowed = Math.min(2, Math.floor(needle.length / 4));
  const distance = prefixDistance(key, needle, allowed);
  return distance <= allowed ? 10 + distance : Infinity;
}

/** Smallest edit distance between `needle` and any prefix of `key`, or more than `limit`. */
export function prefixDistance(key: string, needle: string, limit: number): number {
  const width = Math.min(key.length, needle.length + limit);
  let previous = Array.from({ length: width + 1 }, (_, column) => column);
  for (let row = 1; row <= needle.length; row++) {
    const current = [row];
    let smallest = row;
    for (let column = 1; column <= width; column++) {
      const substitution =
        (previous[column - 1] ?? Infinity) + (needle[row - 1] === key[column - 1] ? 0 : 1);
      const value = Math.min(
        substitution,
        (previous[column] ?? Infinity) + 1,
        (current[column - 1] ?? Infinity) + 1,
      );
      current.push(value);
      smallest = Math.min(smallest, value);
    }
    if (smallest > limit) return limit + 1;
    previous = current;
  }
  return Math.min(...previous);
}
