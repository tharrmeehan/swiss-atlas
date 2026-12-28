import { useDeferredValue, useId, useMemo, useRef, useState } from "react";
import type { Atlas } from "../../domain/atlas";
import type { Entity } from "../../domain/contracts";
import { describe, displayName } from "../../domain/describe";
import { SearchIndex, type SearchResult } from "./search";

/** Places to start from: the five largest cities by population and three alpine communes. */
const SUGGESTED_IDS = [
  "municipality:261", // Zürich
  "municipality:6621", // Genève
  "municipality:2701", // Basel
  "municipality:5586", // Lausanne
  "municipality:351", // Bern
  "municipality:6300", // Zermatt
  "municipality:576", // Grindelwald
  "municipality:3787", // St. Moritz
];

type Props = {
  atlas: Atlas | null;
  error: string | null;
  onRetry: () => void;
  onSelect: (entity: Entity) => void;
};

export function SearchBox({ atlas, error, onRetry, onSelect }: Props) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const deferred = useDeferredValue(query);

  const index = useMemo(() => (atlas ? new SearchIndex(atlas) : null), [atlas]);
  const searching = deferred.trim() !== "";
  const results = useMemo<SearchResult[]>(() => {
    if (!atlas || !index) return [];
    if (searching) return index.search(deferred);
    return SUGGESTED_IDS.flatMap((id) => atlas.get(id) ?? []).map((entity) => ({ entity }));
  }, [atlas, index, deferred, searching]);

  const choose = (entity: Entity) => {
    setQuery("");
    setOpen(false);
    setActive(-1);
    input.current?.blur();
    onSelect(entity);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      if (results.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((current) =>
        current === -1 && step === -1
          ? results.length - 1
          : (current + step + results.length) % results.length,
      );
    } else if (event.key === "Enter") {
      // Search synchronously: a fast typist must not get the result of the previous letters.
      const fresh = query.trim() === "" ? results : (index?.search(query) ?? []);
      const chosen = active >= 0 ? results[active] : query.trim() === "" ? undefined : fresh[0];
      if (chosen) choose(chosen.entity);
    } else if (event.key === "Escape") {
      if (open) setOpen(false);
      else setQuery("");
      setActive(-1);
    }
  };

  if (error !== null) {
    return (
      <div className="search-error" role="alert">
        <p>The list of places could not be loaded, so search is off.</p>
        <button type="button" onClick={onRetry}>
          Load places again
        </button>
      </div>
    );
  }

  const optionId = (position: number) => `${listId}-${position}`;
  return (
    <div className="search" role="search">
      <svg viewBox="0 0 20 20" aria-hidden="true" className="search-icon">
        <path
          d="M8.5 3a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM12.6 12.6 17 17"
          className="stroke"
        />
      </svg>
      <input
        ref={input}
        type="text"
        role="combobox"
        aria-label="Search places"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        autoComplete="off"
        spellCheck={false}
        disabled={atlas === null}
        placeholder={atlas === null ? "Loading places…" : "Search a place, station or lake"}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(-1);
          setOpen(true);
        }}
        onFocus={() => {
          setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
        }}
        onKeyDown={onKeyDown}
      />
      <div className="search-results" hidden={!open}>
        {!searching && <p className="search-heading">Places to start</p>}
        <ul id={listId} role="listbox" aria-label={searching ? "Results" : "Places to start"}>
          {results.map(({ entity, matchedAlias }, position) => (
            <li
              key={entity.id}
              id={optionId(position)}
              role="option"
              aria-selected={position === active}
              // Keep focus in the input, so blur does not close the list before the click lands.
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={() => {
                choose(entity);
              }}
            >
              <span className="result-name">
                {displayName(entity)}
                {matchedAlias !== undefined && (
                  <span className="result-alias"> {matchedAlias}</span>
                )}
              </span>
              {atlas && <span className="result-kind">{describe(entity, atlas)}</span>}
            </li>
          ))}
        </ul>
        <p
          role="status"
          className={searching && results.length === 0 ? "search-empty" : "visually-hidden"}
        >
          {searching && results.length === 0
            ? `Nothing called “${deferred.trim()}”. Search covers cantons, communes, railway stations, lakes and numbered roads.`
            : searching
              ? `${results.length} results`
              : ""}
        </p>
      </div>
    </div>
  );
}
