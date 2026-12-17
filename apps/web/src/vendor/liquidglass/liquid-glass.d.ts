/**
 * Deklarasi tipe untuk liquid-glass.js (pustaka pihak ketiga, disalin apa adanya; lihat README.md).
 * Hanya bagian yang dipakai OMVI yang diberi tipe lengkap.
 */

export interface GlassOptics {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  radius?: number;
  refraction?: number;
  bezel?: number;
  curvature?: number;
  ior?: number;
  invert?: boolean;
  chroma?: number;
  blur?: number;
  specular?: number;
  specularWidth?: number;
  lightAngle?: number;
  mapScale?: number;
}

export interface GlassOptions extends GlassOptics {
  mode?: "content" | "backdrop";
  fit?: boolean;
  clip?: boolean;
  fallback?: string;
  sync?: boolean;
  hidden?: boolean;
}

export interface GlassController {
  update(next?: GlassOptics & { hidden?: boolean }): void;
  flush(): void;
  readonly params: Required<GlassOptics>;
  readonly filterId: string;
  destroy(): void;
}

export const DEFAULTS: Readonly<Required<GlassOptics>>;
export const engine: "blink" | "webkit" | "gecko" | "unknown";
export function createGlass(target: HTMLElement, options?: GlassOptions): GlassController;
export function renderLensMap(
  options?: GlassOptics,
  scale?: number,
): { canvas: HTMLCanvasElement; width: number; height: number; scale: number };
export const reducedMotion: { matches: boolean };
export function createSpring(
  initial: number,
  onUpdate: (value: number, velocity: number) => void,
  options?: { stiffness?: number; damping?: number; mass?: number },
): { set(next: number, opts?: { immediate?: boolean }): void; readonly value: number; readonly target: number; stop(): void };
