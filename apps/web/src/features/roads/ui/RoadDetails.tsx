import { formatCount } from "../../../domain/format";
import type { Playback } from "../../mobility/playback";
import { useView } from "../../mobility/ui/useView";
import type { Roads } from "../model";
import {
  durationText,
  kilometres,
  kindName,
  roadName,
  runLabel,
  speedText,
  windName,
} from "./labels";
import { useRoads } from "./useRoads";

type Props = {
  roads: Roads;
  playback: Playback;
  edge: number;
  onTurn: (edge: number) => void;
};

/** One direction of a piece of road, and how simulated cars use it. */
export function RoadDetails({ roads, playback, edge, onTurn }: Props) {
  const status = useRoads(roads, (view) => view.status);
  const manifest = useRoads(roads, (view) => view.manifest);
  const known = useRoads(roads, (view) => view.known);
  const run = useRoads(roads, (view) => view.run);
  const now = useRoads(roads, (view) => view.now);
  const instant = useView(playback, (view) => Math.floor(view.instant / 1000) * 1000);
  const records = roads.records;
  if (!records || !manifest) {
    return (
      <p role="status">
        {status === "failed" ? "The simulated cars could not be loaded." : "Loading the roads…"}
      </p>
    );
  }
  const segment = edge >> 1;
  const { segments, edges } = records;
  if (segment >= segments.count) return <p>This road is not part of the present data.</p>;
  const clock = roads.clock(instant);
  const use = clock !== null && known ? roads.use(edge, clock) : null;
  const metres = segments.metres[segment] ?? 0;
  const [time, back] = [edges.time[edge] ?? 0, edges.time[edge ^ 1] ?? 0];
  const limit = edges.limit[edge] ?? 0;
  const heading = headingOf(roads, edge);
  const minutes = manifest.windowMinutes;
  const outlet = manifest.comparison?.outlets.includes(edge) ?? false;
  const none =
    clock === null
      ? "No model for this day"
      : known
        ? null
        : "Unknown, because this part of the day is not loaded";
  return (
    <>
      <p className="subtitle">
        {kindName(segments.kind[segment] ?? 0)}
        {back > 0 ? "" : ", one way"}.{" "}
        {heading === null ? "One direction" : `Towards the ${windName(heading)}`}
      </p>
      {time === 0 && <p className="remark">Cars may not drive in this direction.</p>}
      {back > 0 && (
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
        <Fact label="On this piece now" none={none}>
          {use && (
            <>
              {formatCount(use.now)} simulated {use.now === 1 ? "car" : "cars"}
              <span className="fact-note">
                Including {formatCount(use.waiting)} waiting at its end
              </span>
            </>
          )}
        </Fact>
        <Fact label={`Entries in the last ${minutes} min`} none={none}>
          {use && (
            <>
              {formatCount(use.entries)}
              <span className="fact-note">
                {now?.partial
                  ? `The day began less than ${minutes} minutes ago`
                  : "Every time a car drives onto it or starts here"}
              </span>
            </>
          )}
        </Fact>
        <Fact label={`Driven in the last ${minutes} min`} none={none}>
          {use && (
            <>
              {kilometres(use.metres)}
              <span className="fact-note">Simulated vehicle-km. Waiting adds nothing</span>
            </>
          )}
        </Fact>
        {outlet && run === "limited" && (
          <Fact label={`Waiting in the last ${minutes} min`} none={none}>
            {use && (
              <>
                {durationText(use.delay)}
                <span className="fact-note">
                  Added up over all cars, because of the made-up limit at{" "}
                  {manifest.comparison?.name}
                </span>
              </>
            )}
          </Fact>
        )}
        <Fact label="Length">{kilometres(metres)}</Fact>
        <Fact label="Speed limit">
          {limit > 0 ? `${limit} km/h` : "Not mapped"}
          <span className="fact-note">OpenStreetMap, by volunteers</span>
        </Fact>
        {time > 0 && (
          <Fact label="Free drive">
            {(time / 1000).toFixed(1)} s at {speedText(metres, time)}
            <span className="fact-note">
              {limit > 0
                ? "Modelled as a share of the limit"
                : "Modelled from the kind of road, because no limit is mapped"}
              . Without waiting at junctions
            </span>
          </Fact>
        )}
        {segments.tunnel(segment) && <Fact label="Structure">Tunnel</Fact>}
        {segments.bridge(segment) && <Fact label="Structure">Bridge</Fact>}
        <Fact label="Piece">
          <code>{edges.key(edge)}</code>
          <span className="fact-note">OpenStreetMap way, and the points it runs between</span>
        </Fact>
      </dl>
      <p className="remark">
        One simulated car per record of the fictional population,{" "}
        {runLabel(run, manifest).toLowerCase()}. This is not a traffic count.
      </p>
      <p className="source">
        Derived by Swiss Atlas from{" "}
        <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, © OpenStreetMap
        contributors, as of {manifest.networkVersion}, under the ODbL.
      </p>
    </>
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

export function roadTitle(roads: Roads, edge: number): string {
  const { records } = roads;
  return records && edge >> 1 < records.segments.count ? roadName(records, edge >> 1) : "Road";
}

/** Only roads with a route on them have a shape here. The others are drawn from tiles. */
function headingOf(roads: Roads, edge: number): number | null {
  const shapes = roads.records?.segments.shapes;
  const segment = edge >> 1;
  if (!shapes || segment >= shapes.count) return null;
  const start = shapes.first[segment] ?? 0;
  const end = (shapes.first[segment + 1] ?? 1) - 1;
  const [a, b] = edge & 1 ? [end, start] : [start, end];
  const dx = (shapes.x[b] ?? 0) - (shapes.x[a] ?? 0);
  const dy = (shapes.y[b] ?? 0) - (shapes.y[a] ?? 0);
  return dx === 0 && dy === 0 ? null : Math.atan2(dx, -dy);
}
