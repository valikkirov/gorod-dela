import { expect, it, vi } from 'vitest';
import { useWebMultisampling } from '../src/game/webRendering';

for (const [name, expected] of [
  ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)',false],
  ['llvmpipe (LLVM 15.0.7, 256 bits)',false],
  ['Microsoft Basic Render Driver',false],
  ['ANGLE (Intel, Intel UHD Graphics)',true],
  ['Apple GPU',true],
  ['WebKit WebGL',true],
] as const) {
  it('Web drawing buffer policy for '+name, () => {
    const loseContext = vi.fn();
    const gl = {
      getExtension: (id: string) => id === 'WEBGL_lose_context' ? {loseContext} : {UNMASKED_RENDERER_WEBGL: 1},
      getParameter: () => name,
    };
    expect(useWebMultisampling(() => ({getContext: () => gl} as unknown as HTMLCanvasElement))).toBe(expected);
    expect(loseContext).toHaveBeenCalledOnce();
  });
}
it('preserves defaults when WebGL is missing or probing is denied', () => {
  expect(useWebMultisampling(() => ({getContext: () => null} as unknown as HTMLCanvasElement))).toBe(true);
  expect(useWebMultisampling(() => { throw Error('blocked'); })).toBe(true);
});
