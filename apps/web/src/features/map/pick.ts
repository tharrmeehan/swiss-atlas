import { railSegmentSchema, stopSchema, type Selection } from "../../domain/contracts";

/** Turn the properties of a clicked tile feature into a selection. */
export function toSelection(
  layerId: string,
  properties: Record<string, unknown>,
): Selection | null {
  switch (layerId) {
    case "rail":
    case "tram": {
      const segment = railSegmentSchema.safeParse(properties);
      return segment.success ? { kind: "rail_segment", segment: segment.data } : null;
    }
    case "stop": {
      const stop = stopSchema.safeParse(properties);
      return stop.success ? { kind: "stop", stop: stop.data } : null;
    }
    case "road":
      // Unnumbered roads are drawn for context, but there is nothing to say about them.
      return typeof properties.ref === "string"
        ? { kind: "entity", id: `road:${properties.ref}` }
        : null;
    case "lake":
      return typeof properties.name === "string" ? entity(properties.id) : null;
    default:
      return entity(properties.id);
  }
}

function entity(id: unknown): Selection | null {
  return typeof id === "string" ? { kind: "entity", id } : null;
}
