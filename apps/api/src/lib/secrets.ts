/**
 * Enkripsi kredensial AES-256-GCM. Implementasinya ada di @omvi/db (dipakai bersama skrip migrasi);
 * modul ini mempertahankan nama ekspor lama supaya kode API tidak perlu diubah.
 */
export { createSecretBox, isSet, type SecretBox } from "@omvi/db";
