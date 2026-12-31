/**
 * Reader for a comparison that was worked out beforehand, such as the fictional example.
 *
 * Every number the page shows is recalculated from it. A probe without a time has to say whether the
 * search was complete, so that "not reached" and "not known" cannot be mixed up.
 */
import { z } from "zod";
import { emissionRegisterSchema } from "../../../domain/contracts";
import {
  checkReach,
  checkTrips,
  type ImpactDataset,
  type Place,
  type ReachTable,
  type TravelLeg,
} from "../engine/dataset";
import { NEVER } from "../engine/reach";

const placeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  center: z.tuple([z.number(), z.number()]).optional(),
});

/** `provenSeconds`: every arrival up to then was found. */
const probeSchema = z.object({
  origin: z.string(),
  destination: z.string(),
  run: z.enum(["before", "after"]),
  seconds: z.number().int().nonnegative().optional(),
  provenSeconds: z.number().int().nonnegative(),
});

const legSchema = z.object({
  label: z.string(),
  mode: z.string(),
  segments: z.array(
    z.object({
      id: z.string(),
      metres: z.number().positive().optional(),
      occupants: z.number().int().positive().optional(),
    }),
  ),
});

const tripSchema = z.object({
  demandId: z.string().min(1),
  person: z.string().min(1),
  originId: z.string(),
  destination: z.string(),
  plannedMinute: z.number().int().nonnegative(),
  beforeMode: z.string(),
  afterMode: z.string(),
  outcome: z.enum(["completed", "lost", "gained", "incomplete", "removed", "unresolved"]),
  changed: z.boolean(),
  beforeArrival: z.iso.datetime({ offset: true }).optional(),
  afterArrival: z.iso.datetime({ offset: true }).optional(),
  before: z.array(legSchema),
  after: z.array(legSchema),
});

const experimentSchema = z.object({
  schemaVersion: z.literal("1.0"),
  kind: z.enum(["pilot", "example"]),
  id: z.string().min(1),
  scenarioId: z.string().min(1),
  scenarioTitle: z.string(),
  baselineId: z.string().min(1),
  region: z.string(),
  serviceDate: z.iso.date(),
  timeZone: z.string(),
  departure: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
  seed: z.number().int(),
  plannerVersion: z.string(),
  profile: z.object({
    id: z.string(),
    label: z.string(),
    modes: z.array(z.string()),
    horizonSeconds: z.number().int().positive(),
    minTransferSeconds: z.number().int().nonnegative(),
    maxTransfers: z.union([z.literal("unlimited"), z.number().int()]),
    access: z.string(),
  }),
  inventory: z.object({
    id: z.string(),
    label: z.string(),
    count: z.number().int().nonnegative(),
    rule: z.string(),
  }),
  factorIds: z.array(z.string()),
  boundary: z.string(),
  sources: z.array(z.object({ id: z.string(), version: z.string() })),
});

export const impactDocumentSchema = z.object({
  experiment: experimentSchema,
  origins: z.array(placeSchema),
  destinations: z.array(placeSchema),
  probes: z.array(probeSchema),
  trips: z.array(tripSchema),
  register: emissionRegisterSchema,
});

const place = ({ id, name, center }: z.infer<typeof placeSchema>): Place =>
  center ? { id, name, center } : { id, name };

const travelLeg = ({ label, mode, segments }: z.infer<typeof legSchema>): TravelLeg => ({
  label,
  mode,
  segments: segments.map(({ id, metres, occupants }) => ({
    id,
    ...(metres === undefined ? {} : { metres }),
    ...(occupants === undefined ? {} : { occupants }),
  })),
});

/** Throws with the place of the first mistake. */
export function parseImpact(document: unknown): ImpactDataset {
  const parsed = impactDocumentSchema.safeParse(document);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `The comparison cannot be read at ${issue?.path.join(".") || "root"}: ${issue?.message ?? ""}`,
    );
  }
  const { experiment, register } = parsed.data;
  const origins = parsed.data.origins.map(place);
  const destinations = parsed.data.destinations.map(place);
  if (experiment.inventory.count !== destinations.length) {
    throw new Error("The comparison lists another number of destinations than its inventory");
  }
  const factors = register.factors.map(({ id }) => id);
  if (
    register.boundary.id !== experiment.boundary ||
    factors.join() !== experiment.factorIds.join()
  )
    throw new Error("The comparison was made with other emission factors");

  const cells = origins.length * destinations.length;
  const table = (): ReachTable => ({
    seconds: new Int32Array(cells).fill(NEVER),
    proven: new Int32Array(cells),
  });
  const tables = { before: table(), after: table() };
  const seen = new Set<string>();
  for (const probe of parsed.data.probes) {
    const row = origins.findIndex(({ id }) => id === probe.origin);
    const column = destinations.findIndex(({ id }) => id === probe.destination);
    const key = `${probe.run}:${probe.origin}:${probe.destination}`;
    if (row < 0 || column < 0) throw new Error(`Probe ${key} names an unknown place`);
    if (seen.has(key)) throw new Error(`Probe ${key} is listed twice`);
    seen.add(key);
    const { seconds, proven } = tables[probe.run];
    seconds[row * destinations.length + column] = probe.seconds ?? NEVER;
    proven[row * destinations.length + column] = probe.provenSeconds;
  }
  const reach = { origins, destinations, ...tables };
  const trips = parsed.data.trips.map(
    ({ beforeArrival, afterArrival, before, after, ...trip }) => ({
      ...trip,
      ...(beforeArrival === undefined ? {} : { beforeArrival: Date.parse(beforeArrival) }),
      ...(afterArrival === undefined ? {} : { afterArrival: Date.parse(afterArrival) }),
      before: before.map(travelLeg),
      after: after.map(travelLeg),
    }),
  );
  checkReach(reach);
  checkTrips(trips, origins);
  return { experiment, reach, trips, register };
}
