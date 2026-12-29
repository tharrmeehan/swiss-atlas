import type { Paint } from "../encoding";

/** The sign of a line, as the map shows it. An outline means that no colour is published. */
export function LineBadge({ paint, children }: { paint: Paint; children: string }) {
  return (
    <span
      className="line-badge"
      data-missing={paint.missing}
      style={
        paint.missing
          ? { borderColor: paint.fill }
          : {
              background: paint.fill,
              color: paint.text,
              ...(paint.border === null ? {} : { borderColor: paint.border }),
            }
      }
    >
      {children}
    </span>
  );
}
