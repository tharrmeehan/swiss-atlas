import type { BuildingStatus } from "../model";
import { canRetry, STATUS_TEXT } from "./words";

type Props = {
  status: BuildingStatus;
  onRetry: () => void;
};

/**
 * On the map, where the layer list may be closed. Loading is not worth a word here. The element is
 * always there, because screen readers only announce changes inside a region they know.
 */
export function BuildingNotice({ status, onRetry }: Props) {
  const text = status === "loading" ? undefined : STATUS_TEXT[status];
  return (
    <div className="building-notice" data-shown={text !== undefined}>
      <p role="status" data-testid="building-notice">
        {text}
      </p>
      {canRetry(status) && (
        <button type="button" className="text-button" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}
