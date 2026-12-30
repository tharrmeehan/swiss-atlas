import { useEffect, useEffectEvent, useMemo } from "react";
import type { Atlas } from "../../../domain/atlas";
import type { Catalog, Entity } from "../../../domain/contracts";
import { formatDate } from "../../../domain/format";
import { progressAt, type Journey, type Progress, type StopCall } from "../engine/journey";
import type { Encoding } from "../encoding";
import type { ServiceCalendar } from "../engine/time";
import type { Playback, TripRef } from "../playback";
import { clockTime, MODE_NAME, routeLabel } from "./labels";
import { LineBadge } from "./LineBadge";
import { LineColorFacts } from "./LineColorFacts";
import { useView } from "./useView";

type Props = {
  playback: Playback;
  trip: TripRef;
  journey: Journey;
  atlas: Atlas | null;
  catalog: Catalog | null;
  encoding: Encoding;
  following: boolean;
  onFollow: (on: boolean) => void;
  onShowRoute: () => void;
  onSelect: (entity: Entity) => void;
  onTestCancellation?: () => void;
};

export function tripTitle(journey: Journey, trip: TripRef): string {
  return `${routeLabel(journey.route, trip.mode)} ${journey.headsign || journey.destination.name}`;
}

export function TripDetails(props: Props) {
  const { playback, trip, journey, atlas, catalog, encoding, following } = props;
  const calendar = useView(playback, (view) => view.calendar);
  const manifest = useView(playback, (view) => view.manifest);
  // Whole seconds are enough for text and keep this from rendering more often than it changes.
  const instant = useView(playback, (view) => Math.floor(view.instant / 1000) * 1000);
  const timetable = playback.timetable(trip.mode);
  const progress = timetable && calendar ? progressAt(timetable, calendar, journey, instant) : null;
  const running = progress?.state === "moving" || progress?.state === "standing";
  const stopFollowing = useEffectEvent(() => {
    props.onFollow(false);
  });
  // There is nothing to follow after the last stop, or when somebody seeks to another time.
  useEffect(() => {
    if (following && !running) stopFollowing();
  }, [following, running]);
  if (!calendar || !manifest || !progress) return null;

  const { calls, route, origin, destination } = journey;
  const current = "call" in progress ? progress : null;
  const located =
    current !== null && !route.onRequest && (current.state === "standing" || current.call.mapped);
  // A trip after midnight on the last day belongs to the timetable but lies behind its last moment.
  const reachable = origin.departure >= calendar.start && origin.departure < calendar.end;
  // The last stop has no way ahead and always counts as mapped.
  const mapped = calls.filter((call) => call.mapped).length - 1;
  const mode = manifest.modes.find((candidate) => candidate.mode === trip.mode);
  const paths = catalog?.datasets.filter((set) => mode?.pathDatasetIds.includes(set.id)) ?? [];
  const dataset = catalog?.datasets.find((set) => set.id === manifest.datasetId);

  const line = encoding.lines?.line(route.id);
  const paint = encoding.paint(route, trip.mode);

  return (
    <>
      <p className="subtitle">
        <LineBadge paint={paint}>{routeLabel(route, trip.mode)}</LineBadge>{" "}
        {[
          MODE_NAME[trip.mode].one,
          journey.agency,
          journey.number !== null && `No. ${journey.number}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <p className="trip-status" data-state={progress.state}>
        {statusText(progress, journey, calendar)}
      </p>
      <progress
        max={1}
        value={shareOfTime(progress, origin.departure, destination.arrival, instant)}
        aria-label="Share of the scheduled journey time"
      />
      <div className="trip-actions">
        {running ? (
          <button
            type="button"
            aria-pressed={following}
            disabled={!located && !following}
            onClick={() => {
              props.onFollow(!following);
            }}
          >
            Follow
          </button>
        ) : (
          <button
            type="button"
            disabled={!reachable}
            onClick={() => {
              playback.seek(origin.departure);
            }}
          >
            Go to departure, {clockTime(calendar, origin.departure)}
          </button>
        )}
        <button type="button" onClick={props.onShowRoute}>
          Show route
        </button>
        {props.onTestCancellation && (
          <button type="button" onClick={props.onTestCancellation}>
            Cancel in Scenario Lab
          </button>
        )}
      </div>
      {playback.isCanceled(trip.mode, trip.trip, trip.day) && (
        <p className="remark">
          Canceled in the active hypothetical scenario; hidden from playback in Scenario view.
        </p>
      )}
      {route.onRequest && (
        <p className="remark">
          This service runs only when somebody books it, so it is not drawn as a vehicle.
        </p>
      )}
      {!route.onRequest && mapped < calls.length - 1 && (
        <p className="remark">
          {mapped <= 0
            ? "No path is known for this journey, so it is not drawn on the map."
            : "No path is known for part of this journey, for example abroad. The vehicle is hidden there."}
        </p>
      )}
      <dl className="facts">
        {current && (
          <Fact label="Next stop" note={`Scheduled ${clockTime(calendar, current.next.arrival)}`}>
            {current.next.name}
          </Fact>
        )}
        <Fact label="From" note={`Departs ${clockTime(calendar, origin.departure)}`}>
          {origin.name}
        </Fact>
        <Fact label="To" note={`Arrives ${clockTime(calendar, destination.arrival)}`}>
          {destination.name}
        </Fact>
        {line && (
          <div>
            <dt>Line colour</dt>
            <LineColorFacts line={line} paint={paint} catalog={catalog} />
          </div>
        )}
        <Fact label="Service day">{formatDate(journey.serviceDate)}</Fact>
        <Fact label="Position" note="Calculated at even speed between stops, not measured">
          Estimated
        </Fact>
      </dl>
      <StopList {...{ calls, progress, calendar, atlas, onSelect: props.onSelect }} />
      <p className="source">
        Planned times:{" "}
        {dataset ? <a href={dataset.sourceUrl}>{dataset.title}</a> : "official timetable"},
        opentransportdata.swiss, edition {manifest.feedVersion}. Path derived by Swiss Atlas from{" "}
        {paths.map(({ id, title, sourceUrl }, index) => (
          <span key={id}>
            {index > 0 && " and "}
            <a href={sourceUrl}>{title}</a>
          </span>
        ))}
        . {mode?.pathMethod}
      </p>
    </>
  );
}

function Fact(props: { label: string; note?: string; children: string }) {
  return (
    <div>
      <dt>{props.label}</dt>
      <dd>
        {props.children}
        {props.note !== undefined && <span className="fact-note">{props.note}</span>}
      </dd>
    </div>
  );
}

function statusText(progress: Progress, journey: Journey, calendar: ServiceCalendar): string {
  const time = (instant: number) => clockTime(calendar, instant);
  switch (progress.state) {
    case "before":
      return `Has not started. Departs ${journey.origin.name} at ${time(journey.origin.departure)}.`;
    case "finished":
      return `Completed. Arrived at ${journey.destination.name} at ${time(journey.destination.arrival)}.`;
    case "standing":
      return `Standing at ${progress.call.name} until ${time(progress.call.departure)}`;
    case "moving":
      return `Between ${progress.call.name} and ${progress.next.name}`;
  }
}

function shareOfTime(progress: Progress, start: number, end: number, instant: number): number {
  if (progress.state === "before") return 0;
  if (progress.state === "finished" || end <= start) return 1;
  return Math.min(1, Math.max(0, (instant - start) / (end - start)));
}

function restriction(call: StopCall): string | undefined {
  if (!call.boarding && !call.alighting) return "No passengers";
  if (!call.boarding) return "No boarding";
  return call.alighting ? undefined : "No alighting";
}

type StopListProps = {
  calls: StopCall[];
  progress: Progress;
  calendar: ServiceCalendar;
  atlas: Atlas | null;
  onSelect: (entity: Entity) => void;
};

function StopList({ calls, progress, calendar, atlas, onSelect }: StopListProps) {
  const stations = useMemo(
    () => calls.map((call) => atlas?.get(`station:${call.number}`)),
    [calls, atlas],
  );
  const at =
    "index" in progress ? progress.index : progress.state === "finished" ? calls.length : -1;
  return (
    <details className="stop-list" open={calls.length <= 12}>
      <summary>All {calls.length} stops</summary>
      <ol>
        {calls.map((call, index) => {
          const station = stations[index];
          const state =
            index < at || (index === at && progress.state === "moving")
              ? "passed"
              : index === at
                ? "here"
                : "ahead";
          return (
            <li key={index} data-state={state} aria-current={state === "here" ? "step" : undefined}>
              <time>
                {clockTime(calendar, index === 0 ? call.departure : call.arrival)}
                {index > 0 && call.departure > call.arrival && (
                  <span className="fact-note">{clockTime(calendar, call.departure)}</span>
                )}
              </time>
              {station ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    onSelect(station);
                  }}
                >
                  {call.name}
                </button>
              ) : (
                <span>{call.name}</span>
              )}
              {restriction(call) !== undefined && (
                <span className="fact-note">{restriction(call)}</span>
              )}
              {call.platform && <span className="board-platform">{call.platform}</span>}
            </li>
          );
        })}
      </ol>
    </details>
  );
}
