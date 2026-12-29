import {
  railSegmentSchema,
  stopSchema,
  streetSchema,
  type Selection,
} from "../../domain/contracts";

/** Turn the properties of a clicked tile feature into a selection. */
export function toSelection(
  layerId: string,
  properties: Record<string, unknown>,
  number?: number | string,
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
    case "street":
    case "track":
    case "path": {
      // A numbered road is selected as a whole, as it is at lower zoom.
      if (typeof properties.ref === "string") return entity(`road:${properties.ref}`);
      const street = streetSchema.safeParse({ ...properties, id: number });
      return street.success ? { kind: "street", street: street.data } : null;
    }
    // Each direction is a line of its own. Under both, the inspector offers the other one.
    case "car-road-forward":
    case "car-road-backward":
      return typeof number === "number"
        ? { kind: "car_road", edge: number * 2 + (layerId === "car-road-backward" ? 1 : 0) }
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
