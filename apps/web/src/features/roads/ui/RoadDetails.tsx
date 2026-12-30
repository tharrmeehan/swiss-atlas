import { useEffect, useState } from "react";
import type { RoadStation } from "../../../domain/contracts";
import { formatCount } from "../../../domain/format";
import type { Playback } from "../../mobility/playback";
import { useView } from "../../mobility/ui/useView";
import { kindName } from "../data/names";
import type { RoadFacts } from "../engine/host";
import { hourOf, MINUTE_MS, type Roads } from "../model";
import { clockText, durationText, kilometres, percent, speedText, windName } from "./labels";
import { useRoads } from "./useRoads";

type Props = {
  roads: Roads;
  playback: Playback;
  edge: number;
  onTurn: (edge: number) => void;
};

/** What the worker knows about a road at the minute shown. */
function useRoad(roads: Roads, edge: number, clock: number | null): RoadFacts | null {
  const status = useRoads(roads, (view) => view.status);
  const known = useRoads(roads, (view) => view.known);
  const [facts, setFacts] = useState<{ edge: number; facts: RoadFacts | null } | null>(null);
  useEffect(() => {
    let wanted = true;
    if (status === "ready") {
      roads.road(edge, clock).then(
        (found) => {
          if (wanted) setFacts({ edge, facts: found });
        },
        (error: unknown) => {
          console.error(error);
        },
      );
    }
    return () => {
      wanted = false;
    };
  }, [roads, status, known, edge, clock]);
  return facts?.edge === edge ? facts.facts : null;
}

export function RoadTitle({ roads, edge }: { roads: Roads; edge: number }) {
  return useRoad(roads, edge, null)?.name ?? "Road";
}

/** One direction of a piece of road, and how simulated cars use it. */
export function RoadDetails({ roads, playback, edge, onTurn }: Props) {
  const status = useRoads(roads, (view) => view.status);
  const manifest = useRoads(roads, (view) => view.manifest);
  const run = useRoads(roads, (view) => view.run);
  const minute = useView(playback, (view) => Math.floor(view.instant / MINUTE_MS) * MINUTE_MS);
  const clock = roads.clock(minute);
  const road = useRoad(roads, edge, clock);
  if (!road || !manifest) {
    return (
      <p role="status">
        {status === "failed" ? "The simulated cars could not be loaded." : "Loading the road…"}
      </p>
    );
  }
  const hour = clock === null ? null : hourOf(clock);
  const none =
    clock === null
      ? "No model for this day"
      : road.cars === null
        ? "Unknown, because this hour is not loaded"
        : null;
  const station = manifest.stations.find(({ edges }) => edges.includes(edge));
  const load = road.capacity > 0 ? (road.cars ?? 0) / road.capacity : 0;
  return (
    <>
      <p className="subtitle">
        {kindName(road.kind)}
        {road.timeBack > 0 ? "" : ", one way"}.{" "}
        {road.heading === null ? "One direction" : `Towards the ${windName(road.heading)}`}
      </p>
      {road.time === 0 && <p className="remark">Cars may not drive in this direction.</p>}
      {road.timeBack > 0 && (
        <div className="trip-actions">
          <button
            type="button"
            onClick={() => {
              onTurn(edge ^ 1);
            }}
          >
            Show the other direction
          </button>
        </div>
      )}
      <dl className="facts" data-testid="road-use">
        <Fact
          label={
            hour === null
              ? "Cars per hour"
              : `Cars from ${clockText(hour * 60 * MINUTE_MS)} to ${clockText((hour + 1) * 60 * MINUTE_MS)}`
          }
          none={none}
        >
          {formatCount(road.cars ?? 0)}
          {road.capacity > 0 && (
            <span className="fact-note">
              {percent(load)} of the {formatCount(road.capacity)} its lanes can let through, a
              planning value
            </span>
          )}
        </Fact>
        <Fact label="Average wait at its end now" none={clock === null ? none : null}>
          {run === "free"
            ? "None on free roads"
            : road.wait < 1000
              ? "None"
              : durationText(road.wait)}
          <span className="fact-note">Behind other cars, without the usual wait at junctions</span>
        </Fact>
        <Fact label="Length">{kilometres(road.metres)}</Fact>
        <Fact label="Speed limit">
          {road.limit > 0 ? `${road.limit} km/h` : "Not mapped"}
          <span className="fact-note">OpenStreetMap, by volunteers</span>
        </Fact>
        {road.time > 0 && (
          <Fact label="Free drive">
            {(road.time / 1000).toFixed(1)} s at {speedText(road.metres, road.time)}
            <span className="fact-note">
              {road.limit > 0
                ? "Modelled as a share of the limit"
                : "Modelled from the kind of road, because no limit is mapped"}
            </span>
          </Fact>
        )}
        {road.tunnel && <Fact label="Structure">Tunnel</Fact>}
        {road.bridge && <Fact label="Structure">Bridge</Fact>}
        <Fact label="Piece">
          <code>{road.key}</code>
          <span className="fact-note">OpenStreetMap way, and the points it runs between</span>
        </Fact>
      </dl>
      {station && <Counted station={station} />}
      <p className="remark">
        One simulated car for each car, but only of residents: no lorries, foreign cars or through
        traffic. This is not a traffic count.
      </p>
      <p className="source">
        Derived by Swiss Atlas from{" "}
        <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, © OpenStreetMap
        contributors, as of {manifest.networkVersion}, under the ODbL.
      </p>
    </>
  );
}

/** The model beside what was really counted here. */
function Counted({ station }: { station: RoadStation }) {
  return (
    <div className="plan" data-testid="station">
      <h3>Counting station {station.name}</h3>
      <dl className="facts">
        <Fact label="Counted on a weekday, 2025">
          {formatCount(station.counted)} cars
          <span className="fact-note">
            Federal Roads Office, both directions, without the share of lorries
          </span>
        </Fact>
        <Fact label="Simulated on the same road">
          {formatCount(station.modelled)} cars
          <span className="fact-note">
            {percent(station.modelled / station.counted)} of the count
          </span>
        </Fact>
      </dl>
    </div>
  );
}

function Fact(props: { label: string; none?: string | null; children?: React.ReactNode }) {
  return (
    <div>
      <dt>{props.label}</dt>
      <dd>{props.none ?? props.children}</dd>
    </div>
  );
}
