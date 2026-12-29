import type { Atlas } from "../../../domain/atlas";
import type { WalkRegionInfo } from "../../../domain/contracts";
import { formatCount } from "../../../domain/format";
import type { Population } from "../../population/model";
import { usePopulation } from "../../population/ui/usePopulation";
import type { Walks } from "../model";
import { useWalks } from "./useWalks";

type Props = {
  walks: Walks;
  population: Population;
  atlas: Atlas | null;
  shown: boolean;
  onShow: (on: boolean) => void;
  onRandom: () => void;
  onVisit: (region: WalkRegionInfo) => void;
};

/** Switch, count and starting points of the residents on foot. */
export function WalkerPanel(props: Props) {
  const { walks, population, atlas, shown } = props;
  const status = useWalks(walks, (view) => view.status);
  const manifest = useWalks(walks, (view) => view.manifest);
  const inView = useWalks(walks, (view) => view.inView);
  const walking = useWalks(walks, (view) => view.walking);
  const regions = useWalks(walks, (view) => view.regions);
  const modelled = usePopulation(population, (view) => view.day?.modelled ?? false);
  const failed = status === "failed" || Object.values(regions).includes("failed");
  const counted = inView.filter((number) => walking[number] !== undefined);
  const now = counted.reduce((sum, number) => sum + (walking[number] ?? 0), 0);
  const name = (number: number) => atlas?.get(`municipality:${number}`)?.name ?? "";
  return (
    <fieldset className="walkers">
      <legend>On foot</legend>
      <label className="option">
        <input
          type="checkbox"
          checked={shown}
          onChange={() => {
            props.onShow(!shown);
          }}
        />
        Fictional walkers
      </label>
      {failed ? (
        <p role="alert">
          Walks could not be loaded.{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              walks.retry();
            }}
          >
            Load again
          </button>
        </p>
      ) : (
        <p className="fact-note" data-testid="walkers-now">
          {!modelled
            ? "Nobody walks on days without a model."
            : counted.length > 0
              ? `${formatCount(now)} on a walk now in ${counted.map(name).join(" and ")}. Each dot is one record, not one person.`
              : "Walks are known in a few places. Choose one:"}
        </p>
      )}
      <button
        type="button"
        className="button"
        disabled={!modelled || !manifest}
        onClick={props.onRandom}
      >
        Random walker
      </button>
      {manifest && (
        <ul className="walk-places">
          {manifest.regions.map((region) => {
            const commune = atlas?.get(`municipality:${region.number}`);
            return (
              commune && (
                <li key={region.number}>
                  <button
                    type="button"
                    onClick={() => {
                      props.onVisit(region);
                    }}
                  >
                    <span>{commune.name}</span>
                    <span className="related-value">
                      {formatCount(region.byStatus[0] ?? 0)} sampled walks
                    </span>
                  </button>
                </li>
              )
            );
          })}
        </ul>
      )}
      <p className="fact-note">
        Positions are estimated along mapped streets. Only trips that fit on foot have a route, so
        this is not the share of people who walk.
      </p>
    </fieldset>
  );
}
