/** Pembatas jumlah pekerjaan bersamaan (semaphore) dengan batas yang bisa berubah saat berjalan. */
export class Limiter {
  #active = 0;
  readonly #waiting: Array<() => void> = [];

  constructor(private readonly max: () => number) {}

  get active(): number {
    return this.#active;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    while (this.#active >= Math.max(1, this.max())) await new Promise<void>((resolve) => this.#waiting.push(resolve));
    this.#active++;
    try {
      return await fn();
    } finally {
      this.#active--;
      this.#waiting.shift()?.();
    }
  }
}

export class DeadlineError extends Error {
  override readonly name = "DeadlineError";
}

/** Tolak bila `promise` belum selesai dalam `ms`; `onTimeout` dipanggil untuk membatalkan (mis. menutup soket). */
export async function withDeadline<T>(promise: Promise<T>, ms: number, onTimeout?: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout?.();
      reject(new DeadlineError(`Batas waktu poll perangkat habis (${Math.round(ms / 1000)} detik)`));
    }, ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
