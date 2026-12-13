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
  };
}

/** Setelah requireAuth, user pasti ada. */
export interface AuthedEnv {
  Variables: {
    user: CurrentUser;
  };
}
