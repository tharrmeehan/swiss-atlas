import { useEffect, useEffectEvent, useMemo } from "react";
import type { Atlas } from "../../../domain/atlas";
import { formatCount } from "../../../domain/format";
import type { Playback } from "../../mobility/playback";
import { useView } from "../../mobility/ui/useView";
import { HOME, type PopulationRecords } from "../../population/data/records";
import type { Population } from "../../population/model";
import { personTitle, purposeName, zoneName } from "../../population/ui/labels";
import type { DriveEvaluator, Position } from "../engine/drives";
import type { Roads } from "../model";
import { clockText, durationText, kilometres, roadName, runLabel, speedText } from "./labels";
import { useRoads } from "./useRoads";

type Props = {
  roads: Roads;
  population: Population;
  playback: Playback;
  car: number;
  atlas: Atlas | null;
  following: boolean;
  onFollow: (on: boolean) => void;
  onShowRoute: (journey: number) => void;
  onSelectPerson: (person: number) => void;
};

/** A simulated car: its driver, the drive that matters now, and its day. */
export function CarDetails(props: Props) {
  const { roads, population } = props;
  const status = useRoads(roads, (view) => view.status);
  const evaluator = roads.evaluator;
  const records = population.loaded?.records;
  if (!evaluator || !records) {
    return (
      <p role="status">
        {status === "failed" ? "The simulated cars could not be loaded." : "Loading the drives…"}
      </p>
    );
  }
  return <Known {...props} evaluator={evaluator} records={records} />;
}

type KnownProps = Props & { evaluator: DriveEvaluator; records: PopulationRecords };

export type CarNow =
  | "none"
  | "before"
  | "driving"
  | "junction"
  | "queue"
  /** On the road, but the file with its route is not there. */
  | "unknown"
  | "early"
  | "parked";

/** What a car does with respect to one of its drives. The plan decides when the wait is over. */
export function carNow(
  { journeys }: DriveEvaluator["roads"],
  journey: number,
  clock: number | null,
  arrival: number,
  position: Position | null,
): CarNow {
  if (clock === null) return "none";
  if (clock < journeys.departure[journey]!) return "before";
  if (clock < arrival) {
    if (!position) return "unknown";
    return position.state === "moving" ? "driving" : position.state;
  }
  return clock < journeys.planned[journey]! ? "early" : "parked";
}

function Known(props: KnownProps) {
  const { roads, population, playback, car, atlas, following, evaluator, records } = props;
  const run = useRoads(roads, (view) => view.run);
  const manifest = useRoads(roads, (view) => view.manifest);
  // Renders again when the routes of another part of the day arrive.
  useRoads(roads, (view) => view.files);
  // Whole seconds are enough for text and keep this from rendering more often than it changes.
  const instant = useView(playback, (view) => Math.floor(view.instant / 1000) * 1000);
  const clock = roads.clock(instant);
  const journey = roads.journeyAt(car, clock);
  const all = useMemo(() => roads.journeysOf(car), [roads, car]);
  const stopFollowing = useEffectEvent(() => {
    props.onFollow(false);
  });
  useEffect(() => {
    if (following && clock === null) stopFollowing();
  }, [following, clock]);
  if (journey === null) return <p>This car is not part of the present data.</p>;

  const { journeys } = evaluator.roads;
  const trip = journeys.trip[journey]!;
  const departure = journeys.departure[journey]!;
  const planned = journeys.planned[journey]!;
  const metres = journeys.metres[journey]!;
  const [free, limited] = [journeys.arrival[journey]!, journeys.limitedArrival[journey]!];
  const arrival = run === "free" ? free : limited;
  const position = clock === null ? null : roads.locate(journey, clock);
  const state = carNow(evaluator.roads, journey, clock, arrival, position);
  const over = state === "early" || state === "parked";
  const done = state === "none" || state === "before" ? 0 : over ? metres : (position?.metres ?? 0);
  const driver = roads.driverOf(journey);
  const zone = (number: number) => zoneName(records, atlas, number);
  const from = zone(records.trip.origin[trip]!);
  const to = zone(records.trip.destination[trip]!);
  const homeward = records.trip.activity[trip] === HOME;
  const index = all.indexOf(journey);
  // The other half of the same tour: the way home, or the drive that began it.
  const own = (other: number) => roads.driverOf(other) === driver;
  const counterpart = homeward
    ? all
        .slice(0, index)
        .findLast((other) => own(other) && startsAtHome(records, journeys.trip[other]!))
    : all
        .slice(index + 1)
        .find((other) => own(other) && records.trip.activity[journeys.trip[other]!] === HOME);
  const place = manifest?.comparison?.name ?? "";
  const goTo = (moment: number) => {
    population.goToMinute(Math.floor(moment / 60_000));
  };
  const known = evaluator.has(journey);
  return (
    <>
      <p className="subtitle">Simulated car. Neither the car nor its driver exists.</p>
      <p className="trip-status" data-testid="car-now" data-state={state}>
        {
          {
            none: "The model has no drives for this day.",
            before: `Parked in ${from}. Leaves at ${clockText(departure)}`,
            driving: `Driving, ${kilometres(done)} of ${kilometres(metres)}`,
            junction: `Waiting at a junction, ${kilometres(done)} of ${kilometres(metres)}`,
            unknown: "On the road. Its route is not loaded",
            queue: `Waiting at ${place}, ${kilometres(done)} of ${kilometres(metres)}`,
            early: `Arrived at ${clockText(arrival)}. Waits in ${to} until ${clockText(planned)}, as planned`,
            parked: `Parked in ${to} since ${clockText(arrival)}`,
          }[state]
        }
      </p>
      {state !== "unknown" && (
        <progress max={1} value={metres > 0 ? done / metres : 0} aria-label="Share of the drive" />
      )}
      <div className="trip-actions">
        {state === "driving" || state === "junction" || state === "queue" || following ? (
          <button
            type="button"
            aria-pressed={following}
            onClick={() => {
              props.onFollow(!following);
            }}
          >
            Follow
          </button>
        ) : (
          <button
            type="button"
            disabled={clock === null}
            onClick={() => {
              goTo(departure);
            }}
          >
            Go to departure, {clockText(departure)}
          </button>
        )}
        <button
          type="button"
          disabled={!known}
          onClick={() => {
            props.onShowRoute(journey);
          }}
        >
          Show route
        </button>
        {counterpart !== undefined && (
          <button
            type="button"
            disabled={clock === null}
            onClick={() => {
              goTo(journeys.departure[counterpart]!);
            }}
          >
            {homeward ? "Way there" : "Return trip"}, {clockText(journeys.departure[counterpart]!)}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            props.onSelectPerson(driver);
          }}
        >
          View resident
        </button>
        {state !== "none" && state !== "parked" && state !== "early" && (
          <button
            type="button"
            onClick={() => {
              goTo(Math.ceil(arrival / 60_000) * 60_000);
            }}
          >
            Go to arrival
          </button>
        )}
      </div>
      <dl className="facts">
        <Fact label="Driver">
          <button
            type="button"
            className="link-button"
            onClick={() => {
              props.onSelectPerson(driver);
            }}
          >
            {personTitle(driver)}
          </button>
          <span className="fact-note">
            Trip {formatCount(trip)} of the fictional population,{" "}
            {purposeName(records.trip.purpose[trip]!).toLowerCase()}
          </span>
        </Fact>
        <Fact label="From">{from}</Fact>
        <Fact label="To">
          {to}
          <span className="fact-note">
            Both ends are points on streets, drawn at random. They are not addresses.
          </span>
        </Fact>
        <Fact label="Planned">
          {clockText(departure)} to {clockText(planned)}
        </Fact>
        <Fact label={`Drive, ${runLabel(run, manifest).toLowerCase()}`}>
          {clockText(departure, true)} to {clockText(arrival, true)}
          <span className="fact-note">
            {durationText(arrival - departure)} for {kilometres(metres)}, so{" "}
            {speedText(metres, arrival - departure)} on average, modelled
          </span>
        </Fact>
        {manifest?.comparison && limited > free && (
          <Fact label="Both runs">
            <span data-testid="extra-time">
              {durationText(limited - free)} longer with the limit
            </span>
            <span className="fact-note">
              Free flow arrives {clockText(free, true)}. With the limit it is{" "}
              {clockText(limited, true)}, after waiting at {place}. The plan holds in both.
            </span>
          </Fact>
        )}
        {position && position.waited >= 1000 && (
          <Fact label="Waited so far">{durationText(position.waited)}</Fact>
        )}
      </dl>
      <div className="plan">
        <h3>Drives of this car</h3>
        <ol>
          {all.map((other) => {
            const number = journeys.trip[other]!;
            return (
              <li key={other} aria-current={other === journey ? "step" : undefined}>
                <button
                  type="button"
                  disabled={clock === null}
                  title="Go to this time"
                  onClick={() => {
                    goTo(journeys.departure[other]!);
                  }}
                >
                  <time>{clockText(journeys.departure[other]!)}</time>
                  <span>
                    {zone(records.trip.origin[number]!)} to{" "}
                    {zone(records.trip.destination[number]!)}
                    <span className="fact-note">
                      {personTitle(roads.driverOf(other))},{" "}
                      {purposeName(records.trip.purpose[number]!).toLowerCase()},{" "}
                      {kilometres(journeys.metres[other]!)}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
        <p className="fact-note">
          Between drives the car stands where it was left. At night it is at home.
        </p>
      </div>
      {known && <RouteText evaluator={evaluator} journey={journey} />}
      <p className="source">
        Synthetic data, not a measurement: road rules {manifest?.profileVersion}, roads of
        OpenStreetMap {manifest?.networkVersion}, build {manifest?.buildId}. The numbers of cars
        change with every build.
      </p>
    </>
  );
}

function startsAtHome(records: PopulationRecords, trip: number): boolean {
  const person = records.trip.person[trip]!;
  return trip === records.person.firstTrip[person] || records.trip.activity[trip - 1] === HOME;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The route in words, for whoever cannot or does not want to see it on the map. */
function RouteText({ evaluator, journey }: { evaluator: DriveEvaluator; journey: number }) {
  const steps = useMemo(() => {
    const route = evaluator.routeOf(journey, "free");
    if (!route) return [];
    const found: { name: string; metres: number }[] = [];
    for (let row = route.low; row < route.high; row++) {
      const name = roadName(evaluator.roads, route.shard.edge[row]! >> 1);
      const metres = evaluator.metresOf(route.shard, row);
      const last = found.at(-1);
      if (last?.name === name) last.metres += metres;
      else found.push({ name, metres });
    }
    return found;
  }, [evaluator, journey]);
  return (
    <details className="pieces">
      <summary>Route in words, {steps.length} roads</summary>
      <ol>
        {steps.map(({ name, metres }, index) => (
          <li key={index}>
            {name},{" "}
            {metres < 995 ? `${Math.max(10, Math.round(metres / 10) * 10)} m` : kilometres(metres)}
          </li>
        ))}
      </ol>
    </details>
  );
}
