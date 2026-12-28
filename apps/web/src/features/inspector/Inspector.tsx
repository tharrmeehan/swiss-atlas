import type { ReactNode, Ref } from "react";
import type { Atlas } from "../../domain/atlas";
import type {
  Catalog,
  Classification,
  Entity,
  RailSegment,
  Selection,
  Stop,
} from "../../domain/contracts";
import { describe, displayName } from "../../domain/describe";
import type { Playback, TripRef } from "../mobility/playback";
import { StationBoard } from "../mobility/ui/StationBoard";
import { capitalise, formatCount, formatDate, formatMeasure } from "../../domain/format";

type Props = {
  selection: PlaceSelection;
  playback: Playback;
  onSelectTrip: (trip: TripRef) => void;
  atlas: Atlas | null;
  catalog: Catalog | null;
  onSelect: (entity: Entity) => void;
  onLocate: (entity: Entity) => void;
  onClose: () => void;
  headingRef: Ref<HTMLHeadingElement>;
};

/** Trips have a view of their own, `TripDetails`. */
export type PlaceSelection = Exclude<Selection, { kind: "trip" }>;

type Fact = { label: string; value: ReactNode; note?: string | undefined };

type Content = {
  title: string;
  subtitle: ReactNode;
  facts: Fact[];
  datasetId: string;
  classification: Classification;
  remark?: string;
  related?: { title: string; entities: Entity[]; value: (entity: Entity) => string | undefined };
};

const RELATED_LIMIT = 6;

export function Inspector(props: Props) {
  const { selection, playback, atlas, catalog, headingRef } = props;
  const { onSelect, onSelectTrip, onLocate, onClose } = props;
  const entity = selection.kind === "entity" ? atlas?.get(selection.id) : undefined;
  const content = describeSelection(selection, entity, atlas, catalog, onSelect);
  if (!content) return null;
  const dataset = catalog?.datasets.find((candidate) => candidate.id === content.datasetId);
  const related = content.related?.entities.slice(0, RELATED_LIMIT) ?? [];

  const stopNumber = numberOfStop(selection, entity);

  return (
    <InspectorPanel
      label="Selected place"
      title={content.title}
      headingRef={headingRef}
      onClose={onClose}
    >
      <p className="subtitle">{content.subtitle}</p>
      {stopNumber !== null && (
        <StationBoard
          key={stopNumber}
          playback={playback}
          number={stopNumber}
          onSelect={onSelectTrip}
        />
      )}
      <dl className="facts">
        {content.facts.map((fact) => (
          <div key={fact.label}>
            <dt>{fact.label}</dt>
            <dd>
              {fact.value}
              {fact.note !== undefined && <span className="fact-note">{fact.note}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {content.remark !== undefined && <p className="remark">{content.remark}</p>}
      {content.related && related.length > 0 && (
        <div className="related">
          <h3>{content.related.title}</h3>
          <ul>
            {related.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => {
                    onSelect(item);
                  }}
                >
                  <span>{displayName(item)}</span>
                  <span className="related-value">{content.related?.value(item)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {entity && (
        <button
          type="button"
          className="text-button"
          onClick={() => {
            onLocate(entity);
          }}
        >
          Centre on map
        </button>
      )}
      {dataset && (
        <p className="source">
          {CLASSIFICATION[content.classification]} <a href={dataset.sourceUrl}>{dataset.title}</a>,{" "}
          {dataset.publisher}. As of {formatDate(dataset.referenceDate)}.
        </p>
      )}
    </InspectorPanel>
  );
}

type PanelProps = {
  label: string;
  title: string;
  headingRef: Ref<HTMLHeadingElement>;
  onClose: () => void;
  children: ReactNode;
};

export function InspectorPanel({ label, title, headingRef, onClose, children }: PanelProps) {
  return (
    <section className="inspector" aria-label={label}>
      <header>
        {/* Shaped like a Swiss hiking sign, matching the yellow highlight on the map. */}
        <h2 className="signpost" ref={headingRef} tabIndex={-1}>
          <span>{title}</span>
        </h2>
        <button type="button" className="icon-button" onClick={onClose}>
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="m5 5 10 10M15 5 5 15" className="stroke" />
          </svg>
          <span className="visually-hidden">Close details</span>
        </button>
      </header>
      <div className="inspector-body">{children}</div>
    </section>
  );
}

/** Timetable and federal stops file share the national stop number. */
function numberOfStop(selection: PlaceSelection, entity: Entity | undefined): number | null {
  if (selection.kind === "stop") return Number(selection.stop.id.slice("stop:".length));
  return entity?.kind === "station" ? Number(entity.officialCode) : null;
}

const CLASSIFICATION: Record<Classification, string> = {
  official: "Official data:",
  community: "Community data:",
  derived: "Derived by Swiss Atlas from",
  synthetic: "Synthetic data, not a measurement:",
};

function describeSelection(
  selection: PlaceSelection,
  entity: Entity | undefined,
  atlas: Atlas | null,
  catalog: Catalog | null,
  onSelect: (entity: Entity) => void,
): Content | null {
  if (selection.kind === "rail_segment") return describeRail(selection.segment);
  if (selection.kind === "stop") return describeStop(selection.stop);
  if (!entity || !atlas) return null;

  const base = {
    title: displayName(entity),
    subtitle: describe(entity, atlas),
    datasetId: entity.datasetId,
    classification: entity.classification,
  };
  const link = (target: Entity) => (
    <button
      type="button"
      className="link-button"
      onClick={() => {
        onSelect(target);
      }}
    >
      {displayName(target)}
    </button>
  );
  const names: Fact[] =
    entity.aliases.length > 0 && entity.kind !== "road"
      ? [
          {
            label: "Also called",
            value: entity.aliases.join(", "),
            note: "Unofficial, mostly from Wikidata",
          },
        ]
      : [];

  switch (entity.kind) {
    case "country":
    case "canton":
    case "municipality": {
      const parent = atlas.parent(entity);
      return {
        ...base,
        subtitle:
          entity.kind === "municipality" && parent ? (
            <>Commune in canton {link(parent)}</>
          ) : (
            base.subtitle
          ),
        facts: [...territoryFacts(entity, catalog), ...names],
        related:
          entity.kind === "municipality"
            ? {
                title: "Railway stations",
                entities: atlas.children(entity.id, "station"),
                value: (item) => item.passengers && `${formatCount(item.passengers.perDay)} a day`,
              }
            : {
                title: entity.kind === "country" ? "Largest cantons" : "Largest communes",
                entities: atlas.children(
                  entity.id,
                  entity.kind === "country" ? "canton" : "municipality",
                ),
                value: (item) =>
                  item.population === undefined ? undefined : formatCount(item.population),
              },
      };
    }
    case "station": {
      const commune = atlas.parent(entity);
      return {
        ...base,
        subtitle: commune ? <>Railway station in {link(commune)}</> : base.subtitle,
        facts: [
          entity.passengers
            ? {
                label: "Passengers per day",
                value: formatCount(entity.passengers.perDay),
                note: `Boarding and alighting, average for ${entity.passengers.year}, data.sbb.ch`,
              }
            : { label: "Passengers per day", value: "Not published" },
          ...optional("Served by", entity.modes && capitalise(entity.modes.join(", "))),
          ...optional("Managed by", entity.operator),
          ...optional("Station number", entity.officialCode),
          ...optional("Abbreviation", entity.abbreviation),
        ],
      };
    }
    case "waterbody":
      return {
        ...base,
        facts: [
          ...(entity.areaKm2 === undefined
            ? []
            : [
                {
                  label: "Area",
                  value: `${formatMeasure(entity.areaKm2)} km²`,
                  note: "Measured on the generalised map outline, including parts abroad",
                },
              ]),
          ...names,
        ],
      };
    case "road":
      return {
        ...base,
        facts: [
          ...(entity.lengthKm === undefined
            ? []
            : [
                {
                  label: "Length in Switzerland",
                  value: `${formatMeasure(entity.lengthKm)} km`,
                  note: "Measured on the generalised map line, without ramps",
                },
              ]),
        ],
      };
  }
}

function territoryFacts(entity: Entity, catalog: Catalog | null): Fact[] {
  const facts: Fact[] = [];
  if (entity.population !== undefined) {
    facts.push({
      label: "Population",
      value: formatCount(entity.population),
      note: catalog
        ? `Permanent residents on ${formatDate(catalog.populationDate)}, Federal Statistical Office`
        : undefined,
    });
  }
  if (entity.areaKm2 !== undefined) {
    facts.push({
      label: "Area",
      value: `${formatMeasure(entity.areaKm2)} km²`,
      note: entity.lakeAreaKm2
        ? `Of which lakes ${formatMeasure(entity.lakeAreaKm2)} km²`
        : undefined,
    });
  }
  if (entity.densityPerKm2 !== undefined) {
    facts.push({
      label: "Density",
      value: `${formatCount(entity.densityPerKm2)} per km²`,
      note: "Calculated over area without lakes",
    });
  }
  if (entity.municipalityCount !== undefined) {
    facts.push({ label: "Communes", value: formatCount(entity.municipalityCount) });
  }
  if (entity.kind !== "country") {
    facts.push(
      ...optional(
        entity.kind === "canton" ? "Canton number" : "Commune number",
        entity.officialCode,
      ),
    );
  }
  return facts;
}

function describeRail(segment: RailSegment): Content {
  const network = { rail: "Railway section", tram: "Tram section", metro: "Metro section" };
  return {
    title: [segment.from_name, segment.to_name].filter(Boolean).join(" – ") || "Unnamed line",
    subtitle: network[segment.network],
    facts: [
      { label: "Infrastructure", value: segment.operator ?? segment.operator_code },
      {
        label: "Length",
        value: `${formatMeasure(segment.length_km)} km`,
        note: "Measured by Swiss Atlas on the published line",
      },
      ...(segment.network === "rail"
        ? []
        : [
            {
              label: "Type",
              value: capitalise(segment.network),
              note: "Inferred from the stops this operator serves",
            },
          ]),
      { label: "Tracks", value: segment.tracks },
      { label: "Gauge", value: segment.gauge },
      { label: "Power supply", value: capitalise(segment.electrification) },
    ],
    remark:
      "This is the line itself: neither timetables nor train positions. Select a train to see its journey.",
    datasetId: "bav.schienennetz",
    classification: "official",
  };
}

function describeStop(stop: Stop): Content {
  return {
    title: stop.name,
    subtitle: stop.municipality ? `Stop in ${stop.municipality}` : "Stop",
    facts: [
      ...optional("Served by", stop.modes ? capitalise(stop.modes) : undefined),
      ...optional("Managed by", stop.operator),
      ...optional("Stop number", stop.id.slice("stop:".length)),
    ],
    datasetId: "bav.haltestellen-oev",
    classification: "official",
  };
}

function optional(label: string, value: string | undefined): Fact[] {
  return value ? [{ label, value }] : [];
}
