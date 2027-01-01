import type { Palette } from "../map/palette";
import type { LayerId } from "./registry";

type Props = {
  id: LayerId;
  colors: Palette;
  /** Fill of the symbol of a service. */
  vehicle: string;
};

/** A small sample of the map symbol. Shape differs as well as colour. */
export function Swatch({ id, colors, vehicle }: Props) {
  return (
    <svg className="swatch" viewBox="0 0 36 18" aria-hidden="true">
      <rect width="36" height="18" rx="2" fill={colors.land} />
      {symbol(id, colors, vehicle)}
    </svg>
  );
}

/** Drawn heading right, in the shapes `VehicleLayer` uses. */
function shape(path: string, fill: string, colors: Palette) {
  return <path d={path} fill={fill} stroke={colors.vehicleCasing} strokeWidth="1.2" />;
}

function symbol(id: LayerId, colors: Palette, vehicle: string) {
  const curve = "M0 13C10 13 14 5 24 5h12";
  switch (id) {
    case "trains":
      return shape("M4 5.5h22q5 1 6 3.5-1 2.5-6 3.5H4z", vehicle, colors);
    case "trams":
      return shape("M10 6h16a3 3 0 0 1 0 6H10a3 3 0 0 1 0-6z", vehicle, colors);
    case "buses":
      return shape("M11 5h11l4 4-4 4H11z", vehicle, colors);
    case "ferries":
      return shape("M6 9l12-5 12 5-12 5z", vehicle, colors);
    case "cableways":
      return shape("M12 13.5 18 3.5l6 10z", vehicle, colors);
    case "cantons":
      return <path d={curve} fill="none" stroke={colors.border} strokeWidth="1.8" />;
    case "municipalities":
      return (
        <path d={curve} fill="none" stroke={colors.border} strokeWidth="1" strokeDasharray="4 2" />
      );
    case "density":
      return colors.density
        .slice(1, 5)
        .map((color, index) => (
          <rect key={color} x={index * 9} width="9" height="18" fill={color} />
        ));
    case "names":
      return (
        <text x="18" y="13.5" textAnchor="middle" fontSize="12" fontWeight="600" fill={colors.text}>
          Aa
        </text>
      );
    case "rail":
      return (
        <>
          <path d="M0 6h36" stroke={colors.rail} strokeWidth="2.6" />
          <path d="M0 13h36" stroke={colors.rail} strokeWidth="1.2" />
        </>
      );
    case "tram":
      return <path d={curve} fill="none" stroke={colors.tram} strokeWidth="1.6" />;
    case "stations":
      return (
        <>
          <path d="M0 9h36" stroke={colors.rail} strokeWidth="2" />
          <circle
            cx="18"
            cy="9"
            r="4.5"
            fill={colors.stationFill}
            stroke={colors.rail}
            strokeWidth="2"
          />
        </>
      );
    case "stops":
      return [8, 18, 28].map((x, index) => (
        <circle key={x} cx={x} cy={index === 1 ? 6 : 11} r="2.4" fill={colors.stop} />
      ));
    case "roads":
      return (
        <>
          <path d="M0 6h36" stroke={colors.road} strokeWidth="5" />
          <path d="M0 6h36" stroke={colors.roadCore} strokeWidth="2.4" />
          <path d="M0 14h36" stroke={colors.road} strokeWidth="1.6" />
        </>
      );
    case "paths":
      return (
        <>
          <path d="M0 6h36" stroke={colors.path} strokeWidth="1.8" />
          <path d="M0 13h36" stroke={colors.path} strokeWidth="1.6" strokeDasharray="4 2.5" />
        </>
      );
    case "water":
      return (
        <>
          <path d="M14 18c0-7 5-11 12-11h10v11z" fill={colors.water} />
          <path d="M0 4c8 0 10 6 17 8" fill="none" stroke={colors.waterLine} strokeWidth="1.8" />
        </>
      );
    case "landcover":
      return [colors.forest, colors.settlement, colors.rock, colors.glacier].map((color, index) => (
        <rect key={color} x={index * 9} width="9" height="18" fill={color} />
      ));
    case "relief":
      return (
        <>
          <path d="M4 18 15 4l4 14z" fill={colors.scree} />
          <path d="m15 4 14 14H19z" fill={colors.shadow} opacity="0.7" />
        </>
      );
    case "buildings":
      return (
        <>
          <path d="m8 7 9-4 10 3-9 4z" fill={colors.buildingRoof} stroke={colors.buildingShade} />
          <path d="M8 7v7l10 3v-7z" fill={colors.buildingWall} />
          <path d="M18 10v7l9-4V6z" fill={colors.buildingShade} />
        </>
      );
  }
}
