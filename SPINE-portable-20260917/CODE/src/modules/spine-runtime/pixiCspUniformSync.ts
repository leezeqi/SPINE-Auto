/*
 * CSP-safe PixiJS 7 shader uniform synchronization.
 * Adapted from @pixi/unsafe-eval 7.3.3 (MIT), which replaces Pixi's
 * generated `new Function` synchronizer with ordinary JavaScript.
 * Source: https://www.npmjs.com/package/@pixi/unsafe-eval/v/7.3.3
 * Copyright (c) 2013-2023 Mathew Groves, Chad Engler.
 */
import { ShaderSystem } from 'pixi.js';

type Value = number | ArrayLike<number> | { a?: number; x?: number; y?: number; width?: number; height?: number; toArray?: (transpose?: boolean) => ArrayLike<number> };
type UniformRecord = Record<string, Value | { group: true }>;
type UniformDataRecord = Record<string, { isArray: boolean; size: number; type: string }>;
type GlUniformRecord = Record<string, { location: WebGLUniformLocation; value: Value }>;
type RendererLike = { gl: WebGLRenderingContext | WebGL2RenderingContext; shader: { syncUniformGroup: (group: unknown) => void }; texture: { bind: (texture: unknown, unit: number) => void } };

const singleSetters: Record<string, (gl: WebGLRenderingContext | WebGL2RenderingContext, location: WebGLUniformLocation, current: Value, value: Value) => void> = {
  vec3(gl, location, current, value) { const c = current as number[]; const v = value as ArrayLike<number>; if (c[0] !== v[0] || c[1] !== v[1] || c[2] !== v[2]) { c[0] = v[0]!; c[1] = v[1]!; c[2] = v[2]!; gl.uniform3f(location, v[0]!, v[1]!, v[2]!); } },
  int(gl, location, _current, value) { gl.uniform1i(location, value as number); },
  ivec2(gl, location, _current, value) { const v = value as ArrayLike<number>; gl.uniform2i(location, v[0]!, v[1]!); },
  ivec3(gl, location, _current, value) { const v = value as ArrayLike<number>; gl.uniform3i(location, v[0]!, v[1]!, v[2]!); },
  ivec4(gl, location, _current, value) { const v = value as ArrayLike<number>; gl.uniform4i(location, v[0]!, v[1]!, v[2]!, v[3]!); },
  uint(gl, location, _current, value) { (gl as WebGL2RenderingContext).uniform1ui(location, value as number); },
  uvec2(gl, location, _current, value) { const v = value as ArrayLike<number>; (gl as WebGL2RenderingContext).uniform2ui(location, v[0]!, v[1]!); },
  uvec3(gl, location, _current, value) { const v = value as ArrayLike<number>; (gl as WebGL2RenderingContext).uniform3ui(location, v[0]!, v[1]!, v[2]!); },
  uvec4(gl, location, _current, value) { const v = value as ArrayLike<number>; (gl as WebGL2RenderingContext).uniform4ui(location, v[0]!, v[1]!, v[2]!, v[3]!); },
  bvec2(gl, location, _current, value) { const v = value as ArrayLike<number>; gl.uniform2i(location, v[0]!, v[1]!); },
  bvec3(gl, location, _current, value) { const v = value as ArrayLike<number>; gl.uniform3i(location, v[0]!, v[1]!, v[2]!); },
  bvec4(gl, location, _current, value) { const v = value as ArrayLike<number>; gl.uniform4i(location, v[0]!, v[1]!, v[2]!, v[3]!); },
  mat2(gl, location, _current, value) { gl.uniformMatrix2fv(location, false, value as Float32List); },
  mat4(gl, location, _current, value) { gl.uniformMatrix4fv(location, false, value as Float32List); },
};

const arraySetters: Record<string, (gl: WebGLRenderingContext | WebGL2RenderingContext, location: WebGLUniformLocation, current: Value, value: Value) => void> = {
  float(gl, location, _current, value) { gl.uniform1fv(location, value as Float32List); },
  vec2(gl, location, _current, value) { gl.uniform2fv(location, value as Float32List); },
  vec3(gl, location, _current, value) { gl.uniform3fv(location, value as Float32List); },
  vec4(gl, location, _current, value) { gl.uniform4fv(location, value as Float32List); },
  int(gl, location, _current, value) { gl.uniform1iv(location, value as Int32List); },
  ivec2(gl, location, _current, value) { gl.uniform2iv(location, value as Int32List); },
  ivec3(gl, location, _current, value) { gl.uniform3iv(location, value as Int32List); },
  ivec4(gl, location, _current, value) { gl.uniform4iv(location, value as Int32List); },
  uint(gl, location, _current, value) { (gl as WebGL2RenderingContext).uniform1uiv(location, value as Uint32List); },
  uvec2(gl, location, _current, value) { (gl as WebGL2RenderingContext).uniform2uiv(location, value as Uint32List); },
  uvec3(gl, location, _current, value) { (gl as WebGL2RenderingContext).uniform3uiv(location, value as Uint32List); },
  uvec4(gl, location, _current, value) { (gl as WebGL2RenderingContext).uniform4uiv(location, value as Uint32List); },
  bool(gl, location, _current, value) { gl.uniform1iv(location, value as Int32List); },
  bvec2(gl, location, _current, value) { gl.uniform2iv(location, value as Int32List); },
  bvec3(gl, location, _current, value) { gl.uniform3iv(location, value as Int32List); },
  bvec4(gl, location, _current, value) { gl.uniform4iv(location, value as Int32List); },
  sampler2D(gl, location, _current, value) { gl.uniform1iv(location, value as Int32List); },
  samplerCube(gl, location, _current, value) { gl.uniform1iv(location, value as Int32List); },
  sampler2DArray(gl, location, _current, value) { gl.uniform1iv(location, value as Int32List); },
};

function syncUniforms(group: { uniforms: UniformRecord }, uniformData: UniformDataRecord, glUniforms: GlUniformRecord, values: UniformRecord, renderer: RendererLike) {
  let textureCount = 0;
  const gl = renderer.gl;
  for (const name in group.uniforms) {
    const data = uniformData[name]; const value = values[name]; const target = glUniforms[name]; const declared = group.uniforms[name];
    if (!data) { if (typeof declared === 'object' && declared !== null && 'group' in declared && declared.group) renderer.shader.syncUniformGroup(value); continue; }
    if (!target || value === undefined) continue;
    const uniformValue = value as Value;
    if (data.type === 'float' && data.size === 1 && !data.isArray) { if (uniformValue !== target.value) { target.value = uniformValue; gl.uniform1f(target.location, uniformValue as number); } continue; }
    if (data.type === 'bool' && data.size === 1 && !data.isArray) { if (uniformValue !== target.value) { target.value = uniformValue; gl.uniform1i(target.location, Number(uniformValue)); } continue; }
    if (['sampler2D', 'samplerCube', 'sampler2DArray'].includes(data.type) && data.size === 1 && !data.isArray) { renderer.texture.bind(value, textureCount); if (target.value !== textureCount) { target.value = textureCount; gl.uniform1i(target.location, textureCount); } textureCount += 1; continue; }
    if (data.type === 'mat3' && data.size === 1 && !data.isArray) { const matrix = value as { a?: number; toArray?: (transpose?: boolean) => ArrayLike<number> }; gl.uniformMatrix3fv(target.location, false, (matrix.a !== undefined && matrix.toArray ? matrix.toArray(true) : value) as Float32List); continue; }
    if (data.type === 'vec2' && data.size === 1 && !data.isArray) { const current = target.value as number[]; const vector = value as { x?: number; y?: number } & ArrayLike<number>; const x = vector.x ?? vector[0]!; const y = vector.y ?? vector[1]!; if (current[0] !== x || current[1] !== y) { current[0] = x; current[1] = y; gl.uniform2f(target.location, x, y); } continue; }
    if (data.type === 'vec4' && data.size === 1 && !data.isArray) { const current = target.value as number[]; const vector = value as { x?: number; y?: number; width?: number; height?: number } & ArrayLike<number>; const x = vector.x ?? vector[0]!; const y = vector.y ?? vector[1]!; const z = vector.width ?? vector[2]!; const w = vector.height ?? vector[3]!; if (current[0] !== x || current[1] !== y || current[2] !== z || current[3] !== w) { current[0] = x; current[1] = y; current[2] = z; current[3] = w; gl.uniform4f(target.location, x, y, z, w); } continue; }
    const setter = (data.size === 1 && !data.isArray ? singleSetters : arraySetters)[data.type];
    if (setter) setter(gl, target.location, target.value, uniformValue);
  }
}

let installed = false;

export function installPixiCspUniformSync() {
  if (installed) return;
  installed = true;
  Object.assign(ShaderSystem.prototype, {
    systemCheck() {},
    syncUniforms(this: { shader: { program: { uniformData: UniformDataRecord } }; renderer: RendererLike }, group: { uniforms: UniformRecord }, glProgram: { uniformData: GlUniformRecord }) {
      syncUniforms(group, this.shader.program.uniformData, glProgram.uniformData, group.uniforms, this.renderer);
    },
  });
}
