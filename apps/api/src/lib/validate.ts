import { zValidator } from "@hono/zod-validator";
import type { ValidationTargets } from "hono";
import { z } from "zod";

// Pesan bawaan zod (mis. "Invalid input: expected string") tampil apa adanya di form; pakai locale Indonesia.
z.config(z.locales.id());

/** zValidator dengan format error yang seragam (bahasa Indonesia). */
export const v = <T extends z.ZodType, Target extends keyof ValidationTargets>(target: Target, schema: T) =>
  zValidator(target, schema, (result, c) => {
    if (!result.success) {
      return c.json(
        {
          error: "Data tidak valid",
          issues: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        },
        400,
      );
    }
  });

export const uuidParam = z.object({ id: z.uuid("ID tidak valid") });

export const latLngSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

/** "" -> null untuk input teks opsional dari form. */
export const optionalText = z
  .string()
  .trim()
  .transform((s) => (s === "" ? null : s))
  .nullish();

type StripDefaults<S extends z.ZodRawShape> = { [K in keyof S]: S[K] extends z.ZodDefault<infer Inner extends z.ZodType> ? Inner : S[K] };

/**
 * Skema PATCH dari skema pembuatan: SEMUA field opsional dan default dibuang. Di zod 4 `.partial()` saja tidak
 * cukup: field ber-`.default()` tetap terisi default-nya saat tidak dikirim, sehingga PATCH {phone} diam-diam
 * mengosongkan role, mengaktifkan kembali akun/paket nonaktif, atau mengembalikan status ke "active".
 */
export function patchSchema<S extends z.ZodRawShape>(schema: z.ZodObject<S>) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => [key, field instanceof z.ZodDefault ? (field.unwrap() as z.ZodType) : field]),
  ) as StripDefaults<S>;
  return z.object(shape).partial();
}
