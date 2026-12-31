import { useEffect, type RefObject } from "react";
import type { ImpactController } from "../../../app/useImpact";
import { formatCount } from "../../../domain/format";
import { InspectorPanel } from "../../inspector/Inspector";
import type { Encoding } from "../../mobility/encoding";
import { ItineraryBlock } from "../../scenarios/ui/RiderDetails";
import { formatHHMM, type TransitItinerary } from "../../scenarios/engine/transit";
import { cellOf, changeOf, summarizeAccess, type Change } from "../engine/access";
import type { Outcome, PairedTrip, Place, ReachData } from "../engine/dataset";
import { summarizeFootprint, type Gap, type LedgerLeg, type LedgerTrip } from "../engine/footprint";
import { NEVER } from "../engine/reach";
import { delayOf, select, SMALL_COHORT, summarizeTravelers } from "../engine/travelers";
import { kilograms, kilometres, minutes, plural, signed } from "./format";

type Props = {
  impact: ImpactController;
  encoding: Encoding;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  onShowWay: () => void;
  /** Opens the itineraries that Scenario Lab compared. Missing for invented trips. */
  onShowRider: ((demandId: string) => void) | undefined;
  personName: (person: string) => string;
};

/** How many entries a list shows. The number of all of them is always given. */
const LIMIT = 40;

export function ImpactInspector(props: Props) {
  const { impact, headingRef, onClose } = props;
  const { announced, origins, originId, evidence, destinationId, demandId, reach } = impact;
  useEffect(() => {
    if (announced > 0) headingRef.current?.focus({ preventScroll: true });
  }, [announced, headingRef]);

  const origin = origins.find(({ id }) => id === originId);
  if (!origin) return null;
  const destination =
    reach.state === "ready"
      ? reach.data.destinations.find(({ id }) => id === destinationId)
      : undefined;
  const trip = impact.trips.find((item) => item.demandId === demandId);
  const title = destination
    ? `${origin.name} → ${destination.name}`
    : trip
      ? props.personName(trip.person)
      : origin.name;
  return (
    <InspectorPanel
      label="Regional impact details"
      title={title}
      headingRef={headingRef}
      onClose={onClose}
    >
      {(evidence || destination || trip) && (
        <button type="button" className="text-button" onClick={impact.back}>
          ← Back
        </button>
      )}
      {impact.view === "reach" ? (
        reach.state !== "ready" ? (
          <p role="status">
            {reach.state === "loading" ? "Searching…" : "The reachable stations are not available."}
          </p>
        ) : destination ? (
          <WayEvidence {...props} reach={reach.data} origin={origin} destination={destination} />
        ) : (
          <ReachDetails {...props} reach={reach.data} origin={origin} />
        )
      ) : trip ? (
        <TripEvidence {...props} trip={trip} />
      ) : impact.view === "travelers" ? (
        <TravelerDetails {...props} origin={origin} />
      ) : (
        <FootprintDetails {...props} origin={origin} />
      )}
    </InspectorPanel>
  );
}

type Fact = readonly [label: string, value: string, note?: string | undefined];

/** For entries that are only there at times, whose type would otherwise be lost. */
const fact = (...entry: Fact): readonly Fact[] => [entry];

function Facts({ facts }: { facts: readonly Fact[] }) {
  return (
    <dl className="facts">
      {facts.map(([label, value, note]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            {value}
            {note !== undefined && <span className="fact-note">{note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function EvidenceButton({ impact }: { impact: ImpactController }) {
  return (
    <div className="trip-actions">
      <button type="button" onClick={impact.showEvidence}>
        Show evidence
      </button>
    </div>
  );
}

const orMissing = (value: number | undefined, text: (value: number) => string) =>
  value === undefined ? "Not available" : text(value);

const CHANGE_TITLE: Record<Exclude<Change, "outside">, string> = {
  lost: "No longer in reach",
  gained: "Newly in reach",
  unknown: "Not known in at least one run",
  retained: "In reach in both runs",
};

function ReachDetails({ impact, reach, origin }: Props & { reach: ReachData; origin: Place }) {
  const { budget, departure, evidence, kind } = impact;
  const row = reach.origins.findIndex(({ id }) => id === origin.id);
  const summary = summarizeAccess(reach, row, budget);
  const groups: Record<Exclude<Change, "outside">, { place: Place; after: number }[]> = {
    lost: [],
    gained: [],
    unknown: [],
    retained: [],
  };
  if (evidence) {
    reach.destinations.forEach((place, column) => {
      if (place.id === origin.id) return;
      const cell = cellOf(reach, row, column);
      const change = changeOf(reach, cell, budget);
      if (change !== "outside")
        groups[change].push({ place, after: reach.after.seconds[cell] ?? NEVER });
    });
  }
  return (
    <>
      <p className="subtitle">
        {kind === "pilot" ? "Access from this station" : "Invented origin"} · {budget} minutes from{" "}
        {departure?.time}
      </p>
      <Facts
        facts={[
          ["Before", orMissing(summary.before, formatCount)],
          ["After", orMissing(summary.after, formatCount)],
          [
            "Difference",
            orMissing(summary.change, (value) => signed(value)),
            `${summary.lost} lost, ${summary.gained} gained, ${summary.retained} kept`,
          ],
          [
            "Compared",
            `${formatCount(summary.comparable)} of ${formatCount(summary.eligible)}`,
            `${kind === "pilot" ? "Station areas" : "Destinations"} known in both runs. ${formatCount(summary.outside)} are out of reach in both, ${formatCount(summary.unknown)} unknown.`,
          ],
        ]}
      />
      {!evidence ? (
        <EvidenceButton impact={impact} />
      ) : (
        (["lost", "gained", "unknown", "retained"] as const).map((change) => {
          const found = groups[change];
          if (found.length === 0) return null;
          return (
            <div className="related" key={change}>
              <h3>
                {CHANGE_TITLE[change]} ({found.length})
              </h3>
              <ul>
                {[...found]
                  .sort((a, b) => a.place.name.localeCompare(b.place.name, "de-CH"))
                  .slice(0, LIMIT)
                  .map(({ place, after }) => (
                    <li key={place.id}>
                      <button
                        type="button"
                        onClick={() => {
                          impact.selectDestination(place.id);
                        }}
                      >
                        <span>{place.name}</span>
                        <span className="related-value">
                          {after === NEVER ? "no arrival" : `now ${duration(after)}`}
                        </span>
                      </button>
                    </li>
                  ))}
              </ul>
              {found.length > LIMIT && (
                <p className="fact-note">The first {LIMIT} are listed, all are on the map.</p>
              )}
            </div>
          );
        })
      )}
    </>
  );
}

/** Whole minutes, and the seconds where they decide about a budget. */
const duration = (seconds: number): string =>
  seconds % 60 === 0
    ? `${formatCount(seconds / 60)} min`
    : `${formatCount(Math.floor(seconds / 60))} min ${seconds % 60} s`;

function WayEvidence(props: Props & { reach: ReachData; origin: Place; destination: Place }) {
  const { impact, encoding, reach, origin, destination, onShowWay } = props;
  const { budget, path, kind, edits, experiment } = impact;
  const cell = cellOf(
    reach,
    reach.origins.findIndex(({ id }) => id === origin.id),
    reach.destinations.findIndex(({ id }) => id === destination.id),
  );
  const change = changeOf(reach, cell, budget);
  const [before, after] = [reach.before, reach.after].map((table) => ({
    seconds: table.seconds[cell] ?? NEVER,
    proven: table.proven[cell] ?? 0,
  })) as [Side, Side];
  const ways = path?.state === "ready" ? path.data : null;
  const changed = new Set([...(edits?.canceled ?? []), ...(edits?.delays.map(([id]) => id) ?? [])]);
  const missed = ways?.before?.legs.find(({ tripInstanceId }) => changed.has(tripInstanceId));
  const canceled = missed && edits?.canceled.includes(missed.tripInstanceId);
  const verdicts: Record<Change, string> = {
    lost: `Lost: no longer within ${budget} minutes`,
    gained: `Gained: now within ${budget} minutes`,
    retained: `Within ${budget} minutes in both runs`,
    outside: `Not within ${budget} minutes in either run`,
    unknown: "Not comparable: at least one run has no answer",
  };
  return (
    <>
      <p className="trip-status" data-state={change === "lost" ? "finished" : "moving"}>
        {verdicts[change]}
      </p>
      <Facts
        facts={[
          ["Before", sideText(before)],
          ["After", sideText(after)],
          ...(missed
            ? fact(
                canceled ? "Missed train" : "Late train",
                `${missed.route.name}${missed.trainNumber ? ` #${missed.trainNumber}` : ""}`,
                `${formatHHMM(missed.departureMs)} from ${missed.boardStopName}, ${canceled ? "canceled" : "delayed"} in this scenario`,
              )
            : []),
          ...(ways?.after
            ? fact("Next arrival", formatHHMM(ways.after.arrivalMs), arrivalNote(ways, budget))
            : []),
        ]}
      />
      {kind === "example" ? (
        <p className="remark">The example has times only. Its ways were never worked out.</p>
      ) : path?.state === "failed" ? (
        <p role="alert">The way could not be worked out: {path.message}</p>
      ) : !ways ? (
        <p role="status">Looking up the way…</p>
      ) : (
        <>
          <ItineraryBlock
            title="Way before"
            itinerary={ways.before}
            encoding={encoding}
            span="Station to station"
            empty={noWay(experiment?.profile.horizonSeconds)}
          />
          <ItineraryBlock
            title="Way after"
            itinerary={ways.after}
            encoding={encoding}
            span="Station to station"
            empty={noWay(experiment?.profile.horizonSeconds)}
          />
          <div className="trip-actions">
            <button type="button" onClick={onShowWay}>
              Show on map
            </button>
          </div>
          <p className="fact-note">
            The fastest scheduled way at this minute. Nobody has to have taken it.
          </p>
        </>
      )}
    </>
  );
}

type Side = { seconds: number; proven: number };

const noWay = (horizon = 0) => `No connection within ${horizon / 3600} hours`;

function sideText({ seconds, proven }: Side): string {
  if (seconds !== NEVER) return duration(seconds);
  return proven === 0 ? "Not known" : `Not within ${duration(proven)}`;
}

function arrivalNote(
  ways: { before: TransitItinerary | null; after: TransitItinerary | null },
  budget: number,
): string {
  const { before, after } = ways;
  if (!after) return "";
  const late = before ? (after.arrivalMs - before.arrivalMs) / 1000 : 0;
  const over = after.elapsedSeconds - budget * 60;
  return [
    late > 0 && `${duration(late)} later than before`,
    over > 0 && `${duration(over)} over the budget`,
  ]
    .filter((text) => text !== false)
    .join(", ");
}

const OUTCOME_TEXT: Record<Outcome, string> = {
  completed: "Completed in both runs",
  lost: "Can no longer be made",
  gained: "Only possible in the scenario",
  incomplete: "Not completed in either run",
  removed: "Taken out by the scenario",
  unresolved: "Undecided: the search stopped early",
};

/** Why a trip is missing from the median. The question comes up for every one of them. */
const NO_DELAY: Partial<Record<Outcome, string>> = {
  lost: "It has no arrival in the scenario, so there is no delay to put into the median. It counts as lost instead. Calling it a long or an endless delay would invent a number.",
  gained: "It has no arrival before, so there is no delay to compare.",
  incomplete: "It never arrives, so there is no delay to compare.",
  removed: "The scenario takes this trip out on purpose. Nobody is stranded.",
  unresolved:
    "The search stopped before it found or ruled out a way. That is neither a delay nor a loss.",
};

function TravelerDetails({ impact, origin, personName }: Props & { origin: Place }) {
  const trips = select(impact.trips, { originId: origin.id });
  const { delay, ...summary } = summarizeTravelers(trips);
  const share = summary.lossRate;
  const affected = trips
    // Whoever stays at home is counted above. The scenario decided that, not the trains.
    .filter(({ changed, outcome }) => changed && outcome !== "removed")
    .sort(
      (a, b) =>
        Number(b.outcome === "lost") - Number(a.outcome === "lost") ||
        Math.abs(delayOf(b) ?? 0) - Math.abs(delayOf(a) ?? 0) ||
        a.demandId.localeCompare(b.demandId),
    );
  return (
    <>
      <p className="subtitle">Sampled trips that start here</p>
      {trips.length > 0 && summary.completed < SMALL_COHORT && (
        <p className="impact-small">Small sample: {plural(summary.completed, "completed pair")}.</p>
      )}
      <Facts
        facts={[
          ["Before", formatCount(summary.before), "Completed trips"],
          ["After", formatCount(summary.after), "Completed trips"],
          [
            "Lost",
            share.denominator === 0
              ? "Not available"
              : `${formatCount(share.numerator)} of ${formatCount(share.denominator)}`,
          ],
          [
            "Delay",
            orMissing(delay?.median, (value) => `${signed(value, minutes)} min median`),
            delay
              ? `p95 ${signed(delay.p95, minutes)} min, ${minutes(delay.positive)} min later in sum, ${signed(delay.net, minutes)} net`
              : undefined,
          ],
          [
            "Compared",
            `${formatCount(summary.coverage.numerator)} of ${formatCount(summary.coverage.denominator)}`,
            `Decided trips. ${summary.removed} taken out, ${summary.unresolved} undecided. ${plural(summary.people, "person", "people")} affected.`,
          ],
        ]}
      />
      {!impact.evidence ? (
        <EvidenceButton impact={impact} />
      ) : (
        <TripList
          title={summary.unresolved > 0 ? "Changed or undecided trips" : "Trips that changed"}
          empty="No trip from here changed."
          impact={impact}
          personName={personName}
          trips={affected}
          value={(trip) => {
            const late = delayOf(trip);
            return late === undefined ? trip.outcome : `${signed(late, minutes)} min`;
          }}
        />
      )}
    </>
  );
}

function TripList({
  title,
  empty,
  impact,
  trips,
  value,
  personName,
}: {
  title: string;
  empty: string;
  impact: ImpactController;
  trips: readonly PairedTrip[];
  value: (trip: PairedTrip) => string;
  personName: (person: string) => string;
}) {
  if (trips.length === 0) return <p className="remark">{empty}</p>;
  return (
    <div className="related">
      <h3>
        {title} ({trips.length})
      </h3>
      <ul>
        {trips.slice(0, LIMIT).map((trip) => (
          <li key={trip.demandId}>
            <button
              type="button"
              onClick={() => {
                impact.selectTrip(trip.demandId);
              }}
            >
              <span>
                {personName(trip.person)} to {trip.destination}
              </span>
              <span className="related-value">{value(trip)}</span>
            </button>
          </li>
        ))}
      </ul>
      {trips.length > LIMIT && <p className="fact-note">The first {LIMIT} are listed.</p>}
    </div>
  );
}

function FootprintDetails({ impact, origin, personName }: Props & { origin: Place }) {
  const mine = (impact.ledger?.trips ?? []).filter(({ trip }) => trip.originId === origin.id);
  const { total, metres, completedPairs, quantifiedPairs, partial, outcomes } =
    summarizeFootprint(mine);
  const change = ({ grams }: LedgerTrip) => (grams ? grams.after - grams.before : 0);
  const listed = mine
    .filter(({ trip }) => trip.outcome === "completed")
    .sort(
      (a, b) =>
        Number(b.trip.changed) - Number(a.trip.changed) ||
        Math.abs(change(b)) - Math.abs(change(a)) ||
        a.trip.demandId.localeCompare(b.trip.demandId),
    );
  const byId = new Map(listed.map((entry) => [entry.trip.demandId, entry]));
  return (
    <>
      <p className="subtitle">Completed trips that start here</p>
      <Facts
        facts={[
          ["Before", orMissing(total?.before, (grams) => `${kilograms(grams)} kg CO₂e`), total && `${kilometres(metres.before)} km`],
          ["After", orMissing(total?.after, (grams) => `${kilograms(grams)} kg CO₂e`), total && `${kilometres(metres.after)} km`],
          ["Difference", orMissing(total?.change, (grams) => `${signed(grams, kilograms)} kg CO₂e`)],
          [
            "Compared",
            `${formatCount(quantifiedPairs)} of ${formatCount(completedPairs)}`,
            `Completed pairs with every leg known. ${outcomes.lost} lost trips are not in the total.`,
          ],
          ...(partial.before + partial.after > 0
            ? fact(
                  "Partial",
                  `${kilograms(partial.before)} and ${kilograms(partial.after)} kg`,
                  "Known legs of pairs that are not complete. Not a footprint, for diagnosis only.",
                )
            : []),
        ]} // prettier-ignore
      />
      {!impact.evidence ? (
        <EvidenceButton impact={impact} />
      ) : (
        <TripList
          title="Completed pairs"
          empty="No trip from here was completed in both runs."
          impact={impact}
          personName={personName}
          trips={listed.map(({ trip }) => trip)}
          value={({ demandId }) => {
            const entry = byId.get(demandId);
            return entry?.grams ? `${signed(change(entry), grams)} g` : "not known";
          }}
        />
      )}
    </>
  );
}

const oneDecimal = new Intl.NumberFormat("en-CH", { maximumFractionDigits: 1 });
const grams = (value: number) => oneDecimal.format(value);

function TripEvidence({ impact, trip, onShowRider }: Props & { trip: PairedTrip }) {
  const delay = delayOf(trip);
  const entry = impact.ledger?.trips.find((item) => item.trip === trip);
  const why = NO_DELAY[trip.outcome];
  const arrival = (instant: number | undefined) =>
    instant === undefined ? "No arrival" : formatHHMM(instant);
  return (
    <>
      <p className="trip-status" data-state={trip.outcome === "lost" ? "finished" : "moving"}>
        {OUTCOME_TEXT[trip.outcome]}
      </p>
      <Facts
        facts={[
          ["To", trip.destination],
          ["Arrival before", arrival(trip.beforeArrival)],
          ["Arrival after", arrival(trip.afterArrival)],
          ["Delay", delay === undefined ? "Not available" : `${signed(delay, minutes)} min`, why],
        ]}
      />
      {entry && (
        <>
          <LegTable title="Emissions before" legs={entry.before} />
          <LegTable title="Emissions after" legs={entry.after} />
          {trip.outcome === "completed" ? (
            <p className="remark">
              {entry.grams
                ? `Difference: ${signed(entry.grams.after - entry.grams.before, grams)} g CO₂e.`
                : "One leg has no number, so this pair is not in the total."}
            </p>
          ) : (
            <p className="remark">
              Not in the total: only trips completed in both runs are compared.
            </p>
          )}
        </>
      )}
      {onShowRider && (
        <div className="trip-actions">
          <button
            type="button"
            onClick={() => {
              onShowRider(trip.demandId);
            }}
          >
            Compare itineraries
          </button>
        </div>
      )}
    </>
  );
}

const GAP_TEXT: Record<Gap, string> = {
  no_factor: "no approved factor for this mode",
  no_distance: "no checked path for a part of it",
  unknown_occupancy: "number of people aboard not known",
};

function LegTable({ title, legs }: { title: string; legs: readonly LedgerLeg[] }) {
  if (legs.length === 0) return null;
  const known = legs.every((leg) => leg.grams !== undefined);
  return (
    <section>
      <p className="scenario-subheading">{title}</p>
      <ul className="impact-legs">
        {legs.map((leg, index) => (
          <li key={index}>
            <strong>{leg.label}</strong>
            <span className="fact-note">
              {leg.grams !== undefined && leg.factor
                ? leg.factor.basis === "passenger_km"
                  ? `${kilometres(leg.knownMetres)} km × ${leg.factor.gramsPerKm.toFixed(2)} g = ${grams(leg.grams)} g`
                  : `${kilometres(leg.knownMetres)} km × ${leg.factor.gramsPerKm.toFixed(2)} g per vehicle, shared by the people aboard = ${grams(leg.grams)} g`
                : `${kilometres(leg.knownMetres)} km known, ${leg.gap ? GAP_TEXT[leg.gap] : ""}`}
            </span>
          </li>
        ))}
      </ul>
      <p className="impact-total">
        {known
          ? `${grams(legs.reduce((sum, leg) => sum + (leg.grams ?? 0), 0))} g CO₂e`
          : "Total not available"}
      </p>
    </section>
  );
}
