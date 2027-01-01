/** The part of the country to show buildings in, in units of the map. */
export type Box = readonly [west: number, north: number, east: number, south: number];
export type Point = readonly [x: number, y: number];

export type View = {
  /** What the camera looks at. Nearer buildings come first. */
  readonly centre: Point;
  /** The ground in the window: four corners in order, a trapezium when the map is tilted. */
  readonly corners: readonly [Point, Point, Point, Point];
  /** Nothing farther from the centre than this is loaded. */
  readonly reach: number;
  /** Width of a pixel at the centre. */
  readonly pixel: number;
  /** Room around the window for buildings that stand outside and lean in, and for short moves. */
  readonly margin: number;
};

export function distanceTo([west, north, east, south]: Box, [x, y]: Point): number {
  return Math.hypot(Math.max(west - x, 0, x - east), Math.max(north - y, 0, y - south));
}

export function inView(box: Box, view: View): boolean {
  if (distanceTo(box, view.centre) > view.reach) return false;
  const { corners, margin } = view;
  const [west, north, east, south] = box;
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  if (
    west > Math.max(...xs) + margin ||
    east < Math.min(...xs) - margin ||
    north > Math.max(...ys) + margin ||
    south < Math.min(...ys) - margin
  ) {
    return false;
  }
  // A side of the window with the whole box behind it separates the two.
  return corners.every(([ax, ay], index) => {
    const [bx, by] = corners[(index + 1) % 4]!;
    const length = Math.hypot(bx - ax, by - ay);
    if (length === 0) return true;
    const [nx, ny] = [(by - ay) / length, (ax - bx) / length];
    const inside = Math.sign((view.centre[0] - ax) * nx + (view.centre[1] - ay) * ny);
    const nearest = Math.max(
      ...[west, east].flatMap((x) =>
        [north, south].map((y) => ((x - ax) * nx + (y - ay) * ny) * inside),
      ),
    );
    return nearest >= -margin;
  });
}
