import { useMemo, useState } from "react";
import type { Atlas } from "../../../domain/atlas";
import type { FlowChoice } from "../../../app/state";
import { ACTIVITIES, type Entity } from "../../../domain/contracts";
import { formatCount, formatDate } from "../../../domain/format";
import type { Palette } from "../../map/palette";
import { STATES, sumOver, TRAVELLING } from "../engine/presence";
import { demographics, examples, recordsIn } from "../engine/sample";
import { numberOf } from "../engine/person";
import type { LoadedPopulation, Population } from "../model";
import { Composition } from "./Composition";
import {
  formatPeople,
  minuteText,
  personTitle,
  purposeName,
  summary,
  zoneEntity,
  zoneName,
} from "./labels";
import { usePopulation } from "./usePopulation";
import { placesOf, zonesOf } from "./zones";

const PARTNERS = 4;
const EXAMPLES = 4;

type Props = {
  population: Population;
  entity: Entity;
  atlas: Atlas;
  colors: Palette;
  flows?: FlowChoice;
  onSelect: (entity: Entity) => void;
  onSelectPerson: (person: number) => void;
};

/** The modelled part of a commune, a canton or the country, next to what is published. */
export function TerritoryPopulation(props: Props) {
  const { population, entity, atlas, colors } = props;
  const status = usePopulation(population, (view) => view.status);
  const manifest = usePopulation(population, (view) => view.manifest);
  const presence = usePopulation(population, (view) => view.presence);
  const loaded = population.loaded;
  const zones = useMemo(
    () => (status === "ready" && loaded ? zonesOf(entity, atlas, loaded) : []),
    [status, loaded, entity, atlas],
  );
  if (status !== "ready" || !loaded || !manifest || zones.length === 0) {
    return status === "loading" ? <p role="status">Loading the population…</p> : null;
  }

  const { records } = loaded;
  const add = (values: ArrayLike<number>) =>
    zones.reduce((sum, zone) => sum + (values[zone] ?? 0), 0);
  const residents = add(loaded.residents);
  const people = zones.reduce((sum, zone) => sum + recordsIn(loaded.records, zone), 0);
  const place =
    entity.kind === "country" && manifest.profile === "fixture" ? "the test extract" : entity.name;
  return (
    <section className="modelled" aria-label="Fictional population">
      <h3>Fictional population{presence && ` at ${minuteText(presence.minute)}`}</h3>
      {presence ? (
        <>
          <Now {...{ loaded, zones, residents, presence, entity, colors }} />
          <h4>What residents of {place} do now</h4>
          <Composition
            values={sumOver(presence.residents, zones, STATES)}
            colors={colors}
            label={`Residents of ${place} by activity`}
          />
          {entity.kind !== "country" && (
            <Partners {...props} loaded={loaded} zones={zones} minute={presence.minute} />
          )}
        </>
      ) : (
        <p>
          No activity estimate. The model needs the timetable clock and covers weekdays only, except
          listed holidays.
        </p>
      )}
      <Examples {...props} loaded={loaded} zones={zones} ages={manifest.ages} people={people} />
      <Demographics loaded={loaded} zones={zones} />
      <dl className="facts">
        <div>
          <dt>Published</dt>
          <dd>
            {formatCount(add(records.zone.residents))} residents
            <span className="fact-note">
              in {formatCount(add(records.zone.households))} private households on{" "}
              {formatDate(manifest.populationDate)}, Federal Statistical Office. Geography:{" "}
              {manifest.geographyVersion}. People outside private households are not included.
            </span>
          </dd>
        </div>
        <div>
          <dt>Modelled</dt>
          <dd>
            {formatPeople(residents)} residents
            <span className="fact-note">
              calculated from {formatCount(people)} fictional{" "}
              {people === 1 ? "resident" : "residents"}, each standing for about{" "}
              {formatPeople(residents / people)} people
            </span>
          </dd>
        </div>
      </dl>
    </section>
  );
}

function Demographics({ loaded, zones }: { loaded: LoadedPopulation; zones: readonly number[] }) {
  const summary = useMemo(() => demographics(loaded.records, zones), [loaded, zones]);
  return (
    <p className="fact-note">
      Modelled: {formatPeople(summary.homes)} households from {formatCount(summary.records)}{" "}
      {summary.records === 1 ? "record" : "records"}. Residents under 15:{" "}
      {formatPeople(summary.children)}. Aged 65 or over: {formatPeople(summary.older)}.
    </p>
  );
}

type NowProps = {
  colors: Palette;
  loaded: LoadedPopulation;
  zones: readonly number[];
  residents: number;
  presence: { there: Float64Array; residents: Float64Array };
  entity: Entity;
};

function Now({ loaded, zones, residents, presence, entity, colors }: NowProps) {
  const there = sumOver(presence.there, placesOf(entity, zones, loaded), TRAVELLING);
  const present = there.reduce((sum, value) => sum + value, 0);
  const difference = Math.round((present / residents - 1) * 100);
  const comparison =
    difference === 0
      ? "About as many as live here"
      : `${Math.abs(difference)}% ${difference < 0 ? "fewer" : "more"} than live here`;
  const unlocated =
    entity.kind === "country"
      ? sumOver(presence.there, [loaded.records.zones - 1], TRAVELLING).reduce((a, b) => a + b, 0)
      : 0;
  return (
    <>
      <dl className="facts">
        <div>
          <dt>Present now</dt>
          <dd data-testid="present-now">
            {formatPeople(present)}
            <span className="fact-note">
              {entity.kind === "country"
                ? `stationary in the modelled area. Another ${formatPeople(unlocated)} are outside or at an unknown place`
                : `${comparison}. An estimate, not a count: cross-border commuters and visitors from abroad are missing`}
            </span>
          </dd>
        </div>
        <div>
          <dt>At work here</dt>
          <dd>{formatPeople(there[1] ?? 0)}</dd>
        </div>
      </dl>
      <Composition values={there} colors={colors} label="People present by activity" />
    </>
  );
}

type PartnersProps = Props & {
  loaded: LoadedPopulation;
  zones: readonly number[];
  minute: number;
};

/** The largest trips from and to a place in the hour shown. */
function Partners({
  loaded,
  zones,
  minute,
  atlas,
  entity,
  onSelect,
  flows: choice = "all",
}: PartnersProps) {
  const purpose = choice === "all" || choice === "none" ? null : ACTIVITIES.indexOf(choice);
  const hour = Math.floor(minute / 60);
  const { inbound, outbound, within } = useMemo(() => {
    const own = new Set(placesOf(entity, zones, loaded));
    const flows = loaded.flows.between({
      start: hour * 60,
      end: (hour + 1) * 60,
      purpose,
      touching: own,
    });
    const inbound = new Map<number, number>();
    const outbound = new Map<number, number>();
    let within = 0;
    for (const { from, to, weight } of flows) {
      if (own.has(from) && own.has(to)) within += weight;
      else if (own.has(to)) inbound.set(from, (inbound.get(from) ?? 0) + weight);
      else outbound.set(to, (outbound.get(to) ?? 0) + weight);
    }
    return { inbound, outbound, within };
  }, [loaded, entity, zones, hour, purpose]);
  const list = (title: string, totals: Map<number, number>) => (
    <div className="related">
      <h4>
        {title}: {formatPeople([...totals.values()].reduce((total, weight) => total + weight, 0))}
      </h4>
      <ul>
        {[...totals]
          .sort((a, b) => b[1] - a[1])
          .slice(0, PARTNERS)
          .map(([other, weight]) => {
            const target = zoneEntity(loaded.records, atlas, other);
            const name = zoneName(loaded.records, atlas, other);
            return (
              <li key={other}>
                <button
                  type="button"
                  disabled={!target}
                  onClick={() => {
                    if (target) onSelect(target);
                  }}
                >
                  <span>{name}</span>
                  <span className="related-value">{formatPeople(weight)}</span>
                </button>
              </li>
            );
          })}
      </ul>
    </div>
  );
  return (
    <>
      <h4>
        Modelled trips from {minuteText(hour * 60)} to {minuteText((hour + 1) * 60)}
        {purpose === null ? " · All purposes" : ` · ${purposeName(purpose)}`}
      </h4>
      <p className="fact-note">
        Within {entity.name}: {formatPeople(within)}
      </p>
      {list(`To ${entity.name}`, inbound)}
      {list(`From ${entity.name}`, outbound)}
    </>
  );
}

type ExamplesProps = Props & {
  loaded: LoadedPopulation;
  zones: readonly number[];
  ages: readonly string[];
  people: number;
};

function Examples({
  population,
  entity,
  loaded,
  zones,
  ages,
  people,
  atlas,
  onSelectPerson,
}: ExamplesProps) {
  // Another place starts with its own first examples.
  const [page, setPage] = useState({ place: entity.id, number: 0 });
  const number = page.place === entity.id ? page.number : 0;
  const shown = useMemo(
    () =>
      examples(loaded.records, zones, number, EXAMPLES).map((row) => numberOf(loaded.records, row)),
    [loaded, zones, number],
  );
  return (
    <div className="related">
      <h4>Fictional residents who live here</h4>
      <ul>
        {shown.map((row) => {
          const person = population.person(row);
          return (
            person && (
              <li key={row}>
                <button
                  type="button"
                  className="example"
                  onClick={() => {
                    onSelectPerson(row);
                  }}
                >
                  <span>{personTitle(row)}</span>
                  <span className="fact-note">
                    {summary(person, ages)}
                    {entity.kind !== "municipality" &&
                      `, ${zoneName(loaded.records, atlas, person.home)}`}
                  </span>
                </button>
              </li>
            )
          );
        })}
      </ul>
      {people > shown.length && (
        <button
          type="button"
          className="text-button"
          onClick={() => {
            setPage({ place: entity.id, number: number + 1 });
          }}
        >
          Show others
        </button>
      )}
    </div>
  );
}
