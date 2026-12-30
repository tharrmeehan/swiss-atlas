import { useEffect, useEffectEvent, useMemo } from "react";
import type { Atlas } from "../../../domain/atlas";
import { WALK_STATUSES } from "../../../domain/contracts";
import { formatCount } from "../../../domain/format";
import type { Playback } from "../../mobility/playback";
import { useView } from "../../mobility/ui/useView";
import type { Person } from "../../population/engine/person";
import type { Population } from "../../population/model";
import { minuteText } from "../../population/ui/labels";
import { usePopulation } from "../../population/ui/usePopulation";
import type { Walk, WalkEvaluator } from "../engine/walks";
import type { Walks } from "../model";
import { formatDistance, formatPace, STATUS_TEXT } from "./labels";
import { useWalks } from "./useWalks";

type Props = {
  walks: Walks;
  population: Population;
  playback: Playback;
  person: Person;
  atlas: Atlas | null;
  following: boolean;
  onFollow: (on: boolean) => void;
  onShowWay: (walk: Walk) => void;
  onAnother: () => void;
};

/** Where a fictional resident walks, or why nothing is known about it. */
export function WalkSection(props: Props) {
  const { walks, population, person, atlas } = props;
  const status = useWalks(walks, (view) => view.status);
  const manifest = useWalks(walks, (view) => view.manifest);
  // Walks are only known for the sample on the map.
  const row = person.sampled;
  const region = manifest && row !== null ? walks.homeRegion(row) : null;
  const state = useWalks(walks, (view) => (region ? view.regions[region.number] : undefined));
  const evaluator = state === "ready" && row !== null ? walks.evaluatorOf(row) : null;
  const name = (number: number) => atlas?.get(`municipality:${number}`)?.name ?? "";

  if (status === "failed" || state === "failed") {
    return (
      <Section>
        <p role="alert">
          The walks could not be loaded.{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              walks.retry();
            }}
          >
            Load again
          </button>
        </p>
      </Section>
    );
  }
  if (row === null) {
    return (
      <Section>
        <p>
          Ways on foot are only modelled for the sample on the map, one household in fifty. This
          household is not part of it.
        </p>
      </Section>
    );
  }
  if (!manifest || (region && !evaluator)) {
    return (
      <Section>
        <p role="status">Loading walks…</p>
      </Section>
    );
  }
  if (!evaluator) {
    return (
      <Section>
        <p>
          No walking routes here. They exist for residents of{" "}
          {list(manifest.regions.map(({ number }) => name(number)))}.
        </p>
        <Another population={population} onAnother={props.onAnother} />
      </Section>
    );
  }
  return <Known {...props} evaluator={evaluator} row={row} />;
}

function Section({ children }: { children: React.ReactNode }) {
  return (
    <section className="walk" aria-label="On foot">
      <h3>On foot</h3>
      {children}
    </section>
  );
}

function Another({ population, onAnother }: Pick<Props, "population" | "onAnother">) {
  const modelled = usePopulation(population, (view) => view.day?.modelled ?? false);
  return (
    <button type="button" className="text-button" disabled={!modelled} onClick={onAnother}>
      Random walker
    </button>
  );
}

function Known(props: Props & { evaluator: WalkEvaluator; row: number }) {
  const { evaluator, row, population, playback, person, following, walks } = props;
  // Whole seconds are enough for text and keep this from rendering more often than it changes.
  const instant = useView(playback, (view) => Math.floor(view.instant / 1000) * 1000);
  const minute = population.minuteAt(instant);
  const all = useMemo(() => evaluator.walksOf(row), [evaluator, row]);
  const firstTrip = population.loaded?.records.person.firstTrip[row] ?? 0;
  const without = useMemo(
    () => unrouted(evaluator, person, firstTrip),
    [evaluator, person, firstTrip],
  );
  const here = walks.whereabouts(row, instant);
  const walking = here.state === "walking";
  const located = here.state !== "unknown";
  const stopFollowing = useEffectEvent(() => {
    props.onFollow(false);
  });
  // There is nobody to follow where the place is unknown. At the end of a walk, following waits.
  useEffect(() => {
    if (following && !located) stopFollowing();
  }, [following, located]);

  const shown = here.state === "walking" ? here.walk : nearestWalk(all, minute);
  if (!shown) {
    return (
      <Section>
        <p>
          {without.length === 0
            ? "The plan has no trip inside the commune."
            : "No trip of this plan has a walking route."}
        </p>
        <Unrouted reasons={without} />
        <Another population={population} onAnother={props.onAnother} />
      </Section>
    );
  }
  const minutes = shown.arrival - shown.departure;
  const ahead = minute !== null && minute < shown.departure;
  const share = here.state === "walking" ? here.share : ahead || minute === null ? 0 : 1;
  return (
    <Section>
      <p className="walk-status" data-testid="walk-now" data-state={here.state}>
        {minute === null
          ? "The model has no plan for this day."
          : here.state === "walking"
            ? `Walking, ${formatDistance(share * shown.metres)} of ${formatDistance(shown.metres)}`
            : `${ahead ? "Next walk" : "Last walk"} at ${minuteText(shown.departure)}. ${
                !located
                  ? "Present place unknown"
                  : ahead
                    ? "Waiting at one end of a walk"
                    : "Still where it ended"
              }`}
      </p>
      <progress max={1} value={share} aria-label="Share of the walk" />
      <div className="trip-actions">
        {walking || following ? (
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
            disabled={minute === null}
            onClick={() => {
              population.goToMinute(shown.departure);
            }}
          >
            Go to departure, {minuteText(shown.departure)}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            props.onShowWay(shown);
          }}
        >
          Show way
        </button>
      </div>
      <dl className="facts">
        <div>
          <dt>Way</dt>
          <dd>
            {formatDistance(shown.metres)}
            <span className="fact-note">{composition(evaluator, shown, walks)}</span>
          </dd>
        </div>
        <div>
          <dt>Planned</dt>
          <dd>
            {minuteText(shown.departure)} to {minuteText(shown.arrival)}
            <span className="fact-note">
              {minutes} min, so {formatPace(shown.metres, minutes)} on average
            </span>
          </dd>
        </div>
        <div>
          <dt>Position</dt>
          <dd>
            Synthetic, estimated
            <span className="fact-note">
              Both ends are street junctions drawn at random. They are not addresses.
            </span>
          </dd>
        </div>
      </dl>
      <Unrouted reasons={without} />
      <Pieces evaluator={evaluator} walk={shown} walks={walks} />
      <Another population={population} onAnother={props.onAnother} />
    </Section>
  );
}

function Unrouted({ reasons }: { reasons: readonly [string, number][] }) {
  if (reasons.length === 0) return null;
  const total = reasons.reduce((sum, [, count]) => sum + count, 0);
  return (
    <p className="fact-note">
      {total} other {total === 1 ? "trip" : "trips"} inside the commune without a route:{" "}
      {reasons.map(([reason, count]) => `${count} ${reason}`).join(", ")}.
    </p>
  );
}

type PiecesProps = { evaluator: WalkEvaluator; walk: Walk; walks: Walks };

/** What the way is made of, for whoever wants to check it against the source. */
function Pieces({ evaluator, walk, walks }: PiecesProps) {
  const manifest = useWalks(walks, (view) => view.manifest);
  const lines = linesOf(evaluator, walk);
  return (
    <details className="pieces">
      <summary>{formatCount(lines.length)} street pieces</summary>
      <p className="fact-note">
        swissTLM3D {manifest?.networkVersion}, walking rules {manifest?.profileVersion}. Each piece
        begins where the one before ends.
      </p>
      <ol>
        {lines.map((line, index) => (
          <li key={index}>
            {manifest?.kinds[evaluator.region.lines.kind[line] ?? 0]}{" "}
            <code>{evaluator.region.lines.id(line)}</code>
          </li>
        ))}
      </ol>
    </details>
  );
}

function linesOf({ region }: WalkEvaluator, { walk }: Walk): number[] {
  const way = region.walks.way[walk] ?? 0;
  const lines = Array.from(
    region.ways.line.subarray(region.ways.first[way], region.ways.first[way + 1]),
  );
  return region.walks.backwards[walk] === 1 ? lines.reverse() : lines;
}

const OFF_STREET = new Set(["track", "path"]);

function composition(evaluator: WalkEvaluator, walk: Walk, walks: Walks): string {
  const kinds = walks.view().manifest?.kinds ?? [];
  let total = 0;
  let paths = 0;
  for (const line of linesOf(evaluator, walk)) {
    const length = evaluator.region.lines.length(line);
    total += length;
    if (OFF_STREET.has(kinds[evaluator.region.lines.kind[line] ?? 0] ?? "")) paths += length;
  }
  const share = Math.round((paths / total) * 100);
  return `Shortest way with a preference for small streets. ${share}% on paths and tracks`;
}

/** The next walk of the day, or the last one. */
function nearestWalk(all: readonly Walk[], minute: number | null): Walk | undefined {
  return all.find(({ departure }) => minute === null || departure > minute) ?? all.at(-1);
}

function unrouted(
  evaluator: WalkEvaluator,
  { episodes }: Person,
  firstTrip: number,
): [string, number][] {
  const counts = new Map<string, number>();
  for (const episode of episodes) {
    if (episode.kind !== "trip") continue;
    const local = evaluator.localTrip(firstTrip + episode.trip);
    if (local === null || local.walk >= 0) continue;
    const reason = STATUS_TEXT[WALK_STATUSES[local.status] ?? "no_place"];
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts];
}

const list = (names: readonly string[]) => names.join(", ").replace(/, ([^,]*)$/, " and $1");
