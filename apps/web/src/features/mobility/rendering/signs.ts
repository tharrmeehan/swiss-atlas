/** Pictures of line signs in one texture, and the program that puts them on the map. */
import type { TransitMode } from "../../../domain/contracts";
import type { Route, Timetable } from "../data/timetable";
import type { Paint } from "../encoding";

type Gl = WebGL2RenderingContext;

export type Sign = { u: number; v: number; width: number; height: number };

const SIDE = 2048;
const FLOATS = 6;
const TEXT_PX = 11;
const HEIGHT_PX = 16;
const FONT = `650 ${TEXT_PX}px "Instrument Sans Variable", system-ui, sans-serif`;

const VERTEX = `#version 300 es
uniform vec2 u_screen;
in vec2 a_corner;
in vec2 a_size;
in vec2 a_picture;
out vec2 v_picture;
void main() {
  vec2 part = vec2(gl_VertexID & 1, gl_VertexID >> 1) * a_size;
  v_picture = (a_picture + part) / ${SIDE}.0;
  vec2 at = (a_corner + part) / u_screen;
  gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_pictures;
in vec2 v_picture;
out vec4 color;
void main() {
  color = texture(u_pictures, v_picture);
}`;

export type SignColors = { paper: string; ink: string };

export class Signs {
  readonly #gl: Gl;
  readonly #program: WebGLProgram;
  readonly #screen: WebGLUniformLocation | null;
  readonly #texture: WebGLTexture;
  readonly #buffer: WebGLBuffer;
  readonly #array: WebGLVertexArrayObject;
  readonly #canvas = document.createElement("canvas");
  /** The same line sign serves many routes. */
  readonly #pictures = new Map<string, Sign>();
  readonly #byRoute = new Map<Timetable, (Sign | undefined)[]>();
  #row = { x: 0, y: 0, height: 0 };
  #data = new Float32Array(256 * FLOATS);
  #count = 0;
  /** Changes when all pictures are given up. Those handed out before are then no longer valid. */
  generation = 0;

  constructor(gl: Gl, compile: (vertex: string, fragment: string) => WebGLProgram) {
    this.#gl = gl;
    this.#program = compile(VERTEX, FRAGMENT);
    this.#screen = gl.getUniformLocation(this.#program, "u_screen");
    this.#texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.#texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SIDE, SIDE, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.#buffer = gl.createBuffer();
    this.#array = gl.createVertexArray();
    gl.bindVertexArray(this.#array);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
    for (const [name, offset] of [
      ["a_corner", 0],
      ["a_size", 8],
      ["a_picture", 16],
    ] as const) {
      const location = gl.getAttribLocation(this.#program, name);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 2, gl.FLOAT, false, FLOATS * 4, offset);
      gl.vertexAttribDivisor(location, 1);
    }
    gl.bindVertexArray(null);
  }

  destroy(): void {
    this.#gl.deleteProgram(this.#program);
    this.#gl.deleteTexture(this.#texture);
    this.#gl.deleteBuffer(this.#buffer);
    this.#gl.deleteVertexArray(this.#array);
  }

  /** Forget all pictures, because colours or the font have changed. */
  clear(): void {
    this.generation++;
    this.#pictures.clear();
    this.#byRoute.clear();
    this.#row = { x: 0, y: 0, height: 0 };
  }

  /** Picture for a route, drawn when it is asked for the first time. */
  sign(
    timetable: Timetable,
    route: number,
    paintOf: (route: Route, mode: TransitMode) => Paint,
    colors: SignColors,
    ratio: number,
  ): Sign {
    const known = this.#byRoute.get(timetable)?.[route];
    if (known) return known;
    const info = timetable.routes[route]!;
    const paint = paintOf(info, timetable.mode);
    const key = `${info.name}|${paint.fill}|${paint.text}|${paint.border}|${paint.missing}`;
    let sign = this.#pictures.get(key);
    if (!sign) {
      sign = this.#draw(info.name, paint, colors, ratio);
      this.#pictures.set(key, sign);
    }
    let signs = this.#byRoute.get(timetable);
    if (!signs) this.#byRoute.set(timetable, (signs = []));
    signs[route] = sign;
    return sign;
  }

  #draw(label: string, paint: Paint, colors: SignColors, ratio: number): Sign {
    const gl = this.#gl;
    const canvas = this.#canvas;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.font = FONT;
    const wide = Math.max(HEIGHT_PX, Math.ceil(context.measureText(label).width) + 9);
    const width = Math.min(SIDE, Math.ceil((wide + 2) * ratio));
    const height = Math.ceil((HEIGHT_PX + 2) * ratio);
    canvas.width = width;
    canvas.height = height;
    context.scale(ratio, ratio);
    context.font = FONT;
    context.textAlign = "center";
    context.textBaseline = "alphabetic";
    const box = (inset: number, color: string) => {
      context.fillStyle = color;
      context.beginPath();
      const size = [wide + 2 - 2 * inset, HEIGHT_PX + 2 - 2 * inset] as const;
      context.roundRect(inset, inset, ...size, Math.max(1, 4 - inset));
      context.fill();
    };
    // An outer line in the colour of the ground, then the edge of the sign itself.
    box(0, colors.paper);
    box(1, paint.missing ? paint.fill : (paint.border ?? colors.ink));
    box(paint.missing || paint.border ? 2.25 : 1.75, paint.missing ? colors.paper : paint.fill);
    context.fillStyle = paint.missing ? colors.ink : paint.text;
    context.fillText(label, (wide + 2) / 2, (HEIGHT_PX + 2) / 2 + TEXT_PX * 0.36);

    if (this.#row.x + width > SIDE) {
      this.#row = { x: 0, y: this.#row.y + this.#row.height, height: 0 };
    }
    // Full after a thousand signs or more. The layer then asks again for those it needs.
    if (this.#row.y + height > SIDE) this.clear();
    const { x, y } = this.#row;
    this.#row = { x: x + width, y, height: Math.max(this.#row.height, height) };
    gl.bindTexture(gl.TEXTURE_2D, this.#texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    return { u: x, v: y, width, height };
  }

  begin(): void {
    this.#count = 0;
  }

  /** Left and top in pixels of the screen, whole numbers for sharp text. */
  add(sign: Sign, left: number, top: number): void {
    const at = this.#count++ * FLOATS;
    if (at + FLOATS > this.#data.length) {
      const larger = new Float32Array(this.#data.length * 2);
      larger.set(this.#data);
      this.#data = larger;
    }
    this.#data[at] = left;
    this.#data[at + 1] = top;
    this.#data[at + 2] = sign.width;
    this.#data[at + 3] = sign.height;
    this.#data[at + 4] = sign.u;
    this.#data[at + 5] = sign.v;
  }

  /** Expects blending for colours that are already multiplied with their opacity. */
  draw(width: number, height: number): void {
    if (this.#count === 0) return;
    const gl = this.#gl;
    gl.useProgram(this.#program);
    gl.uniform2f(this.#screen, width, height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.#texture);
    gl.bindVertexArray(this.#array);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.#data.subarray(0, this.#count * FLOATS), gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.#count);
    gl.bindVertexArray(null);
  }
}
