import { isQuality, QUALITIES, type Quality } from "../quality";
import { QUALITY_LABEL } from "./words";

type Props = { quality: Quality; onQuality: (quality: Quality) => void };

/** Below the switch in the list of layers. */
export function BuildingSettings({ quality, onQuality }: Props) {
  return (
    <label className="layer-choice">
      <span>Detail</span>
      <select
        value={quality}
        aria-label="Detail of 3D buildings"
        onChange={({ target }) => {
          if (isQuality(target.value)) onQuality(target.value);
        }}
      >
        {QUALITIES.map((value) => (
          <option key={value} value={value}>
            {QUALITY_LABEL[value]}
          </option>
        ))}
      </select>
    </label>
  );
}
