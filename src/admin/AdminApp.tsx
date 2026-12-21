// The standalone administration console: opened in a browser tab (the desktop app hands it to the
// system browser) rather than embedded in the conversation client. It owns its own section URL,
// appearance and access check; the client only links to /admin.

import { useCallback, useEffect, useState } from "react";
import type { Me } from "../types";
import { readAdminSection, adminSectionPath, type AdminSection } from "../lib/route";
import { useAppearance } from "../lib/useAppearance";
import { UserProvider } from "../lib/identity";
import { AdminConsole } from "../components/AdminConsole";

export function AdminApp({ me }: { me: Me }) {
  const [section, setSection] = useState<AdminSection>(() => readAdminSection(window.location.search));
  const appearance = useAppearance(me.user.id);

  useEffect(() => {
    const onPop = () => setSection(readAdminSection(window.location.search));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // keep the URL canonical when an old section alias is opened
  useEffect(() => {
    const path = adminSectionPath(section);
    if (`${window.location.pathname}${window.location.search}` !== path) {
      window.history.replaceState({ aviaryAdmin: 1 }, "", path);
    }
  }, [section]);

  const onSection = useCallback((next: AdminSection) => {
    setSection(next);
    window.history.pushState({ aviaryAdmin: 1 }, "", adminSectionPath(next));
  }, []);

  const onBack = useCallback(() => {
    window.location.assign("/");
  }, []);

  return (
    <UserProvider user={me.user}>
      <AdminConsole
        me={me}
        section={section}
        onSection={onSection}
        onBack={onBack}
        scheme={appearance.scheme}
        onToggleScheme={appearance.toggleScheme}
      />
    </UserProvider>
  );
}
