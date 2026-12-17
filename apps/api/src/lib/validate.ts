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
