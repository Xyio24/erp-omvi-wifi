/**
 * Jalankan `fn` dan baru kembali setelah paling cepat `minMs` milidetik (dengan sedikit jitter acak).
 * Dipakai di jawaban yang tidak boleh membedakan cabang kerja (mis. ID ada vs tidak ada) lewat waktu respons.
 * Bila `fn` melempar error, penundaan tetap dipenuhi sebelum error diteruskan.
 */
export async function withMinDuration<T>(minMs: number, fn: () => Promise<T>, jitterMs = 0): Promise<T> {
  const target = minMs > 0 ? minMs + Math.random() * jitterMs : 0;
  const started = Date.now();
  const wait = async () => {
    const left = target - (Date.now() - started);
    if (left > 0) await new Promise((r) => setTimeout(r, left));
  };
  try {
    const result = await fn();
    await wait();
    return result;
  } catch (e) {
    await wait();
    throw e;
  }
}
