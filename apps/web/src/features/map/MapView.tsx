import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useEffectEvent, useRef } from "react";
import type { Camera } from "../../app/url";
import { MapController, type MapEvents, type Padding } from "./controller";
import type { MapStyleState } from "./style";

type Props = MapEvents & {
  style: MapStyleState;
  initialCamera: Camera | undefined;
  padding: () => Padding;
  onController: (controller: MapController | null) => void;
  onUnsupported: () => void;
};

export function MapView(props: Props) {
  const { style } = props;
  const container = useRef<HTMLDivElement>(null);
  const controller = useRef<MapController>(null);

  // Effect events always see the latest props, so the map is created once and never re-created.
  const onReady = useEffectEvent(props.onReady);
  const onSelect = useEffectEvent(props.onSelect);
  const onCamera = useEffectEvent(props.onCamera);
  const onSourceError = useEffectEvent(props.onSourceError);
  const onFollowEnd = useEffectEvent(props.onFollowEnd);
  const onController = useEffectEvent(props.onController);
  const onUnsupported = useEffectEvent(props.onUnsupported);
  const initial = useEffectEvent(() => ({
    style: props.style,
    camera: props.initialCamera,
    padding: props.padding(),
  }));

  useEffect(() => {
    if (!container.current) return;
    const { style, camera, padding } = initial();
    let instance: MapController;
    try {
      instance = new MapController(container.current, style, camera, padding, {
        onReady: () => {
          onReady();
        },
        onSelect: (selection) => {
          onSelect(selection);
        },
        onCamera: (next) => {
          onCamera(next);
        },
        onSourceError: (tileset) => {
          onSourceError(tileset);
        },
        onFollowEnd: () => {
          onFollowEnd();
        },
      });
    } catch (error) {
      console.error("The map could not start", error);
      onUnsupported();
      return;
    }
    controller.current = instance;
    onController(instance);
    return () => {
      controller.current = null;
      onController(null);
      instance.destroy();
    };
  }, []);

  useEffect(() => {
    controller.current?.update(style);
  }, [style]);

  return <div ref={container} className="map" data-testid="map" />;
}
