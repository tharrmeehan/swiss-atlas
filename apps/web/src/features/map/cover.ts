/**
 * Lets the layers of moving things know what stands in front of them.
 *
 * Buildings are drawn into a picture of their own, with the distance of every pixel. What moves on
 * the ground compares itself with it and fades where a building covers it. It never disappears: a
 * train in a station would otherwise be lost.
 */
type Gl = WebGL2RenderingContext;

export interface Cover {
  /** Distances in the picture, from 0 for near to 1, or `null` when nothing is drawn. */
  depth(): WebGLTexture | null;
}

/** For the vertex shader of points on the ground. */
export const COVER_VERTEX = `
flat out float v_depth;
void place_for_cover() { v_depth = gl_Position.z / gl_Position.w * 0.5 + 0.5; }`;

export const COVER_FRAGMENT = `
precision highp float;
uniform highp sampler2D u_cover;
uniform vec2 u_window;
flat in float v_depth;
float uncovered() { return texture(u_cover, gl_FragCoord.xy / u_window).r < v_depth ? 0.3 : 1.0; }`;

/** The same program is made twice, so that without buildings not a single pixel is looked up. */
export const withCover = (source: string, addition: string): string =>
  source.replace("#version 300 es\n", `#version 300 es\n#define COVER\n${addition.trimStart()}\n`);

export function bindCover(
  gl: Gl,
  depth: WebGLTexture,
  uniform: (name: string) => WebGLUniformLocation | null,
): void {
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, depth);
  gl.uniform1i(uniform("u_cover"), 0);
  gl.uniform2f(uniform("u_window"), gl.drawingBufferWidth, gl.drawingBufferHeight);
}
