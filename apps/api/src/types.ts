import type { staffRole } from "@omvi/db";

export type StaffRole = (typeof staffRole.enumValues)[number];

export interface CurrentUser {
  id: string;
  name: string;
  email: string;
  staffId: string | null;
  roles: StaffRole[];
}

export interface AppEnv {
  Variables: {
    user: CurrentUser | null;
    /** ID permintaan (header X-Request-Id), diisi middleware/request-id. */
    requestId: string;
  };
}

/** Setelah requireAuth, user pasti ada. */
export interface AuthedEnv {
  Variables: {
    user: CurrentUser;
    requestId: string;
  };
}
