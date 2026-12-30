/**
 * Optional external model (MATSim) export & output comparison module (WP 14 · P2).
 *
 * Pure module: generates standards-compliant MATSim XML input files (`network_v2`,
 * `transitSchedule_v2`, `vehicleDefinitions_v2.0`, `population_v6`, `config_v2`) for a small
 * reproducible case and parses MATSim `output_plans.xml` to compare native Swiss Atlas Scenario Lab
 * results against an external MATSim simulation.
 *
 * Always distinguishes an exported MATSim input bundle from a MATSim simulation actually executed
 * in a JVM (Section 14).
 *
 * Credits: MATSim (Multi-Agent Transport Simulation), ETH Zürich / TU Berlin — https://matsim.org/
 */
import type { PilotBaseline } from "./pilot";
import type { ScenarioResult } from "./replan";
import { applyTransitSupplyEdits, type IndexedTrip } from "./transit";

export type MatsimExportBundle = {
  readonly caseName: string;
  readonly baselineId: string;
  readonly scenarioId: string;
  readonly serviceDate: string;
  readonly seed: number;
  readonly executionStatus: "exported_inputs_only_not_run_in_matsim";
  readonly files: {
    readonly "network.xml": string;
    readonly "transitSchedule-baseline.xml": string;
    readonly "transitSchedule-scenario.xml": string;
    readonly "transitVehicles-baseline.xml": string;
    readonly "transitVehicles-scenario.xml": string;
    readonly "plans.xml": string;
    readonly "config-baseline.xml": string;
    readonly "config-scenario.xml": string;
  };
  readonly exportedTrips: number;
  readonly exportedPersons: number;
};

export type ExternalPersonOutcome = {
  readonly personId: string;
  readonly mode: string;
  readonly departureSeconds: number | null;
  readonly arrivalSeconds: number | null;
  readonly travelSeconds: number | null;
};

export type PersonComparisonRow = {
  readonly personId: string;
  readonly demandId: string;
  readonly nativeArrivalSeconds: number | null;
  readonly externalArrivalSeconds: number | null;
  readonly arrivalDiffSeconds: number | null;
  readonly nativeMode: string;
  readonly externalMode: string;
  readonly modeMatch: boolean;
};

export type NativeVsMatsimComparison = {
  readonly executionMode: "actual_matsim_run" | "synthetic_output_parser_check";
  readonly externalLabel: string;
  readonly matchedPeople: number;
  readonly modeAgreementCount: number;
  readonly modeAgreementRate: number;
  readonly meanAbsArrivalDiffSeconds: number | null;
  readonly maxAbsArrivalDiffSeconds: number | null;
  readonly rows: readonly PersonComparisonRow[];
  readonly structuralNotes: readonly string[];
};

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatMatsimTime(secondsSinceMidnight: number): string {
  const s = Math.max(0, Math.round(secondsSinceMidnight));
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function parseMatsimTime(hhmmss: string | null): number | null {
  if (!hhmmss) return null;
  const match = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(hhmmss.trim());
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function buildScheduleXml(
  trips: readonly IndexedTrip[],
  midnightMs: number,
  canceledIds: ReadonlySet<string>,
): { scheduleXml: string; vehiclesXml: string } {
  const stopMap = new Map<number, { name: string; linkId: string; x: number; y: number }>();
  let stopOrdinal = 0;
  for (const trip of trips) {
    for (const call of trip.calls) {
      if (!stopMap.has(call.stopNumber)) {
        stopMap.set(call.stopNumber, {
          name: call.stopName,
          linkId: `pt_link_${call.stopNumber}`,
          x: 2_660_000 + stopOrdinal * 2_000,
          y: 1_255_000,
        });
        stopOrdinal += 1;
      }
    }
  }

  const stopLines = [...stopMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(
      ([num, info]) =>
        `    <stopFacility id="${num}" x="${info.x}" y="${info.y}" linkRefId="${info.linkId}" name="${escapeXml(info.name)}" isBlocking="false"/>`,
    );

  const vehicleRows: string[] = [];
  const lineBlocks: string[] = [];

  for (const trip of trips) {
    if (canceledIds.has(trip.tripInstanceId)) continue;
    const firstCall = trip.calls[0];
    if (!firstCall) continue;
    const depSec = Math.round((firstCall.departureMs - midnightMs) / 1000);
    const vehId = `veh_${trip.tripInstanceId.replaceAll(/[^a-zA-Z0-9_-]/g, "_")}`;
    vehicleRows.push(`  <vehicle id="${escapeXml(vehId)}" type="rail_standard"/>`);

    const profileStops = trip.calls
      .map((call, idx) => {
        const arrOff = Math.max(0, Math.round((call.arrivalMs - firstCall.departureMs) / 1000));
        const depOff = Math.max(
          arrOff,
          Math.round((call.departureMs - firstCall.departureMs) / 1000),
        );
        const attrs =
          idx === 0
            ? `departureOffset="${formatMatsimTime(depOff)}"`
            : idx === trip.calls.length - 1
              ? `arrivalOffset="${formatMatsimTime(arrOff)}"`
              : `arrivalOffset="${formatMatsimTime(arrOff)}" departureOffset="${formatMatsimTime(depOff)}"`;
        return `        <stop refId="${call.stopNumber}" ${attrs} awaitDeparture="true"/>`;
      })
      .join("\n");

    const routeLinks = trip.calls
      .map((c) => `        <link refId="pt_link_${c.stopNumber}"/>`)
      .join("\n");

    lineBlocks.push(`  <transitLine id="${escapeXml(trip.tripInstanceId)}" name="${escapeXml(trip.route.name)}">
    <transitRoute id="route_${escapeXml(trip.tripInstanceId)}">
      <transportMode>rail</transportMode>
      <routeProfile>
${profileStops}
      </routeProfile>
      <route>
${routeLinks}
      </route>
      <departures>
        <departure id="dep_1" departureTime="${formatMatsimTime(depSec)}" vehicleRefId="${escapeXml(vehId)}"/>
      </departures>
    </transitRoute>
  </transitLine>`);
  }

  const scheduleXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE transitSchedule SYSTEM "http://www.matsim.org/files/dtd/transitSchedule_v2.dtd">
<transitSchedule>
  <transitStops>
${stopLines.join("\n")}
  </transitStops>
${lineBlocks.join("\n")}
</transitSchedule>
`;

  const vehiclesXml = `<?xml version="1.0" encoding="UTF-8"?>
<vehicleDefinitions xmlns="http://www.matsim.org/files/dtd" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.matsim.org/files/dtd http://www.matsim.org/files/dtd/vehicleDefinitions_v2.0.xsd">
  <vehicleType id="rail_standard">
    <capacity seats="400" standingRoomInPersons="200"/>
    <length meter="100.0"/>
  </vehicleType>
${vehicleRows.join("\n")}
</vehicleDefinitions>
`;

  return { scheduleXml, vehiclesXml };
}

/**
 * Exports a bounded, reproducible MATSim XML bundle for a native Swiss Atlas scenario run.
 * Includes both baseline and scenario schedules so both can be executed side by side in MATSim.
 */
export function exportMatsimCase(
  baseline: PilotBaseline,
  result: ScenarioResult,
  options: { readonly caseName?: string; readonly maxPersons?: number } = {},
): MatsimExportBundle {
  const caseName = options.caseName ?? `swiss-atlas-${result.canonicalKey}`;
  const maxPersons = options.maxPersons ?? 50;

  // Select unique persons (affected first, up to `maxPersons`) so MATSim `<person id>` is unique.
  const seenPersons = new Set<number>();
  const selectedOutcomes: ScenarioResult["outcomes"][number][] = [];
  for (const o of [
    ...result.affectedOutcomes,
    ...result.outcomes.filter((x) => !x.directlyExposed && !x.changed),
  ]) {
    if (seenPersons.has(o.demand.person)) continue;
    seenPersons.add(o.demand.person);
    selectedOutcomes.push(o);
    if (selectedOutcomes.length >= maxPersons) break;
  }

  const usedTripIds = new Set<string>();
  const usedStops = new Set<number>();
  for (const o of selectedOutcomes) {
    usedStops.add(o.demand.originStop);
    usedStops.add(o.demand.destinationStop);
    for (const l of o.baseline?.legs ?? []) usedTripIds.add(l.tripInstanceId);
    for (const l of o.scenario?.legs ?? []) usedTripIds.add(l.tripInstanceId);
  }
  for (const id of result.canceledTripInstanceIds) usedTripIds.add(id);
  for (const id of result.delayedTrips.keys()) usedTripIds.add(id);
  for (const id of result.addedTripInstanceIds) usedTripIds.add(id);

  // Include all trips touching the selected stops so MATSim's router sees the same alternatives.
  const baselineTrips = baseline.index.trips.filter(
    (t) => usedTripIds.has(t.tripInstanceId) || t.calls.some((c) => usedStops.has(c.stopNumber)),
  );
  const scenarioIndex = applyTransitSupplyEdits(
    baseline.index,
    result.delayedTrips,
    result.scenario.interventions
      .filter((e) => e.kind === "add_trip")
      .map((e) => ({
        templateTripInstanceId: e.templateTripInstanceId,
        newTripInstanceId: e.newTripInstanceId,
        departureShiftSeconds: e.departureShiftSeconds,
        label: e.label,
      })),
  );
  const scenarioTrips = scenarioIndex.trips.filter(
    (t) => usedTripIds.has(t.tripInstanceId) || t.calls.some((c) => usedStops.has(c.stopNumber)),
  );

  const sampleDemand = selectedOutcomes[0]?.demand ?? baseline.demands[0];
  const midnightMs = sampleDemand
    ? sampleDemand.plannedDepartureMs - sampleDemand.plannedDepartureMin * 60_000
    : 0;

  // Build simple deterministic LV95-metric network containing one loop link per transit stop.
  const allStops = new Map<number, string>();
  for (const t of [...baselineTrips, ...scenarioTrips]) {
    for (const c of t.calls) allStops.set(c.stopNumber, c.stopName);
  }
  const orderedStops = [...allStops.entries()].sort((a, b) => a[0] - b[0]);
  const nodeLines: string[] = [];
  const linkLines: string[] = [];
  orderedStops.forEach(([num], idx) => {
    const x = 2_660_000 + idx * 2_000;
    const y = 1_255_000;
    nodeLines.push(`    <node id="n_${num}_a" x="${x}" y="${y}"/>`);
    nodeLines.push(`    <node id="n_${num}_b" x="${x + 100}" y="${y}"/>`);
    linkLines.push(
      `    <link id="pt_link_${num}" from="n_${num}_a" to="n_${num}_b" length="100.0" freespeed="25.0" capacity="6000.0" permlanes="2.0" modes="pt,rail,walk"/>`,
    );
  });

  const networkXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE network SYSTEM "http://www.matsim.org/files/dtd/network_v2.dtd">
<network name="${escapeXml(caseName)}">
  <nodes>
${nodeLines.join("\n")}
  </nodes>
  <links>
${linkLines.join("\n")}
  </links>
</network>
`;

  const baseSched = buildScheduleXml(baselineTrips, midnightMs, new Set());
  const scenSched = buildScheduleXml(scenarioTrips, midnightMs, result.canceledTripInstanceIds);

  const stopIndex = new Map(orderedStops.map(([num], idx) => [num, idx]));
  const personBlocks = selectedOutcomes.map((o) => {
    const origIdx = stopIndex.get(o.demand.originStop) ?? 0;
    const destIdx = stopIndex.get(o.demand.destinationStop) ?? 0;
    const depSec = o.demand.plannedDepartureMin * 60;
    return `  <person id="Synth-${String(o.demand.person).padStart(6, "0")}">
    <plan selected="yes">
      <activity type="home" link="pt_link_${o.demand.originStop}" x="${2_660_000 + origIdx * 2_000}" y="1255000" end_time="${formatMatsimTime(depSec)}"/>
      <leg mode="pt"/>
      <activity type="work" link="pt_link_${o.demand.destinationStop}" x="${2_660_000 + destIdx * 2_000}" y="1255000"/>
    </plan>
  </person>`;
  });

  const plansXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE population SYSTEM "http://www.matsim.org/files/dtd/population_v6.dtd">
<population>
${personBlocks.join("\n")}
</population>
`;

  const makeConfig = (tag: "baseline" | "scenario") => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE config SYSTEM "http://www.matsim.org/files/dtd/config_v2.dtd">
<config>
  <module name="global">
    <param name="randomSeed" value="${result.scenario.seed}"/>
    <param name="coordinateSystem" value="EPSG:2056"/>
  </module>
  <module name="network">
    <param name="inputNetworkFile" value="network.xml"/>
  </module>
  <module name="plans">
    <param name="inputPlansFile" value="plans.xml"/>
  </module>
  <module name="transit">
    <param name="useTransit" value="true"/>
    <param name="transitScheduleFile" value="transitSchedule-${tag}.xml"/>
    <param name="vehiclesFile" value="transitVehicles-${tag}.xml"/>
    <param name="transitModes" value="pt"/>
  </module>
  <module name="controler">
    <param name="outputDirectory" value="./output-${tag}"/>
    <param name="firstIteration" value="0"/>
    <param name="lastIteration" value="0"/>
    <param name="overwriteFiles" value="deleteDirectoryIfExists"/>
  </module>
</config>
`;

  return {
    caseName,
    baselineId: baseline.baselineId,
    scenarioId: result.canonicalKey,
    serviceDate: baseline.serviceDate,
    seed: result.scenario.seed,
    executionStatus: "exported_inputs_only_not_run_in_matsim",
    files: {
      "network.xml": networkXml,
      "transitSchedule-baseline.xml": baseSched.scheduleXml,
      "transitSchedule-scenario.xml": scenSched.scheduleXml,
      "transitVehicles-baseline.xml": baseSched.vehiclesXml,
      "transitVehicles-scenario.xml": scenSched.vehiclesXml,
      "plans.xml": plansXml,
      "config-baseline.xml": makeConfig("baseline"),
      "config-scenario.xml": makeConfig("scenario"),
    },
    exportedTrips: baselineTrips.length,
    exportedPersons: selectedOutcomes.length,
  };
}

/**
 * Parses a MATSim `output_plans.xml` string (selected plans) into comparable per-person outcomes.
 */
export function parseMatsimOutputPlans(xml: string): readonly ExternalPersonOutcome[] {
  const results: ExternalPersonOutcome[] = [];
  const personRe = /<person\s+[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/person>/g;
  for (const match of xml.matchAll(personRe)) {
    const personId = match[1] ?? "";
    const body = match[2] ?? "";
    const selectedPlan =
      /<plan\s+[^>]*selected="yes"[^>]*>([\s\S]*?)<\/plan>/.exec(body)?.[1] ??
      /<plan[^>]*>([\s\S]*?)<\/plan>/.exec(body)?.[1] ??
      "";
    const legMatch = /<leg\s+([^>]*)\/?>/.exec(selectedPlan);
    const legAttrs = legMatch?.[1] ?? "";
    const mode = /mode="([^"]+)"/.exec(legAttrs)?.[1] ?? "none";
    const depTime = parseMatsimTime(/dep_time="([^"]+)"/.exec(legAttrs)?.[1] ?? null);
    const travTime = parseMatsimTime(/trav_time="([^"]+)"/.exec(legAttrs)?.[1] ?? null);

    // Arrival from second activity start_time, or dep_time + trav_time when present.
    const actMatches = [...selectedPlan.matchAll(/<activity\s+([^>]*)\/?>/g)];
    const secondActAttrs = actMatches[1]?.[1] ?? "";
    const actStart = parseMatsimTime(/start_time="([^"]+)"/.exec(secondActAttrs)?.[1] ?? null);
    const arrivalSeconds =
      actStart ?? (depTime !== null && travTime !== null ? depTime + travTime : null);

    results.push({
      personId,
      mode,
      departureSeconds: depTime,
      arrivalSeconds,
      travelSeconds: travTime,
    });
  }
  return results;
}

/**
 * Compares native Swiss Atlas Scenario Lab outcomes against parsed MATSim output outcomes.
 * Explicitly labels `executionMode` so a parser/export check is never conflated with an actual
 * external MATSim JVM run.
 */
export function compareNativeVsMatsim(
  result: ScenarioResult,
  midnightMs: number,
  externalOutcomes: readonly ExternalPersonOutcome[],
  executionMode: "actual_matsim_run" | "synthetic_output_parser_check",
  externalLabel: string,
): NativeVsMatsimComparison {
  const extByPerson = new Map(externalOutcomes.map((e) => [e.personId, e]));
  const rows: PersonComparisonRow[] = [];
  let modeAgreementCount = 0;
  let absDiffSum = 0;
  let absDiffCount = 0;
  let maxAbsDiff = 0;

  const seenPersons = new Set<string>();
  const orderedOutcomes = [
    ...result.affectedOutcomes,
    ...result.outcomes.filter((x) => !x.directlyExposed && !x.changed),
  ];
  for (const outcome of orderedOutcomes) {
    const pid = `Synth-${String(outcome.demand.person).padStart(6, "0")}`;
    if (seenPersons.has(pid)) continue;
    const ext = extByPerson.get(pid);
    if (!ext) continue;
    seenPersons.add(pid);

    const nativeArrivalSeconds = outcome.scenario
      ? Math.round((outcome.scenario.arrivalMs - midnightMs) / 1000)
      : null;
    const arrivalDiffSeconds =
      nativeArrivalSeconds !== null && ext.arrivalSeconds !== null
        ? ext.arrivalSeconds - nativeArrivalSeconds
        : null;
    const nativeMode = outcome.scenarioMode === "rail" ? "pt" : outcome.scenarioMode;
    const modeMatch = nativeMode === ext.mode;
    if (modeMatch) modeAgreementCount += 1;
    if (arrivalDiffSeconds !== null) {
      const abs = Math.abs(arrivalDiffSeconds);
      absDiffSum += abs;
      absDiffCount += 1;
      if (abs > maxAbsDiff) maxAbsDiff = abs;
    }

    rows.push({
      personId: pid,
      demandId: outcome.demand.demandId,
      nativeArrivalSeconds,
      externalArrivalSeconds: ext.arrivalSeconds,
      arrivalDiffSeconds,
      nativeMode,
      externalMode: ext.mode,
      modeMatch,
    });
  }

  return {
    executionMode,
    externalLabel,
    matchedPeople: rows.length,
    modeAgreementCount,
    modeAgreementRate: rows.length > 0 ? Number((modeAgreementCount / rows.length).toFixed(4)) : 0,
    meanAbsArrivalDiffSeconds: absDiffCount > 0 ? Math.round(absDiffSum / absDiffCount) : null,
    maxAbsArrivalDiffSeconds: absDiffCount > 0 ? maxAbsDiff : null,
    rows,
    structuralNotes: [
      "Swiss Atlas uses deterministic single-shot advance-notice direct + 1-transfer search with explicit 240 s minimum interchange and 300 s access/egress walks.",
      "MATSim (SwissRailRaptor / QSim) models multi-transfer Raptor routing, access/egress link speeds, optional vehicle boarding capacities and co-evolutionary scoring across iterations.",
      "Always distinguish exported MATSim input bundles from MATSim JVM executions.",
    ],
  };
}
