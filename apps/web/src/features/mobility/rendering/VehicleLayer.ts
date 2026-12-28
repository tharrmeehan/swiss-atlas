/**
 * Draws all vehicles as one batch of points inside the map.
 *
 * MapLibre's own point layers would send every new position through a worker that builds tiles from
 * them. Here a frame is one buffer upload and one draw call.
 */
import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibre } from "maplibre-gl";
import { TRANSIT_MODES } from "../../../domain/contracts";
import { palettes, type Theme } from "../../map/palette";
import { ORIGIN } from "../data/timetable";
import type { SelectedVehicle, ShownSnapshot } from "../playback";

/** Symbol length in pixels by zoom, per mode in the order of `TRANSIT_MODES`. */
const ZOOMS = [6, 8, 10, 12, 14] as const;
const SIZES = [
  [5.5, 8, 13, 19, 27],
  [2.5, 4, 8, 15, 21],
  [2.4, 3.6, 6.5, 12, 18],
  [5, 8, 12, 18, 25],
  [2.5, 4.5, 8, 13, 18],
] as const;

const FLOATS = 4;
const STANDING = 8;
const SELECTED = 16;

const VERTEX = `#version 300 es
uniform mat4 u_matrix;
uniform float u_sizes[5];
uniform float u_ratio;
uniform float u_bearing;
in vec2 a_position;
in float a_heading;
in float a_kind;
flat out int v_mode;
flat out int v_standing;
flat out int v_selected;
flat out vec2 v_turn;
flat out float v_pixels;
void main() {
  int kind = int(a_kind);
  v_mode = kind & 7;
  v_standing = (kind >> 3) & 1;
  v_selected = (kind >> 4) & 1;
  float angle = a_heading + u_bearing;
  v_turn = vec2(cos(angle), sin(angle));
  float size = u_sizes[v_mode];
  if (v_selected == 1) size = max(size * 1.3, 15.0) + 8.0;
  // Room for the casing around the symbol.
  v_pixels = (size + 3.0) * u_ratio;
  gl_PointSize = v_pixels;
  gl_Position = u_matrix * vec4(a_position, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec3 u_colors[5];
uniform vec3 u_casing;
uniform vec3 u_select;
uniform vec3 u_select_casing;
uniform float u_ratio;
flat in int v_mode;
flat in int v_standing;
flat in int v_selected;
flat in vec2 v_turn;
flat in float v_pixels;
out vec4 color;

float box(vec2 p, vec2 size, float corner) {
  vec2 q = abs(p) - size + corner;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - corner;
}

void main() {
  vec2 p = (gl_PointCoord - 0.5) * v_pixels;
  // Turn the page so that the direction of travel points up.
  p = vec2(p.x * v_turn.x + p.y * v_turn.y, p.x * v_turn.y - p.y * v_turn.x);
  float ring = v_selected == 1 ? 4.0 * u_ratio : 0.0;
  float half_length = 0.5 * v_pixels - 1.5 * u_ratio - ring;
  float shape;
  if (half_length < 2.4 * u_ratio) {
    shape = length(p) - half_length;
  } else {
    // The front narrows, so the symbol shows where it is going.
    float front = max(0.0, p.y / half_length - 0.25);
    if (v_mode == 0) shape = box(p, vec2((0.36 - 0.22 * front) * half_length, half_length), 0.12 * half_length);
    else if (v_mode == 1) shape = box(p, vec2(0.3 * half_length, 0.9 * half_length), 0.28 * half_length);
    else if (v_mode == 2) shape = box(p, vec2((0.52 - 0.3 * front) * half_length, 0.75 * half_length), 0.16 * half_length);
    else if (v_mode == 3) shape = (abs(p.x) * 1.9 + abs(p.y) - half_length) / 2.15;
    else shape = max(abs(p.x) * 0.87 + p.y * 0.5, -p.y) - 0.5 * half_length;
  }
  float soft = 0.5 * u_ratio;
  float width = 1.3 * u_ratio;
  vec3 body = u_colors[v_mode];
  // A standing vehicle is an outline.
  float inner = smoothstep(-soft, soft, shape + max(1.2 * u_ratio, 0.16 * half_length));
  if (v_standing == 1) body = mix(u_casing, body, inner);
  vec3 paint = mix(body, u_casing, smoothstep(-soft, soft, shape));
  float edge = width;
  if (v_selected == 1) {
    paint = mix(paint, u_select, smoothstep(-soft, soft, shape - width));
    paint = mix(paint, u_select_casing, smoothstep(-soft, soft, shape - ring));
    edge = ring + 1.2 * u_ratio;
  }
  float alpha = 1.0 - smoothstep(-soft, soft, shape - edge);
  if (alpha < 0.01) discard;
  color = vec4(paint * alpha, alpha);
}`;

type Gl = WebGL2RenderingContext;

type Resources = {
  program: WebGLProgram;
  buffer: WebGLBuffer;
  array: WebGLVertexArrayObject;
  uniform: (name: string) => WebGLUniformLocation | null;
};

export class VehicleLayer implements CustomLayerInterface {
  readonly id = "vehicles";
  readonly type = "custom";
  #map: MapLibre | null = null;
  #gl: Resources | null = null;
  #data = new Float32Array(1024 * FLOATS);
  #count = 0;
  #changed = false;
  #theme: Theme;

  constructor(theme: Theme) {
    this.#theme = theme;
  }

  onAdd(map: MapLibre, gl: Gl): void {
    this.#map = map;
    this.#gl = createResources(gl);
    this.#changed = true;
  }

  onRemove(_map: MapLibre, gl: Gl): void {
    if (this.#gl) {
      gl.deleteProgram(this.#gl.program);
      gl.deleteBuffer(this.#gl.buffer);
      gl.deleteVertexArray(this.#gl.array);
    }
    this.#gl = null;
    this.#map = null;
  }

  setTheme(theme: Theme): void {
    this.#theme = theme;
  }

  update(snapshots: readonly ShownSnapshot[], selected: SelectedVehicle | null): void {
    const total = snapshots.reduce((sum, { snapshot }) => sum + snapshot.count, 0) + 1;
    if (total * FLOATS > this.#data.length) this.#data = new Float32Array(total * 2 * FLOATS);
    const data = this.#data;
    let offset = 0;
    for (const { mode, snapshot } of snapshots) {
      const kind = TRANSIT_MODES.indexOf(mode);
      for (let row = 0; row < snapshot.count; row++) {
        data[offset++] = snapshot.x[row]!;
        data[offset++] = snapshot.y[row]!;
        data[offset++] = snapshot.heading[row]!;
        data[offset++] = kind + snapshot.state[row]! * STANDING;
      }
    }
    if (selected) {
      const { mode, place } = selected;
      data[offset++] = place.x;
      data[offset++] = place.y;
      data[offset++] = place.heading;
      data[offset++] = TRANSIT_MODES.indexOf(mode) + place.state * STANDING + SELECTED;
    }
    this.#count = offset / FLOATS;
    this.#changed = true;
    this.#map?.triggerRepaint();
  }

  render(gl: Gl | WebGLRenderingContext, input: CustomRenderMethodInput): void {
    if (!this.#gl || !this.#map || this.#count === 0) return;
    const context = gl as Gl;
    const { program, buffer, array, uniform } = this.#gl;
    context.useProgram(program);
    context.bindVertexArray(array);
    if (this.#changed) {
      this.#changed = false;
      context.bindBuffer(context.ARRAY_BUFFER, buffer);
      context.bufferData(
        context.ARRAY_BUFFER,
        this.#data.subarray(0, this.#count * FLOATS),
        context.DYNAMIC_DRAW,
      );
    }
    const colors = palettes[this.#theme];
    const zoom = this.#map.getZoom();
    context.uniformMatrix4fv(uniform("u_matrix"), false, fromOrigin(input));
    context.uniform1fv(
      uniform("u_sizes"),
      SIZES.map((sizes) => atZoom(sizes, zoom)),
    );
    context.uniform1f(uniform("u_ratio"), this.#map.getPixelRatio());
    context.uniform1f(uniform("u_bearing"), (-this.#map.getBearing() * Math.PI) / 180);
    context.uniform3fv(
      uniform("u_colors"),
      TRANSIT_MODES.flatMap((mode) => rgb(colors.vehicles[mode])),
    );
    context.uniform3fv(uniform("u_casing"), rgb(colors.vehicleCasing));
    context.uniform3fv(uniform("u_select"), rgb(colors.select));
    context.uniform3fv(uniform("u_select_casing"), rgb(colors.selectCasing));
    context.disable(context.DEPTH_TEST);
    context.disable(context.STENCIL_TEST);
    context.enable(context.BLEND);
    context.blendFunc(context.ONE, context.ONE_MINUS_SRC_ALPHA);
    context.drawArrays(context.POINTS, 0, this.#count);
    context.bindVertexArray(null);
  }
}

/** Symbol length of a mode in pixels, also used to decide how close a click has to be. */
export function atZoom(sizes: readonly number[], zoom: number): number {
  const last = ZOOMS.length - 1;
  if (zoom <= ZOOMS[0]) return sizes[0]!;
  if (zoom >= ZOOMS[last]!) return sizes[last]!;
  const step = ZOOMS.findIndex((stop) => zoom < stop);
  const share = (zoom - ZOOMS[step - 1]!) / (ZOOMS[step]! - ZOOMS[step - 1]!);
  return sizes[step - 1]! + share * (sizes[step]! - sizes[step - 1]!);
}

/**
 * The map's matrix, moved to `ORIGIN` in 64-bit numbers. Positions relative to it then fit the 32-bit
 * numbers of the graphics card without vehicles trembling at high zoom.
 */
function fromOrigin(input: CustomRenderMethodInput): Float32Array {
  const matrix = Array.from(input.defaultProjectionData.mainMatrix as ArrayLike<number>);
  for (let row = 0; row < 4; row++) {
    matrix[12 + row]! += matrix[row]! * ORIGIN.x + matrix[4 + row]! * ORIGIN.y;
  }
  return new Float32Array(matrix);
}

const parsed = new Map<string, [number, number, number]>();

function rgb(hex: string): [number, number, number] {
  let color = parsed.get(hex);
  if (!color) {
    const value = Number.parseInt(hex.slice(1), 16);
    color = [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
    parsed.set(hex, color);
  }
  return color;
}

function createResources(gl: Gl): Resources {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("the graphics context was lost");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`vehicle shader: ${gl.getProgramInfoLog(program) ?? "unknown error"}`);
  }
  const buffer = gl.createBuffer();
  const array = gl.createVertexArray();
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const stride = FLOATS * 4;
  for (const [name, size, offset] of [
    ["a_position", 2, 0],
    ["a_heading", 1, 8],
    ["a_kind", 1, 12],
  ] as const) {
    const location = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
  }
  gl.bindVertexArray(null);
  const locations = new Map<string, WebGLUniformLocation | null>();
  return {
    program,
    buffer,
    array,
    uniform(name) {
      let location = locations.get(name);
      if (location === undefined) {
        location = gl.getUniformLocation(program, name);
        locations.set(name, location);
      }
      return location;
    },
  };
}
