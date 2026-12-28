import type { Entity, EntityKind } from "./contracts";

/** Read-only lookups over the entity index. */
export class Atlas {
  readonly entities: readonly Entity[];
  readonly #byId: ReadonlyMap<string, Entity>;
  readonly #children: ReadonlyMap<string, readonly Entity[]>;

  constructor(entities: readonly Entity[]) {
    this.entities = entities;
    this.#byId = new Map(entities.map((entity) => [entity.id, entity]));
    const children = new Map<string, Entity[]>();
    for (const entity of entities) {
      if (entity.parentId === undefined) continue;
      const siblings = children.get(entity.parentId);
      if (siblings) siblings.push(entity);
      else children.set(entity.parentId, [entity]);
    }
    this.#children = children;
  }

  get(id: string): Entity | undefined {
    return this.#byId.get(id);
  }

  parent(entity: Entity): Entity | undefined {
    return entity.parentId === undefined ? undefined : this.#byId.get(entity.parentId);
  }

  /** The canton an entity lies in, or `undefined` for roads, the country and shared lakes. */
  canton(entity: Entity): Entity | undefined {
    let current: Entity | undefined = entity;
    while (current && current.kind !== "canton") current = this.parent(current);
    return current;
  }

  /** Direct children of one kind, most important first. */
  children(id: string, kind: EntityKind): Entity[] {
    return (this.#children.get(id) ?? [])
      .filter((entity) => entity.kind === kind)
      .sort((a, b) => weight(b) - weight(a) || a.name.localeCompare(b.name, "de-CH"));
  }
}

/** Orders entities of one kind by size. Unknown counts sort last, but are never shown as zero. */
export function weight(entity: Entity): number {
  return (
    entity.population ??
    entity.passengers?.perDay ??
    entity.lengthKm ??
    (entity.kind === "waterbody" ? entity.areaKm2 : undefined) ??
    -1
  );
}
