// The assumed signed-in human. The bridge answers /api/me before the app mounts; this module is the
// one place that names the fallback used by tests and by any surface rendered outside the provider.
// It is an identity, not authentication: the server still serves one principal until OIDC lands.

import { createContext, useContext, type ReactNode } from "react";
import type { CurrentUser, Me } from "../types";

export const DEFAULT_USER: CurrentUser = {
  id: "avery",
  name: "Avery Quinn",
  avatar: "https://id.example/avery.png",
  role: "admin",
};

export const DEFAULT_ME: Me = { user: DEFAULT_USER, preferences: {} };

const UserContext = createContext<CurrentUser>(DEFAULT_USER);

export function UserProvider({ user, children }: { user: CurrentUser; children: ReactNode }) {
  return <UserContext.Provider value={user}>{children}</UserContext.Provider>;
}

/** The human in this window: the assumed principal, or the default when rendered outside the app. */
export function useUser(): CurrentUser {
  return useContext(UserContext);
}
