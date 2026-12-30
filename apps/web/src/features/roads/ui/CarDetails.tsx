import { useEffect, useEffectEvent } from "react";
import type { Atlas } from "../../../domain/atlas";
import type { Playback } from "../../mobility/playback";
import { useView } from "../../mobility/ui/useView";
import { HOME } from "../../population/data/records";
import type { Person } from "../../population/engine/person";
import type { Population } from "../../population/model";
import { personTitle, purposeName, zoneName } from "../../population/ui/labels";
import { locate, type Drive, type Position } from "../engine/drive";
import { MOVING, QUEUE, type RunName } from "../engine/fleet";
import { MINUTE_MS, type PlannedDrive, type Roads } from "../model";
import { clockText, durationText, kilometres, RUN_LABEL, speedText } from "./labels";
import { useRoads } from "./useRoads";

type Props = {
  roads: Roads;
  population: Population;
  playback: Playback;
  driver: number;
  /** `null` until the file of the driver's commune is there. */
  person: Person | null;
  planned: PlannedDrive | null;
  drive: Drive | null;
  atlas: Atlas | null;
  following: boolean;
  onFollow: (on: boolean) => void;
  onShowRoute: () => void;
  onSelectPerson: (person: number) => void;
};

/** A simulated car: its driver, the drive that matters now, and the driver's day. */
export function CarDetails(props: Props) {
  const { roads, population, driver, person } = props;
  const status = useRoads(roads, (view) => view.status);
  if (status === "absent") return <p>{ABSENT}</p>;
  if (!person?.driven || !population.loaded) {
    const failed = status === "failed" || (status === "ready" && !population.expects(driver));
    return (
      <p role="status">
        {failed ? "The simulated cars could not be loaded." : "Loading the drives…"}
      </p>
    );
  }
  return <Known {...props} person={person} />;
}

export const ABSENT =
  "The simulated cars are not part of this copy of the atlas. They are built with the data on your own computer.";

export type CarNow = "none" | "before" | "driving" | "junction" | "queue" | "early" | "parked";

/** What a car does with respect to one of its drives. */
export function carNow(
  drive: Drive,
  planned: PlannedDrive,
  run: RunName,
  clock: number | null,
  position: Position,
): CarNow {
  if (clock === null) return "none";
  if (clock < drive.start) return "before";
  if (clock < drive[run].arrival) {
    return position.state === MOVING ? "driving" : position.state === QUEUE ? "queue" : "junction";
  }
  return clock < planned.arrival * MINUTE_MS ? "early" : "parked";
}

function Known(props: Props & { person: Person }) {
  const { roads, population, playback, person, planned, drive, atlas, following } = props;
  const run = useRoads(roads, (view) => view.run);
  const manifest = useRoads(roads, (view) => view.manifest);
  // Whole seconds are enough for text and keep this from rendering more often than it changes.
  const instant = useView(playback, (view) => Math.floor(view.instant / 1000) * 1000);
  const clock = roads.clock(instant);
  const stopFollowing = useEffectEvent(() => {
    props.onFollow(false);
  });
  useEffect(() => {
    if (following && clock === null) stopFollowing();
  }, [following, clock]);

  const records = population.loaded!.records;
  const all = roads.drivesOf(person) ?? [];
  const trips = person.episodes.flatMap((episode) => (episode.kind === "trip" ? [episode] : []));
  const zone = (number: number) => zoneName(records, atlas, number);
  const goTo = (moment: number) => {
    population.goToMinute(Math.floor(moment / MINUTE_MS));
  };
  if (!planned) {
    return <p>This resident does not drive on the modelled day.</p>;
  }
  const episode = trips[planned.trip]!;
  const homeward = isHome(person, planned.trip);
  const index = all.indexOf(planned);
  // The other half of the same tour: the way home, or the drive that began it.
  const counterpart = homeward
    ? all.slice(0, index).findLast(({ trip }) => trip === 0 || isHome(person, trip - 1))
    : all.slice(index + 1).find(({ trip }) => isHome(person, trip));

  return (
    <>
      <p className="subtitle">Simulated car. Neither the car nor its driver exists.</p>
      {drive ? (
        <Now
          drive={drive}
          planned={planned}
          run={run}
          clock={clock}
          from={zone(episode.from)}
          to={zone(episode.to)}
        />
      ) : (
        <p role="status">Loading the route…</p>
      )}
      <div className="trip-actions">
        <button
          type="button"
          aria-pressed={following}
          disabled={!drive || clock === null}
          onClick={() => {
            props.onFollow(!following);
          }}
        >
          Follow
        </button>
        <button type="button" disabled={!drive} onClick={props.onShowRoute}>
          Show route
        </button>
        {drive && (clock === null || clock < drive.start || clock >= drive[run].arrival) && (
          <button
            type="button"
            disabled={clock === null}
            onClick={() => {
              goTo(drive.start + MINUTE_MS);
            }}
          >
            Go to departure, {clockText(drive.start)}
          </button>
        )}
        {counterpart && (
          <button
            type="button"
            disabled={clock === null}
            onClick={() => {
              goTo(counterpart.departure * MINUTE_MS);
            }}
          >
            {homeward ? "Way there" : "Return trip"}, {clockText(counterpart.departure * MINUTE_MS)}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            props.onSelectPerson(person.person);
          }}
        >
          View resident
        </button>
      </div>
      <dl className="facts">
        <Fact label="Driver">
          <button
            type="button"
            className="link-button"
            onClick={() => {
              props.onSelectPerson(person.person);
            }}
          >
            {personTitle(person.person)}
          </button>
          <span className="fact-note">{purposeName(episode.purpose)}</span>
        </Fact>
        <Fact label="From">{zone(episode.from)}</Fact>
        <Fact label="To">
          {zone(episode.to)}
          <span className="fact-note">
            Both ends are points on streets, drawn at random. They are not addresses.
          </span>
        </Fact>
        <Fact label="Planned">
          {clockText(planned.departure * MINUTE_MS)} to {clockText(planned.arrival * MINUTE_MS)}
        </Fact>
        {drive && <Times drive={drive} planned={planned} run={run} />}
      </dl>
      <div className="plan">
        <h3>Drives of this resident</h3>
        <ol>
          {all.map((other) => {
            const trip = trips[other.trip]!;
            return (
              <li key={other.trip} aria-current={other === planned ? "step" : undefined}>
                <button
                  type="button"
                  disabled={clock === null}
                  title="Go to this time"
                  onClick={() => {
                    goTo(other.departure * MINUTE_MS);
                  }}
                >
                  <time>{clockText(other.departure * MINUTE_MS)}</time>
                  <span>
                    {zone(trip.from)} to {zone(trip.to)}
                    <span className="fact-note">{purposeName(trip.purpose)}</span>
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
      {drive && <RouteText drive={drive} />}
      <p className="source">
        Synthetic data, not a measurement: road rules {manifest?.profileVersion}, roads of
        OpenStreetMap {manifest?.networkVersion}, build {manifest?.buildId}.
      </p>
    </>
  );
}

/** Whether a trip of the day ends at home. */
function isHome(person: Person, trip: number): boolean {
  const at = person.episodes.findIndex(
    (episode) => episode.kind === "trip" && episode.trip === trip,
  );
  const after = person.episodes[at + 1];
  return after?.kind === "stay" && after.activity === HOME;
}

function Now(props: {
  drive: Drive;
  planned: PlannedDrive;
  run: RunName;
  clock: number | null;
  from: string;
  to: string;
}) {
  const { drive, planned, run, clock, from, to } = props;
  const position = locate(drive, clock ?? drive.start, run);
  const state = carNow(drive, planned, run, clock, position);
  const total = drive.metres.at(-1) ?? 0;
  const arrival = drive[run].arrival;
  const so = `${kilometres(position.metres)} of ${kilometres(total)}`;
  return (
    <>
      <p className="trip-status" data-testid="car-now" data-state={state}>
        {
          {
            none: "The model has no drives for this day.",
            before: `Parked in ${from}. Leaves at ${clockText(drive.start)}`,
            driving: `Driving, ${so}`,
            junction: `Waiting at a junction, ${so}`,
            queue: `Waiting in a jam, ${so}`,
            early: `Arrived at ${clockText(arrival)}. Waits in ${to} until ${clockText(planned.arrival * MINUTE_MS)}, as planned`,
            parked: `Parked in ${to} since ${clockText(arrival)}`,
          }[state]
        }
      </p>
      <progress
        max={1}
        value={state === "none" || total === 0 ? 0 : position.metres / total}
        aria-label="Share of the drive"
      />
    </>
  );
}

function Times({ drive, planned, run }: { drive: Drive; planned: PlannedDrive; run: RunName }) {
  const total = drive.metres.at(-1) ?? 0;
  const { arrival } = drive[run];
  const lost = drive.jams.arrival - drive.free.arrival;
  const late = arrival - planned.arrival * MINUTE_MS;
  return (
    <>
      <Fact label={`Drive, ${RUN_LABEL[run].toLowerCase()}`}>
        {clockText(drive.start, true)} to {clockText(arrival, true)}
        <span className="fact-note">
          {durationText(arrival - drive.start)} for {kilometres(total)}, so{" "}
          {speedText(total, arrival - drive.start)} on average, modelled
        </span>
        {late >= MINUTE_MS && (
          <span className="fact-note">{durationText(late)} later than planned</span>
        )}
      </Fact>
      <Fact label="Lost in jams">
        <span data-testid="extra-time">{lost < 1000 ? "Nothing" : durationText(lost)}</span>
        <span className="fact-note">
          On free roads the same drive ends at {clockText(drive.free.arrival, true)}
        </span>
      </Fact>
    </>
  );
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
function RouteText({ drive: { steps } }: { drive: Drive }) {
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
