export function msUntilWibMidnight(now?: number): number;
export function waitOutWibMidnight(opts?: {
  windowMinutes?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string) => void;
}): Promise<number>;
