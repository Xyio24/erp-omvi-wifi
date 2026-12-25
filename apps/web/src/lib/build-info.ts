/** ID build dari vite.config.ts (define); "dev" saat Vite dev server dan di uji Vitest. */
declare const __APP_BUILD_ID__: string | undefined;

export const BUILD_ID: string = typeof __APP_BUILD_ID__ === "string" && __APP_BUILD_ID__ ? __APP_BUILD_ID__ : "dev";
