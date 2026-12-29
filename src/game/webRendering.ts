// Keep Phaser's texture filtering and the native canvas resolution. Only
// multisampling the drawing buffer is costly on CPU rasterizers.
export function useWebMultisampling(createCanvas = () => document.createElement('canvas')): boolean {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = createCanvas().getContext('webgl', { antialias: false });
    if (!gl) return true;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
    return !/\b(swiftshader|llvmpipe|softpipe|software rasterizer|microsoft basic render driver)\b/i.test(renderer);
  } catch {
    // Browser privacy settings may prevent querying renderer information.
    return true;
  } finally {
    try { gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* optional */ }
  }
}
