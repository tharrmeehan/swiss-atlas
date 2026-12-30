import type { ReactNode } from "react";

export type View = "map" | "population" | "roads" | "scenarios";

const VIEWS: readonly (readonly [View, string])[] = [
  ["map", "Map"],
  ["population", "Population"],
  ["roads", "Roads"],
  ["scenarios", "Scenarios"],
];

type Props = {
  view: View;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onView: (view: View) => void;
  children: ReactNode;
};

/** The panel below the search: layers of the atlas, population, cars or Scenario Lab. */
export function SidePanel({ view, open, onOpenChange, onView, children }: Props) {
  const label =
    view === "map"
      ? "Map layers"
      : view === "population"
        ? "Population"
        : view === "roads"
          ? "Roads"
          : "Scenario Lab";
  return (
    <section className="layers" aria-label={label} data-open={open}>
      <button
        type="button"
        className="sheet-handle"
        aria-expanded={open}
        aria-controls="side-panel"
        onClick={() => {
          onOpenChange(!open);
        }}
      >
        {label}
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="m5 12.5 5-5 5 5" className="stroke" />
        </svg>
      </button>
      <div id="side-panel" className="layer-list">
        <div className="views" role="group" aria-label="View">
          {VIEWS.map(([value, text]) => (
            <button
              key={value}
              type="button"
              aria-pressed={view === value}
              onClick={() => {
                onView(value);
              }}
            >
              {text}
            </button>
          ))}
        </div>
        {children}
      </div>
    </section>
  );
}
