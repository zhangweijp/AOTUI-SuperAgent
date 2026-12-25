export const EYE_PRESETS: readonly { id: string; left: string; right: string }[];
export const BREED_CONFIGS: readonly { id: string; defaultEye: string }[];
export class AtelierWebGL2Renderer {
  constructor(canvas: HTMLCanvasElement);
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  renderFrame(options: {
    video: HTMLVideoElement | HTMLImageElement;
    crop?: [number, number, number];
    breedId: string;
    eyeLeft: string;
    eyeRight: string;
  }): void;
}
