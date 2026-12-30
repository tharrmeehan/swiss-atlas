/**
 * Draws a quarter of a million cars as points.
 *
 * The graphics card gets every car with its place at two moments and moves it between them, so the
 * positions have to be sent only about ten times a second.
 */
import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibre } from "maplibre-gl";
import { palettes, type Theme } from "../../map/palette";
import {
  atZoom,
  blend,
  compile,
  fromOrigin,
  pixelRatio,
  rgb,
} from "../../mobility/rendering/VehicleLayer";
import type { Frame } from "../engine/fleet";

/** Diameter in pixels, over the zoom levels 6, 8, 10, 12, 14 and 17. */
const SIZES = [1.1, 1.5, 2.6, 4.6, 8, 15] as const;
/** From here on, a car is long enough to show where it is going. */
const LONG_ZOOM = 12.5;

const VERTEX = `#version 300 es
uniform mat4 u_matrix;
uniform float u_mix;
uniform float u_size;
uniform float u_bearing;
uniform vec3 u_moving;
uniform vec3 u_waiting;
in vec4 a_places;
in float a_state;
flat out vec3 v_color;
flat out vec2 v_turn;
flat out float v_directed;
void main() {
  vec2 step = a_places.zw - a_places.xy;
  float moved = length(step);
  v_directed = moved > 0.0 ? 1.0 : 0.0;
  float angle = moved > 0.0 ? atan(step.x, -step.y) + u_bearing : 0.0;
  v_turn = vec2(cos(angle), sin(angle));
  v_color = a_state > 1.5 ? u_waiting : u_moving;
  gl_PointSize = u_size;
  gl_Position = u_matrix * vec4(mix(a_places.xy, a_places.zw, u_mix), 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform float u_size;
uniform float u_long;
uniform float u_opacity;
uniform vec3 u_casing;
flat in vec3 v_color;
flat in vec2 v_turn;
flat in float v_directed;
out vec4 color;
void main() {
  vec2 p = (gl_PointCoord - 0.5) * u_size;
  p = vec2(p.x * v_turn.x + p.y * v_turn.y, p.x * v_turn.y - p.y * v_turn.x);
  float slim = mix(1.0, 0.55, u_long * v_directed);
  float radius = 0.5 * u_size * slim;
  float reach = 0.5 * u_size - radius;
  float away = length(vec2(p.x, p.y - clamp(p.y, -reach, reach))) - radius;
  float cover = u_size < 3.0 ? 1.0 : clamp(0.5 - away, 0.0, 1.0);
  float body = clamp(-0.5 - away + (u_size < 7.0 ? 1.0 : 0.0), 0.0, 1.0);
  vec3 shade = mix(u_casing, v_color, u_size < 7.0 ? 1.0 : body);
  float alpha = cover * u_opacity;
  if (alpha <= 0.0) discard;
  color = vec4(shade * alpha, alpha);
}`;

type Gl = WebGL2RenderingContext;
type Resources = {
  program: WebGLProgram;
  places: WebGLBuffer;
  states: WebGLBuffer;
  array: WebGLVertexArrayObject;
};

export class CrowdLayer implements CustomLayerInterface {
  readonly id = "crowd";
  readonly type = "custom";
  readonly renderingMode = "2d";
  #map: MapLibre | null = null;
  #gl: Resources | null = null;
  #theme: Theme;
  #frame: Frame | null = null;
  #mix = 0;
  #changed = false;

  constructor(theme: Theme) {
    this.#theme = theme;
  }

  setTheme(theme: Theme): void {
    this.#theme = theme;
    this.#map?.triggerRepaint();
  }

  /** `now` lies between the two moments of the frame. */
  update(frame: Frame | null, now: number): void {
    if (frame === null && this.#frame === null) return;
    if (frame !== this.#frame) {
      this.#frame = frame;
      this.#changed = true;
    }
    this.#mix =
      frame && frame.to > frame.from
        ? Math.min(1, (now - frame.from) / (frame.to - frame.from))
        : 0;
    this.#map?.triggerRepaint();
  }

  onAdd(map: MapLibre, gl: Gl | WebGLRenderingContext): void {
    this.#map = map;
    this.#gl = createResources(gl as Gl);
    this.#changed = true;
  }

  onRemove(_map: MapLibre, gl: Gl | WebGLRenderingContext): void {
    const context = gl as Gl;
    if (this.#gl) {
      context.deleteProgram(this.#gl.program);
      context.deleteBuffer(this.#gl.places);
      context.deleteBuffer(this.#gl.states);
      context.deleteVertexArray(this.#gl.array);
    }
    this.#gl = null;
    this.#map = null;
  }

  render(gl: Gl | WebGLRenderingContext, input: CustomRenderMethodInput): void {
    const frame = this.#frame;
    if (!this.#gl || !this.#map || !frame || frame.count === 0) return;
    const context = gl as Gl;
    const { program, places, states, array } = this.#gl;
    context.useProgram(program);
    context.bindVertexArray(array);
    if (this.#changed) {
      this.#changed = false;
      context.bindBuffer(context.ARRAY_BUFFER, places);
      context.bufferData(
        context.ARRAY_BUFFER,
        frame.places.subarray(0, frame.count * 4),
        context.DYNAMIC_DRAW,
      );
      context.bindBuffer(context.ARRAY_BUFFER, states);
      context.bufferData(
        context.ARRAY_BUFFER,
        frame.state.subarray(0, frame.count),
        context.DYNAMIC_DRAW,
      );
    }
    const colors = palettes[this.#theme];
    const zoom = this.#map.getZoom();
    const uniform = (name: string) => context.getUniformLocation(program, name);
    context.uniformMatrix4fv(uniform("u_matrix"), false, fromOrigin(input));
    context.uniform1f(uniform("u_mix"), this.#mix);
    context.uniform1f(uniform("u_size"), Math.max(1, atZoom(SIZES, zoom) * pixelRatio(context)));
    context.uniform1f(uniform("u_long"), Math.min(1, Math.max(0, zoom - LONG_ZOOM)));
    context.uniform1f(uniform("u_opacity"), Math.min(1, 0.55 + Math.max(0, zoom - 7) * 0.12));
    context.uniform1f(uniform("u_bearing"), (-this.#map.getBearing() * Math.PI) / 180);
    context.uniform3fv(uniform("u_moving"), rgb(colors.car));
    context.uniform3fv(uniform("u_waiting"), rgb(colors.carWait[3]));
    context.uniform3fv(uniform("u_casing"), rgb(colors.vehicleCasing));
    blend(context);
    context.drawArrays(context.POINTS, 0, frame.count);
    context.bindVertexArray(null);
  }
}

function createResources(gl: Gl): Resources {
  const program = compile(gl, VERTEX, FRAGMENT);
  const [places, states] = [gl.createBuffer(), gl.createBuffer()];
  const array = gl.createVertexArray();
  gl.bindVertexArray(array);
  for (const [name, buffer, size, type] of [
    ["a_places", places, 4, gl.FLOAT],
    ["a_state", states, 1, gl.UNSIGNED_BYTE],
  ] as const) {
    const location = gl.getAttribLocation(program, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, type, false, 0, 0);
  }
  gl.bindVertexArray(null);
  return { program, places, states, array };
}
