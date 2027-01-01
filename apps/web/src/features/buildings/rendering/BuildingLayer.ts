/**
 * Draws the buildings inside the map.
 *
 * They go into a picture of their own first and are laid over the ground as a whole. The map keeps
 * its depth and stencil, the picture is used again while the camera stands still, and all buildings
 * can fade together without showing what is behind their walls.
 */
import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibre } from "maplibre-gl";
import type { Cover } from "../../map/cover";
import { palettes, type Theme } from "../../map/palette";
import { blend, createProgram, rgb, type Program } from "../../mobility/rendering/VehicleLayer";
import type { BuildingMesh } from "../engine/mesh";
import type { Preset } from "../quality";

const VERTEX = `#version 300 es
uniform mat4 u_matrix;
uniform vec3 u_metres;
layout(location = 0) in vec3 a_position;
out highp vec3 v_place;
void main() {
  v_place = a_position * u_metres;
  gl_Position = u_matrix * vec4(a_position, 1.0);
}`;

/**
 * The source has no colours worth showing, so form is all there is. Light comes from the west-south-
 * west: with north up, the walls in view face south and would lie in shade otherwise.
 */
const FRAGMENT = `#version 300 es
precision highp float;
uniform vec3 u_roof;
uniform vec3 u_wall;
uniform vec3 u_shade;
uniform vec3 u_focus;
in highp vec3 v_place;
out vec4 color;
const vec3 SUN = vec3(-0.56, -0.36, 0.75);
void main() {
  // South is positive on the map. Turned around, the corner of two edges points to the viewer.
  vec3 place = vec3(v_place.x, -v_place.y, v_place.z);
  vec3 across = cross(dFdx(place), dFdy(place));
  float size = length(across);
  vec3 normal = size > 0.0 ? across / size : vec3(0.0, 0.0, 1.0);
  float light = dot(normal, SUN);
  vec3 roof = mix(u_wall, u_roof, clamp(0.25 + light, 0.0, 1.0));
  vec3 wall = mix(u_shade, u_wall, clamp(0.5 + 0.6 * light, 0.0, 1.0));
  // Walls are a little darker where they meet the ground.
  wall *= mix(0.9, 1.0, smoothstep(0.0, 8.0, place.z));
  float alpha = 1.0 - smoothstep(0.82 * u_focus.z, u_focus.z, distance(v_place.xy, u_focus.xy));
  // What cannot be seen must not cover anything either.
  if (alpha <= 0.0) discard;
  color = vec4(mix(wall, roof, smoothstep(0.25, 0.4, abs(normal.z))) * alpha, alpha);
}`;

const COVER_ALL = `#version 300 es
out vec2 v_at;
void main() {
  v_at = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0;
  gl_Position = vec4(v_at * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Lays the picture over the map. A faint line where the distance jumps tells roofs apart. */
const PASTE = `#version 300 es
precision highp float;
uniform sampler2D u_picture;
uniform highp sampler2D u_depth;
uniform float u_opacity;
uniform vec2 u_range;
in vec2 v_at;
out vec4 color;
float away(ivec2 offset) {
  ivec2 size = textureSize(u_depth, 0);
  float depth = texelFetch(u_depth, clamp(ivec2(v_at * vec2(size)) + offset, ivec2(0), size - 1), 0).r;
  return u_range.x * u_range.y / (u_range.y - depth * (u_range.y - u_range.x));
}
void main() {
  color = texture(u_picture, v_at);
  if (color.a == 0.0) discard;
  float here = away(ivec2(0));
  float across = away(ivec2(1, 0)) + away(ivec2(-1, 0)) - 2.0 * here;
  float along = away(ivec2(0, 1)) + away(ivec2(0, -1)) - 2.0 * here;
  float jump = max(across, along) / here;
  color.rgb *= 1.0 - 0.22 * smoothstep(0.003, 0.009, jump);
  color *= u_opacity;
}`;

type Gl = WebGL2RenderingContext;

type Drawable = {
  readonly mesh: Pick<BuildingMesh, "origin" | "step" | "metre">;
  readonly array: WebGLVertexArrayObject;
  readonly buffers: readonly WebGLBuffer[];
  readonly count: number;
  readonly type: number;
};

type Picture = {
  readonly width: number;
  readonly height: number;
  readonly samples: number;
  readonly color: WebGLTexture;
  readonly depth: WebGLTexture;
  /** Holds both textures. */
  readonly frame: WebGLFramebuffer;
  /** With several samples per pixel. Drawn into first, when there is one. */
  readonly fine: { frame: WebGLFramebuffer; buffers: readonly WebGLRenderbuffer[] } | null;
};

/** Bytes sent to the graphics card per frame, so that arriving tiles do not stop the map. */
const UPLOAD_BYTES = 3_000_000;
const SAMPLES = 4;
/** Above this, pixels are too small to see steps in an edge. */
const SHARP_RATIO = 1.5;

export type Focus = { readonly centre: readonly [number, number]; readonly reach: number };

export type LayerEvents = {
  /** Buildings are on the screen now, or none any more. */
  onDrawn: (drawn: boolean) => void;
  /** A frame in which buildings were drawn anew. */
  onFrame: (now: number) => void;
  /** The graphics card has forgotten everything. */
  onLost: () => void;
};

export class BuildingLayer implements CustomLayerInterface, Cover {
  readonly id = "buildings";
  readonly type = "custom";
  readonly renderingMode = "2d";
  readonly #events: LayerEvents;
  #map: MapLibre | null = null;
  #gl: Gl | null = null;
  #solid: Program | null = null;
  #paste: Program | null = null;
  #empty: WebGLVertexArrayObject | null = null;
  #picture: Picture | null = null;
  readonly #arrived = new Map<number, BuildingMesh>();
  readonly #drawables = new Map<number, Drawable>();
  #wanted: readonly number[] = [];
  /** What the last picture shows. */
  #shown: readonly number[] = [];
  #matrix: readonly number[] = [];
  #stale = true;
  #drawn = false;
  #theme: Theme;
  #opacity = 1;
  #preset: Preset;
  #focus: Focus = { centre: [0, 0], reach: 1 };
  /** Distance of the nearest and the farthest thing a picture can show. */
  #range: readonly [near: number, far: number] = [1, 2];

  constructor(theme: Theme, preset: Preset, events: LayerEvents) {
    this.#theme = theme;
    this.#preset = preset;
    this.#events = events;
  }

  // --- what to show ---------------------------------------------------------------------------

  setTheme(theme: Theme): void {
    if (theme === this.#theme) return;
    this.#theme = theme;
    this.#redraw();
  }

  setOpacity(opacity: number): void {
    if (opacity === this.#opacity) return;
    this.#opacity = opacity;
    this.#map?.triggerRepaint();
  }

  setPreset(preset: Preset): void {
    this.#preset = preset;
    this.#redraw();
  }

  /** Buildings fade towards the edge of what is loaded. */
  setFocus(focus: Focus): void {
    this.#focus = focus;
    this.#redraw();
  }

  add(id: number, mesh: BuildingMesh): void {
    this.#arrived.set(id, mesh);
    this.#map?.triggerRepaint();
  }

  show(ids: readonly number[]): void {
    this.#wanted = ids;
    this.#redraw();
  }

  drop(ids: readonly number[]): void {
    for (const id of ids) {
      this.#arrived.delete(id);
      const drawable = this.#drawables.get(id);
      if (!drawable) continue;
      this.#drawables.delete(id);
      if (this.#gl) release(this.#gl, drawable);
    }
    this.#shown = this.#shown.filter((id) => this.#drawables.has(id));
    this.#redraw();
  }

  depth(): WebGLTexture | null {
    return this.#drawn ? (this.#picture?.depth ?? null) : null;
  }

  // --- life in the map ------------------------------------------------------------------------

  onAdd(map: MapLibre, gl: Gl | WebGLRenderingContext): void {
    this.#map = map;
    const context = gl as Gl;
    // A new style adds the layer again. Its buffers are still there, unless the context was lost.
    if (this.#gl === context && this.#solid && context.isProgram(this.#solid.program)) return;
    const lost = this.#gl !== null;
    // Meshes can arrive before a map that is being loaded takes the layer. They wait.
    if (lost) this.#forget();
    this.#gl = context;
    this.#solid = createProgram(context, VERTEX, FRAGMENT);
    this.#paste = createProgram(context, COVER_ALL, PASTE);
    this.#empty = context.createVertexArray();
    if (lost) this.#events.onLost();
  }

  onRemove(): void {
    // Also called when the map gets a new style, where the layer comes back. See `destroy`.
    this.#map = null;
  }

  /** Gives everything back. The layer cannot be used again. */
  destroy(): void {
    const gl = this.#gl;
    if (gl) {
      for (const drawable of this.#drawables.values()) release(gl, drawable);
      if (this.#picture) releasePicture(gl, this.#picture);
      if (this.#solid) gl.deleteProgram(this.#solid.program);
      if (this.#paste) gl.deleteProgram(this.#paste.program);
      gl.deleteVertexArray(this.#empty);
    }
    this.#forget();
    this.#gl = null;
  }

  #forget(): void {
    this.#arrived.clear();
    this.#drawables.clear();
    this.#shown = [];
    this.#wanted = [];
    this.#picture = null;
    this.#solid = null;
    this.#paste = null;
    this.#empty = null;
    this.#drawn = false;
    this.#stale = true;
  }

  #redraw(): void {
    this.#stale = true;
    this.#map?.triggerRepaint();
  }

  // --- drawing --------------------------------------------------------------------------------

  /** Before the map draws itself. Only a new camera or new buildings need a new picture. */
  prerender(_: Gl | WebGLRenderingContext, input: CustomRenderMethodInput): void {
    const gl = this.#gl;
    if (!gl || !this.#solid) return;
    this.#upload(gl);
    const matrix = Array.from(input.defaultProjectionData.mainMatrix as ArrayLike<number>);
    const moved = matrix.some((value, at) => value !== this.#matrix[at]);
    const size = this.#sizeOf(gl);
    if (!moved && !this.#stale && samePicture(this.#picture, size)) return;
    this.#matrix = matrix;
    this.#range = [input.nearZ, input.farZ];
    this.#stale = false;
    this.#shown = this.#ready();
    if (this.#shown.length === 0) {
      // A picture of the whole window is the largest thing buildings keep.
      if (this.#picture) releasePicture(gl, this.#picture);
      this.#picture = null;
      return;
    }
    if (!samePicture(this.#picture, size)) {
      if (this.#picture) releasePicture(gl, this.#picture);
      this.#picture = createPicture(gl, size);
    }
    this.#draw(gl, this.#solid, this.#picture!, matrix);
    if (moved) this.#events.onFrame(performance.now());
  }

  render(): void {
    const gl = this.#gl;
    const drawn = this.#shown.length > 0 && this.#picture !== null;
    if (gl && drawn && this.#paste && this.#picture) {
      const { program, uniform } = this.#paste;
      gl.useProgram(program);
      gl.bindVertexArray(this.#empty);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.#picture.color);
      gl.uniform1i(uniform("u_picture"), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.#picture.depth);
      gl.uniform1i(uniform("u_depth"), 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform2f(uniform("u_range"), ...this.#range);
      gl.uniform1f(uniform("u_opacity"), this.#opacity);
      blend(gl);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    }
    if (drawn === this.#drawn) return;
    this.#drawn = drawn;
    this.#events.onDrawn(drawn);
  }

  /** What is wanted and there. What it replaces stays until all of it is. */
  #ready(): readonly number[] {
    const there = this.#wanted.filter((id) => this.#drawables.has(id));
    if (there.length === this.#wanted.length) return there;
    const wanted = new Set(this.#wanted);
    return [...there, ...this.#shown.filter((id) => !wanted.has(id) && this.#drawables.has(id))];
  }

  #sizeOf(gl: Gl): Pick<Picture, "width" | "height" | "samples"> {
    const { scale, smooth } = this.#preset;
    const ratio = gl.drawingBufferWidth / ((gl.canvas as HTMLCanvasElement).clientWidth || 1);
    return {
      width: Math.max(1, Math.round(gl.drawingBufferWidth * scale)),
      height: Math.max(1, Math.round(gl.drawingBufferHeight * scale)),
      samples: smooth && ratio < SHARP_RATIO ? SAMPLES : 0,
    };
  }

  #upload(gl: Gl): void {
    let bytes = 0;
    for (const [id, mesh] of this.#arrived) {
      if (bytes > UPLOAD_BYTES) {
        this.#map?.triggerRepaint();
        return;
      }
      bytes += mesh.vertices.byteLength + mesh.indices.byteLength;
      this.#arrived.delete(id);
      this.#drawables.set(id, createDrawable(gl, mesh));
      this.#stale = true;
    }
  }

  #draw(gl: Gl, { program, uniform }: Program, picture: Picture, matrix: readonly number[]): void {
    const { width, height, fine, frame } = picture;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fine?.frame ?? frame);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.BLEND);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.depthRange(0, 1);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const colors = palettes[this.#theme];
    const { centre, reach } = this.#focus;
    gl.useProgram(program);
    gl.uniform3fv(uniform("u_roof"), rgb(colors.buildingRoof));
    gl.uniform3fv(uniform("u_wall"), rgb(colors.buildingWall));
    gl.uniform3fv(uniform("u_shade"), rgb(colors.buildingShade));
    for (const id of this.#shown) {
      const { mesh, array, count, type } = this.#drawables.get(id)!;
      const { origin, step, metre } = mesh;
      gl.uniformMatrix4fv(uniform("u_matrix"), false, placed(matrix, origin, step));
      gl.uniform3f(uniform("u_metres"), step[0] / metre, step[1] / metre, step[2] / metre);
      gl.uniform3f(
        uniform("u_focus"),
        (centre[0] - origin[0]) / metre,
        (centre[1] - origin[1]) / metre,
        reach / metre,
      );
      gl.bindVertexArray(array);
      gl.drawElements(gl.TRIANGLES, count, type, 0);
    }
    gl.bindVertexArray(null);
    if (fine) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fine.frame);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, frame);
      gl.blitFramebuffer(
        ...([0, 0, width, height, 0, 0, width, height] as const),
        gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT,
        gl.NEAREST,
      );
      gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
}

/** The matrix of the map for steps of a mesh. In 64-bit until the end, or buildings would tremble. */
function placed(
  m: readonly number[],
  [x, y]: BuildingMesh["origin"],
  [sx, sy, sz]: BuildingMesh["step"],
): Float32Array {
  const result = new Float32Array(16);
  for (let row = 0; row < 4; row++) {
    result[row] = m[row]! * sx;
    result[4 + row] = m[4 + row]! * sy;
    result[8 + row] = m[8 + row]! * sz;
    result[12 + row] = m[12 + row]! + m[row]! * x + m[4 + row]! * y;
  }
  return result;
}

function createDrawable(
  gl: Gl,
  { vertices, indices, origin, step, metre }: BuildingMesh,
): Drawable {
  const array = gl.createVertexArray();
  const buffers = [gl.createBuffer(), gl.createBuffer()] as const;
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffers[0]);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, false, 8, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers[1]);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return {
    mesh: { origin, step, metre },
    array,
    buffers,
    count: indices.length,
    type: indices instanceof Uint16Array ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT,
  };
}

function release(gl: Gl, { array, buffers }: Drawable): void {
  gl.deleteVertexArray(array);
  for (const buffer of buffers) gl.deleteBuffer(buffer);
}

const samePicture = (
  picture: Picture | null,
  { width, height, samples }: Pick<Picture, "width" | "height" | "samples">,
): boolean =>
  picture !== null &&
  picture.width === width &&
  picture.height === height &&
  picture.samples === samples;

function createPicture(
  gl: Gl,
  { width, height, samples }: Pick<Picture, "width" | "height" | "samples">,
): Picture {
  const texture = (format: number, filter: number) => {
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, filter],
      [gl.TEXTURE_MAG_FILTER, filter],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const) {
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    }
    return made;
  };
  gl.activeTexture(gl.TEXTURE0);
  const color = texture(gl.RGBA8, gl.LINEAR);
  const depth = texture(gl.DEPTH_COMPONENT24, gl.NEAREST);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const frame = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);

  let fine: Picture["fine"] = null;
  if (samples > 0) {
    const buffers = [gl.createRenderbuffer(), gl.createRenderbuffer()] as const;
    fine = { frame: gl.createFramebuffer(), buffers };
    gl.bindFramebuffer(gl.FRAMEBUFFER, fine.frame);
    for (const [buffer, format, place] of [
      [buffers[0], gl.RGBA8, gl.COLOR_ATTACHMENT0],
      [buffers[1], gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT],
    ] as const) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, place, gl.RENDERBUFFER, buffer);
    }
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { width, height, samples, color, depth, frame, fine };
}

function releasePicture(gl: Gl, { color, depth, frame, fine }: Picture): void {
  gl.deleteTexture(color);
  gl.deleteTexture(depth);
  gl.deleteFramebuffer(frame);
  if (!fine) return;
  gl.deleteFramebuffer(fine.frame);
  for (const buffer of fine.buffers) gl.deleteRenderbuffer(buffer);
}
