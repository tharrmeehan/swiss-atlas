import { formatCount } from "../../../domain/format";
import type { Playback } from "../../mobility/playback";
import { useView } from "../../mobility/ui/useView";
import type { Person } from "../../population/engine/person";
import type { Roads } from "../model";
import { carNow } from "./CarDetails";
import { clockText, kilometres, runLabel, statusText } from "./labels";
import { useRoads } from "./useRoads";

type Props = {
  roads: Roads;
  playback: Playback;
  person: Person;
  onShowCar: (car: number) => void;
};

/** Which trips of a fictional resident are driven, and why the others are not. */
export function DriveSection({ roads, playback, person, onShowCar }: Props) {
  const status = useRoads(roads, (view) => view.status);
  const run = useRoads(roads, (view) => view.run);
  const manifest = useRoads(roads, (view) => view.manifest);
  useRoads(roads, (view) => view.files);
  const instant = useView(playback, (view) => Math.floor(view.instant / 1000) * 1000);
  const { evaluator } = roads;
  if (status === "failed") {
    return (
      <Section>
        <p role="alert">
          The drives could not be loaded.{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              roads.retry();
            }}
          >
            Load again
          </button>
        </p>
      </Section>
    );
  }
  if (!evaluator) {
    return (
      <Section>
        <p role="status">Loading drives…</p>
      </Section>
    );
  }
  const trips = person.episodes.flatMap((episode) => {
    const outcome = episode.kind === "trip" ? roads.tripOf(episode.trip) : null;
    return outcome ? [{ ...outcome, start: episode.start }] : [];
  });
  const driven = trips.filter(({ journey }) => journey >= 0);
  const reasons = new Map<string, number>();
  for (const { status: code, journey } of trips) {
    if (journey < 0) reasons.set(statusText(code), (reasons.get(statusText(code)) ?? 0) + 1);
  }
  const others = reasons.size > 0 && (
    <p className="fact-note">
      Not by car: {[...reasons].map(([reason, count]) => `${count} × ${reason}`).join("; ")}.
    </p>
  );
  const car = roads.carOf(person.person);
  if (car === null) {
    return (
      <Section>
        <p>{trips.length === 0 ? "The plan has no trips." : "No trip of this plan is driven."}</p>
        {others}
      </Section>
    );
  }
  const { journeys } = evaluator.roads;
  const clock = roads.clock(instant);
  const now =
    driven.find(({ journey }) => clock === null || clock < (journeys.planned[journey] ?? 0)) ??
    driven.at(-1);
  if (!now) return null;
  const { journey } = now;
  const arrival = evaluator.arrival(journey, run);
  const position = clock === null ? null : roads.locate(journey, clock);
  const state = carNow(evaluator.roads, journey, clock, arrival, position);
  const metres = journeys.metres[journey] ?? 0;
  const departure = journeys.departure[journey] ?? 0;
  return (
    <Section>
      <p className="walk-status" data-testid="drive-now" data-state={state}>
        {state === "none"
          ? "The model has no drives for this day."
          : state === "before"
            ? `Next drive at ${clockText(departure)}, ${kilometres(metres)}`
            : state === "early"
              ? `Arrived at ${clockText(arrival)}, before the plan. Waits at the destination`
              : state === "parked"
                ? `Last drive ended at ${clockText(arrival)}`
                : state === "unknown"
                  ? "On the road. The route is not loaded"
                  : `Driving, ${kilometres(position?.metres ?? 0)} of ${kilometres(metres)}`}
      </p>
      <div className="trip-actions">
        <button
          type="button"
          onClick={() => {
            onShowCar(car);
          }}
        >
          Show {roads.title(car).toLowerCase()}
        </button>
      </div>
      {run === "limited" && (
        <p className="fact-note" data-testid="drive-run">
          {runLabel(run, manifest)}, a made-up one. Choose the run under Roads.
        </p>
      )}
      <p className="fact-note">
        {formatCount(driven.length)} of {formatCount(trips.length)} trips by simulated car, at the
        times of the plan below. A drive ends early; the rest of the trip is waiting at the
        destination.
      </p>
      {others}
    </Section>
  );
}

function Section({ children }: { children: React.ReactNode }) {
  return (
    <section className="walk" aria-label="By car">
      <h3>By car</h3>
      {children}
    </section>
  );
}
