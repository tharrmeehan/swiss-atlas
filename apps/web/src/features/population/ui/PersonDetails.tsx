import type { ReactNode } from "react";
import type { Atlas } from "../../../domain/atlas";
import type { Entity, PopulationManifest } from "../../../domain/contracts";
import type { Palette } from "../../map/palette";
import type { PopulationRecords } from "../data/records";
import { DAY_MINUTES, TRAVELLING } from "../engine/presence";
import { episodeAt, type Episode, type Person } from "../engine/person";
import type { Population } from "../model";
import {
  formatPeople,
  minuteText,
  personTitle,
  purposeName,
  roleName,
  STATE_NAMES,
  summary,
  zoneEntity,
  zoneName,
} from "./labels";
import { usePopulation } from "./usePopulation";

type Props = {
  population: Population;
  person: Person;
  records: PopulationRecords;
  manifest: PopulationManifest;
  atlas: Atlas | null;
  colors: Palette;
  onSelect: (entity: Entity) => void;
  onSelectPerson: (person: number) => void;
  onShow: () => void;
  /** What is known about walks of this resident. */
  walks?: ReactNode;
  /** Which trips are driven, for residents of the region with simulated cars. */
  drives?: ReactNode;
};

/** One fictional resident: household, places by commune, and the plan of the modelled day. */
export function PersonDetails(props: Props) {
  const { population, person, records, manifest, atlas, colors, onSelect, onSelectPerson } = props;
  const day = usePopulation(population, (view) => view.day);
  const minute = day?.modelled ? day.minute : null;
  const now = minute === null ? null : episodeAt(person, minute);
  const others = person.household.filter((member) => member !== person.person);
  const place = (zone: number) => {
    const entity = zoneEntity(records, atlas, zone);
    const name = zoneName(records, atlas, zone);
    return entity ? (
      <button
        type="button"
        className="link-button"
        onClick={() => {
          onSelect(entity);
        }}
      >
        {name}
      </button>
    ) : (
      name
    );
  };

  return (
    <>
      <p className="subtitle">Fictional resident. This person does not exist.</p>
      <p className="trip-status" data-testid="person-now">
        {now ? (
          <>
            {minuteText(minute ?? 0)}:{" "}
            {now.kind === "stay" ? (
              <>
                {STATE_NAMES[now.activity]} in {place(now.zone)}
              </>
            ) : (
              <>
                On the way from {place(now.from)} to {place(now.to)}
              </>
            )}
          </>
        ) : (
          "The model has no plan for this day."
        )}
      </p>
      <DayBar person={person} minute={minute} colors={colors} />
      <div className="trip-actions">
        <button type="button" onClick={props.onShow}>
          Show on map
        </button>
      </div>
      {props.drives}
      {props.walks}
      <dl className="facts">
        <div>
          <dt>Age class</dt>
          <dd>{manifest.ages[person.age]}</dd>
        </div>
        <div>
          <dt>Role</dt>
          <dd>{roleName(person.role)}</dd>
        </div>
        <div>
          <dt>Lives in</dt>
          <dd>{place(person.home)}</dd>
        </div>
        {person.work !== null && (
          <div>
            <dt>Work zone</dt>
            <dd>{place(person.work)}</dd>
          </div>
        )}
        {person.education !== null && (
          <div>
            <dt>Study zone</dt>
            <dd>{place(person.education)}</dd>
          </div>
        )}
        <div>
          <dt>Household</dt>
          <dd>{person.householdSize === 1 ? "Lives alone" : `${person.householdSize} people`}</dd>
        </div>
        <div>
          <dt>Stands for</dt>
          <dd>
            about {formatPeople(person.weight)} residents
            <span className="fact-note">All of them get the same plan in this model</span>
          </dd>
        </div>
      </dl>
      <div className="plan">
        <h3>Plan for a weekday</h3>
        <ol>
          {person.episodes.map((episode) => (
            <li
              key={episode.start}
              aria-current={episode === now ? "step" : undefined}
              data-kind={episode.kind}
            >
              <button
                type="button"
                disabled={minute === null}
                title="Go to this time"
                onClick={() => {
                  population.goToMinute(episode.start);
                }}
              >
                <time>{minuteText(episode.start)}</time>
                <span
                  className="state-mark"
                  style={{ background: colors.states[stateOf(episode)] }}
                />
                <EpisodeText episode={episode} records={records} atlas={atlas} />
              </button>
            </li>
          ))}
        </ol>
        <p className="fact-note">
          Travel times are estimates. While this resident is selected, arcs show only their
          departures in the selected hour and purpose. Except for walks and simulated drives,
          neither route nor means of transport is known.
        </p>
      </div>
      {others.length > 0 && (
        <div className="related">
          <h3>Same household</h3>
          <ul>
            {others.map((member) => {
              const other = population.person(member);
              return (
                other && (
                  <li key={member}>
                    <button
                      type="button"
                      className="example"
                      onClick={() => {
                        onSelectPerson(member);
                      }}
                    >
                      <span>{personTitle(member)}</span>
                      <span className="fact-note">{summary(other, manifest.ages)}</span>
                    </button>
                  </li>
                )
              );
            })}
          </ul>
        </div>
      )}
      <p className="source">
        Synthetic data, not a measurement: population model {manifest.modelVersion}, build{" "}
        {manifest.buildId}, seed {manifest.seed}. The numbers of these records change with every
        build.
      </p>
    </>
  );
}

const stateOf = (episode: Episode) => (episode.kind === "trip" ? TRAVELLING : episode.activity);

function EpisodeText(props: { episode: Episode; records: PopulationRecords; atlas: Atlas | null }) {
  const { episode, records, atlas } = props;
  if (episode.kind === "stay") {
    return (
      <span>
        {STATE_NAMES[episode.activity]}
        <span className="fact-note">{zoneName(records, atlas, episode.zone)}</span>
      </span>
    );
  }
  return (
    <span>
      On the way, {episode.end - episode.start} min
      <span className="fact-note">
        {purposeName(episode.purpose)}
        {episode.from === episode.to
          ? ", within the commune"
          : `, to ${zoneName(records, atlas, episode.to)}`}
      </span>
    </span>
  );
}

function DayBar(props: { person: Person; minute: number | null; colors: Palette }) {
  const { person, minute, colors } = props;
  return (
    <svg
      className="day-bar"
      viewBox={`0 0 ${DAY_MINUTES} 20`}
      preserveAspectRatio="none"
      role="img"
      aria-label="The day as a bar. The list below has the same content."
    >
      {person.episodes.map((episode) => (
        <rect
          key={episode.start}
          x={episode.start}
          width={episode.end - episode.start}
          height="20"
          fill={colors.states[stateOf(episode)]}
        />
      ))}
      {minute !== null && (
        <rect
          x={minute - 6}
          width="12"
          height="20"
          fill={colors.select}
          stroke={colors.selectCasing}
          strokeWidth="3"
        />
      )}
    </svg>
  );
}
