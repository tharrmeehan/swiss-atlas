/**
 * Draws everything that moves as batches of points inside the map: one layer for vehicles, one for
 * people on foot, one for simulated cars.
 *
 * MapLibre's own point layers would send every new position through a worker that builds tiles from
 * them. Here a frame is one buffer upload and one draw call.
 */
import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibre } from "maplibre-gl";
import { TRANSIT_MODES, type TransitMode } from "../../../domain/contracts";
import { bindCover, COVER_FRAGMENT, COVER_VERTEX, withCover, type Cover } from "../../map/cover";
import { palettes, type Theme } from "../../map/palette";
import { ORIGIN, type Route, type Timetable } from "../data/timetable";
import { packed, type Encoding } from "../encoding";
import type { Place, Snapshot } from "../engine/evaluate";
import { labelClasses, labelOrder, LabelQueue, SELECTED_ORDER, type LabelVehicle } from "./labels";
import { Signs, type Sign } from "./signs";

export type Mover = TransitMode | "walker" | "car";
const MOVERS: readonly Mover[] = [...TRANSIT_MODES, "walker", "car"];

/** Symbol length in pixels by zoom, in the order of `MOVERS`. */
const ZOOMS = [6, 8, 10, 12, 14, 17] as const;
const SIZES = [
  [5.5, 8, 13, 19, 27, 34],
  [2.5, 4, 8, 15, 21, 28],
  [2.4, 3.6, 6.5, 12, 18, 24],
  [5, 8, 12, 18, 25, 30],
  [2.5, 4.5, 8, 13, 18, 22],
  [2, 3, 4, 6, 9, 14],
  [2, 3, 6, 10, 15, 22],
] as const;

/** Vehicles with their timetable, which says what line they belong to. */
export type MovingGroup = { mode: Mover; snapshot: Snapshot; timetable?: Timetable };
export type SelectedMover = {
  mode: Mover;
  place: Place;
  timetable?: Timetable;
  trip?: number;
  day?: number;
};

const isScheduled = (mode: Mover): mode is TransitMode => mode !== "walker" && mode !== "car";

const FLOATS = 5;
const STANDING = 8;
const SELECTED = 16;

const VERTEX = `#version 300 es
uniform mat4 u_matrix;
uniform float u_sizes[7];
uniform float u_ratio;
uniform float u_bearing;
layout(location = 0) in vec2 a_position;
layout(location = 1) in float a_heading;
layout(location = 2) in float a_kind;
layout(location = 3) in float a_color;
uniform vec3 u_casing;
uniform vec3 u_casing_contrast;
flat out int v_mode;
flat out int v_standing;
flat out int v_selected;
flat out vec2 v_turn;
flat out float v_pixels;
flat out vec3 v_body;
flat out vec3 v_casing;
flat out int v_contrast;

float luminance(vec3 color) {
  vec3 linear = mix(color / 12.92, pow((color + 0.055) / 1.055, vec3(2.4)), step(0.04045, color));
  return dot(linear, vec3(0.2126, 0.7152, 0.0722)) + 0.05;
}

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
  int rgb = int(a_color);
  v_body = vec3((rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255) / 255.0;
  // A white bus would vanish in a white casing.
  float body = luminance(v_body);
  float casing = luminance(u_casing);
  v_contrast = max(body, casing) / min(body, casing) < 1.9 ? 1 : 0;
  v_casing = v_contrast == 1 ? u_casing_contrast : u_casing;
  gl_Position = u_matrix * vec4(a_position, 0.0, 1.0);
#ifdef COVER
  place_for_cover();
#endif
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec3 u_select;
uniform vec3 u_select_casing;
uniform float u_ratio;
flat in int v_mode;
flat in int v_standing;
flat in int v_selected;
flat in vec2 v_turn;
flat in float v_pixels;
flat in vec3 v_body;
flat in vec3 v_casing;
flat in int v_contrast;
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
    else if (v_mode == 5) shape = length(p) - half_length;
    else if (v_mode == 6) shape = box(p, vec2((0.5 - 0.34 * front) * half_length, 0.92 * half_length), 0.2 * half_length);
    else shape = max(abs(p.x) * 0.87 + p.y * 0.5, -p.y) - 0.5 * half_length;
  }
  float soft = 0.5 * u_ratio;
  // Around the dots of the national map, a full casing would outweigh the colour itself.
  float width = (v_contrast == 1 && half_length < 4.0 * u_ratio ? 0.6 : 1.3) * u_ratio;
  vec3 body = v_body;
  // A standing vehicle is an outline.
  float inner = smoothstep(-soft, soft, shape + max(1.2 * u_ratio, 0.16 * half_length));
  if (v_standing == 1) body = mix(v_casing, body, inner);
  vec3 paint = mix(body, v_casing, smoothstep(-soft, soft, shape));
  float edge = width;
  if (v_selected == 1) {
    paint = mix(paint, u_select, smoothstep(-soft, soft, shape - width));
    paint = mix(paint, u_select_casing, smoothstep(-soft, soft, shape - ring));
    edge = ring + 1.2 * u_ratio;
  }
  float alpha = 1.0 - smoothstep(-soft, soft, shape - edge);
#ifdef COVER
  // Whoever follows one vehicle must not lose it behind a roof.
  if (v_selected == 0) alpha *= uncovered();
#endif
  if (alpha < 0.01) discard;
  color = vec4(paint * alpha, alpha);
}`;

type Gl = WebGL2RenderingContext;

export type Program = {
  program: WebGLProgram;
  uniform: (name: string) => WebGLUniformLocation | null;
};

type Resources = Program & {
  buffer: WebGLBuffer;
  array: WebGLVertexArrayObject;
  /** The same symbols, faded behind buildings. Made when the first building is drawn. */
  covered: Program | null;
};

/** Space between two signs. In the view of the whole country they would hide it. */
const signGap = (zoom: number) => (zoom < 9 ? 14 : zoom < 11 ? 6 : 2);

export class VehicleLayer implements CustomLayerInterface {
  readonly id: string;
  readonly type = "custom";
  /** The signs of the lines are a layer of their own, because they lie above all place names. */
  readonly signs: CustomLayerInterface;
  #map: MapLibre | null = null;
  #gl: Resources | null = null;
  /** Made for the first sign. Walkers never need one. */
  #signs: Signs | null = null;
  #data = new Float32Array(1024 * FLOATS);
  #count = 0;
  #changed = false;
  #theme: Theme;
  #encoding: Encoding | null = null;
  #groups: readonly MovingGroup[] = [];
  #selected: SelectedMover | null = null;
  #cover: Cover | null = null;

  /** Pixels per unit the pictures of the signs were drawn for. */
  #ratio = 1;
  readonly #queue = new LabelQueue();
  readonly #classes = new WeakMap<Timetable, Int8Array>();
  /** Signs on the map, by trip and day. */
  readonly #shown = new Set<number>();
  /** What `LabelQueue` calls an item: vehicles and signs of the current frame. */
  readonly #vehicles: LabelVehicle[] = [];
  readonly #pictures: Sign[] = [];
  /** Places of the signs in pixels, for clicks. */
  readonly #placed: { item: number; left: number; top: number }[] = [];

  constructor(id: string, theme: Theme) {
    this.id = id;
    this.#theme = theme;
    this.signs = {
      id: `${id}-signs`,
      type: "custom",
      render: (gl, input) => {
        this.#renderSigns(gl, input);
      },
    };
  }

  onAdd(map: MapLibre, gl: Gl): void {
    // Loading the map again adds the layer to a new style without removing it from the old one.
    this.#release(gl);
    this.#map = map;
    this.#gl = createResources(gl);
    this.#changed = true;
    // Pictures drawn before the font arrived show another one.
    void document.fonts.load('650 11px "Instrument Sans Variable"').then(() => {
      this.#signs?.clear();
      if (this.#count > 0) this.#map?.triggerRepaint();
    });
  }

  onRemove(_map: MapLibre, gl: Gl): void {
    this.#release(gl);
    this.#map = null;
  }

  #release(gl: Gl): void {
    if (this.#gl) {
      gl.deleteProgram(this.#gl.program);
      if (this.#gl.covered) gl.deleteProgram(this.#gl.covered.program);
      gl.deleteBuffer(this.#gl.buffer);
      gl.deleteVertexArray(this.#gl.array);
    }
    this.#signs?.destroy();
    this.#gl = null;
    this.#signs = null;
  }

  setTheme(theme: Theme): void {
    if (theme === this.#theme) return;
    this.#theme = theme;
    this.#signs?.clear();
    this.#fill();
  }

  /** What can stand in front, or `null`. */
  setCover(cover: Cover | null): void {
    this.#cover = cover;
  }

  /** New colours for the vehicles that are there. Positions are not calculated again. */
  setEncoding(encoding: Encoding): void {
    this.#encoding = encoding;
    this.#signs?.clear();
    this.#fill();
  }

  update(groups: readonly MovingGroup[], selected: SelectedMover | null): void {
    this.#groups = groups;
    this.#selected = selected;
    this.#fill();
  }

  /** The vehicle whose sign is at a point of the screen. */
  signAt(x: number, y: number): LabelVehicle | null {
    const ratio = this.#ratio;
    for (const { item, left, top } of this.#placed) {
      const { width, height } = this.#pictures[item]!;
      const [right, bottom] = [(left + width) / ratio, (top + height) / ratio];
      if (x >= left / ratio && x <= right && y >= top / ratio && y <= bottom) {
        return this.#vehicles[item]!;
      }
    }
    return null;
  }

  #fill(): void {
    const total = this.#groups.reduce((sum, { snapshot }) => sum + snapshot.count, 0) + 1;
    if (total * FLOATS > this.#data.length) this.#data = new Float32Array(total * 2 * FLOATS);
    const data = this.#data;
    let offset = 0;
    for (const { mode, snapshot, timetable } of this.#groups) {
      const kind = MOVERS.indexOf(mode);
      const plain = this.#plain(mode);
      const fills = (timetable && this.#encoding?.fills(timetable)) ?? null;
      for (let row = 0; row < snapshot.count; row++) {
        const state = snapshot.state[row]!;
        data[offset++] = snapshot.x[row]!;
        data[offset++] = snapshot.y[row]!;
        data[offset++] = snapshot.heading[row]!;
        data[offset++] = kind + state * STANDING;
        data[offset++] =
          fills && timetable ? fills[routeOf(timetable, snapshot.trip[row]!) * 2 + state]! : plain;
      }
    }
    if (this.#selected) {
      const { mode, place, timetable, trip } = this.#selected;
      const fills = (timetable && this.#encoding?.fills(timetable)) ?? null;
      data[offset++] = place.x;
      data[offset++] = place.y;
      data[offset++] = place.heading;
      data[offset++] = MOVERS.indexOf(mode) + place.state * STANDING + SELECTED;
      data[offset++] =
        fills && timetable && trip !== undefined
          ? fills[routeOf(timetable, trip) * 2 + place.state]!
          : this.#plain(mode);
    }
    // Nothing before and nothing now. A repaint would only keep a loading map from settling.
    if (offset === 0 && this.#count === 0) return;
    this.#count = offset / FLOATS;
    this.#changed = true;
    this.#map?.triggerRepaint();
  }

  #plain(mode: Mover): number {
    const colors = palettes[this.#theme];
    // The colour that being on the way has in every chart of the population.
    if (mode === "car") return packed(colors.car);
    return packed(mode === "walker" ? colors.states[5] : colors.vehicles[mode]);
  }

  render(gl: Gl | WebGLRenderingContext, input: CustomRenderMethodInput): void {
    if (!this.#gl || !this.#map || this.#count === 0) return;
    const context = gl as Gl;
    const { buffer, array } = this.#gl;
    const depth = this.#cover?.depth() ?? null;
    const { program, uniform } = depth
      ? (this.#gl.covered ??= createProgram(
          context,
          withCover(VERTEX, COVER_VERTEX),
          withCover(FRAGMENT, COVER_FRAGMENT),
        ))
      : this.#gl;
    context.useProgram(program);
    if (depth) bindCover(context, depth, uniform);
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
    context.uniform1f(uniform("u_ratio"), pixelRatio(context));
    context.uniform1f(uniform("u_bearing"), (-this.#map.getBearing() * Math.PI) / 180);
    context.uniform3fv(uniform("u_casing"), rgb(colors.vehicleCasing));
    context.uniform3fv(uniform("u_casing_contrast"), rgb(colors.vehicleCasingContrast));
    context.uniform3fv(uniform("u_select"), rgb(colors.select));
    context.uniform3fv(uniform("u_select_casing"), rgb(colors.selectCasing));
    blend(context);
    context.drawArrays(context.POINTS, 0, this.#count);
    context.bindVertexArray(null);
  }

  #renderSigns(gl: Gl, input: CustomRenderMethodInput): void {
    this.#placed.length = 0;
    if (!this.#gl || !this.#map || !this.#encoding || this.#count === 0) return;
    const zoom = this.#map.getZoom();
    const sizes = SIZES.map((size) => atZoom(size, zoom));
    const signs = (this.#signs ??= new Signs(gl, (vertex, fragment) =>
      compile(gl, vertex, fragment),
    ));
    this.#placeSigns(this.#encoding, signs, fromOrigin(input), zoom, sizes, gl);
    blend(gl);
    signs.draw(gl.drawingBufferWidth, gl.drawingBufferHeight);
  }

  /** Signs of the lines above their vehicles, as many as fit without covering each other. */
  #placeSigns(
    encoding: Encoding,
    signs: Signs,
    matrix: Float32Array,
    zoom: number,
    sizes: readonly number[],
    gl: Gl,
  ): void {
    const ratio = pixelRatio(gl);
    if (ratio !== this.#ratio) {
      this.#ratio = ratio;
      signs.clear();
    }
    const [width, height] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    const colors = palettes[this.#theme];
    const sign = { paper: colors.vehicleCasing, ink: colors.text };
    const paint = (route: Route, mode: TransitMode) => encoding.paint(route, mode);
    const queue = this.#queue;
    const add = (
      order: number,
      mode: TransitMode,
      timetable: Timetable,
      trip: number,
      day: number,
      x: number,
      y: number,
      size: number,
    ) => {
      const w = matrix[3]! * x + matrix[7]! * y + matrix[15]!;
      const left = ((matrix[0]! * x + matrix[4]! * y + matrix[12]!) / w + 1) * 0.5 * width;
      const top = (1 - (matrix[1]! * x + matrix[5]! * y + matrix[13]!) / w) * 0.5 * height;
      if (w <= 0 || left < 0 || top < 0 || left > width || top > height) return;
      const route = routeOf(timetable, trip);
      const picture = signs.sign(timetable, route, paint, sign, ratio);
      queue.add(
        order,
        this.#vehicles.length,
        Math.round(left - picture.width / 2),
        Math.round(top - (size / 2 + 2) * ratio - picture.height),
        picture.width,
        picture.height,
      );
      this.#vehicles.push({ mode, trip, day });
      this.#pictures.push(picture);
    };

    const collect = () => {
      queue.clear();
      this.#vehicles.length = 0;
      this.#pictures.length = 0;
      const selected = this.#selected;
      if (selected?.timetable && isScheduled(selected.mode) && selected.trip !== undefined) {
        const { mode, timetable, trip, place, day = 0 } = selected;
        if (this.#classesOf(timetable)[routeOf(timetable, trip)]! >= 0) {
          const size = Math.max(sizes[MOVERS.indexOf(mode)]! * 1.3, 15) + 8;
          add(SELECTED_ORDER, mode, timetable, trip, day, place.x, place.y, size);
        }
      }
      for (const { mode, snapshot, timetable } of this.#groups) {
        if (!timetable || !isScheduled(mode)) continue;
        const kind = MOVERS.indexOf(mode);
        const classes = this.#classesOf(timetable);
        for (let row = 0; row < snapshot.count; row++) {
          const trip = snapshot.trip[row]!;
          const day = snapshot.day[row]!;
          const service = classes[routeOf(timetable, trip)]!;
          const order = labelOrder(service, zoom, this.#shown.has(signKey(kind, trip, day)));
          if (order < 0) continue;
          if (selected?.mode === mode && selected.trip === trip && selected.day === day) continue;
          add(order, mode, timetable, trip, day, snapshot.x[row]!, snapshot.y[row]!, sizes[kind]!);
        }
      }
    };
    const { generation } = signs;
    collect();
    // The texture was full and began anew. Pictures from before that would show other lines.
    if (signs.generation !== generation) collect();

    this.#shown.clear();
    signs.begin();
    queue.settle(width, height, signGap(zoom) * ratio, (item, left, top) => {
      const { mode, trip, day } = this.#vehicles[item]!;
      this.#shown.add(signKey(MOVERS.indexOf(mode), trip, day));
      this.#placed.push({ item, left, top });
      signs.add(this.#pictures[item]!, left, top);
    });
  }

  #classesOf(timetable: Timetable): Int8Array {
    let classes = this.#classes.get(timetable);
    if (!classes) {
      classes = labelClasses(timetable.routes);
      this.#classes.set(timetable, classes);
    }
    return classes;
  }
}

/** MapLibre draws very large windows at a lower resolution than the screen has. */
export function pixelRatio(gl: Gl): number {
  const { clientWidth } = gl.canvas as HTMLCanvasElement;
  return clientWidth > 0 ? gl.drawingBufferWidth / clientWidth : 1;
}

/** Flat on top of the map, for colours that are already multiplied with their opacity. */
export function blend(gl: Gl): void {
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.STENCIL_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
}

const routeOf = ({ journeys, trips }: Timetable, trip: number): number =>
  journeys.route[trips.journey[trip]!]!;

/** One number per trip and service day. A year has fewer than 512 days, and there are six kinds. */
const signKey = (kind: number, trip: number, day: number) => (trip * 512 + day) * 8 + kind;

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
export function fromOrigin(input: CustomRenderMethodInput): Float32Array {
  const matrix = Array.from(input.defaultProjectionData.mainMatrix as ArrayLike<number>);
  for (let row = 0; row < 4; row++) {
    matrix[12 + row]! += matrix[row]! * ORIGIN.x + matrix[4 + row]! * ORIGIN.y;
  }
  return new Float32Array(matrix);
}

const parsed = new Map<string, [number, number, number]>();

export function rgb(hex: string): [number, number, number] {
  let color = parsed.get(hex);
  if (!color) {
    const value = Number.parseInt(hex.slice(1), 16);
    color = [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
    parsed.set(hex, color);
  }
  return color;
}

export function compile(gl: Gl, vertex: string, fragment: string): WebGLProgram {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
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
  return program;
}

function createResources(gl: Gl): Resources {
  const buffer = gl.createBuffer();
  const array = gl.createVertexArray();
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const stride = FLOATS * 4;
  // Position, heading, kind and colour, in the order of the shader.
  for (const [location, size, offset] of [
    [0, 2, 0],
    [1, 1, 8],
    [2, 1, 12],
    [3, 1, 16],
  ] as const) {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
  }
  gl.bindVertexArray(null);
  return { ...createProgram(gl, VERTEX, FRAGMENT), buffer, array, covered: null };
}

/** A program that remembers where its uniforms are. */
export function createProgram(gl: Gl, vertex: string, fragment: string): Program {
  const program = compile(gl, vertex, fragment);
  const locations = new Map<string, WebGLUniformLocation | null>();
  return {
    program,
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
