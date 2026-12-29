import type { FeatureCollection } from "geojson";
import { useMemo } from "react";
import type { Atlas } from "../domain/atlas";
import { ACTIVITIES, type Selection } from "../domain/contracts";
import type { Flow } from "../features/population/engine/flows";
import type { Person } from "../features/population/engine/person";
import type { Population } from "../features/population/model";
import { flowFeatures, largestFlows } from "../features/population/rendering/flows";
import { usePopulation } from "../features/population/ui/usePopulation";
import { zonesOf } from "../features/population/ui/zones";
import type { FlowChoice } from "./state";

/** More arcs than this hide the map without telling more. */
const COUNTRY_PAIRS = 150;
const COUNTRY_WITHIN = 12;
const PLACE_PAIRS = 60;

type Query = {
  population: Population;
  atlas: Atlas | null;
  choice: FlowChoice;
  selection: Selection | null;
  person: Person | null;
};

/**
 * Trips that start in the hour shown, as arcs: those of the selected commune or canton, of the
 * selected resident, or the largest in the country.
 */
export function useFlows(query: Query): FeatureCollection | null {
  const { population, atlas, choice, selection, person } = query;
  // Once an hour is often enough, and keeps the map from drawing new arcs all the time.
  const hour = usePopulation(population, ({ day, status }) =>
    status === "ready" && day?.modelled ? Math.floor(day.minute / 60) : null,
  );
  const place =
    selection?.kind === "entity" && /^(municipality|canton):/.test(selection.id)
      ? selection.id
      : null;
  return useMemo(() => {
    const loaded = population.loaded;
    if (!loaded || hour === null || choice === "none") return null;
    const purpose = choice === "all" ? null : ACTIVITIES.indexOf(choice);
    if (person) return flowFeatures(loaded.records, tripsOf(person, hour, purpose));
    const entity = place === null ? undefined : atlas?.get(place);
    const own = entity && atlas ? new Set(zonesOf(entity, atlas, loaded)) : undefined;
    const flows = loaded.flows.between({
      start: hour * 60,
      end: (hour + 1) * 60,
      purpose,
      ...(own ? { touching: own } : {}),
    });
    return flowFeatures(
      loaded.records,
      own
        ? largestFlows(loaded.records, flows, PLACE_PAIRS, own.size)
        : largestFlows(loaded.records, flows, COUNTRY_PAIRS, COUNTRY_WITHIN),
    );
  }, [population, atlas, choice, place, person, hour]);
}

function tripsOf({ episodes, weight }: Person, hour: number, purpose: number | null): Flow[] {
  const pairs = new Map<string, Flow>();
  for (const episode of episodes) {
    if (episode.kind !== "trip" || Math.floor(episode.start / 60) !== hour) continue;
    if (purpose !== null && episode.purpose !== purpose) continue;
    const { from, to } = episode;
    const key = `${from}/${to}`;
    const records = (pairs.get(key)?.records ?? 0) + 1;
    pairs.set(key, { from, to, weight: weight * records, records });
  }
  return [...pairs.values()];
}
