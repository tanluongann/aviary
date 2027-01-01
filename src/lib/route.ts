// The window's location, as data. The selected conversation (agent · runtime · session), the page
// behind it (agent overview, settings, your page), and the content panel (open, active tab) are one
// route; the URL is the history record, so Back and Forward walk the real navigation and any view
// can be linked or reloaded. The administration console is a standalone browser page at /admin.
//
// Query parameters, not paths: the app stays on `/`, the bridge's static fallback is untouched, and an
// asset-relative URL cannot be mistaken for a route. Tab ids are already namespaced (`artifact:`,
// `attachment:`, `url:`) and may contain spaces, `?`, `&` or `#`; URLSearchParams encodes them.

export type RouteView = "settings" | "you";
export type AdminSection = "overview" | "agents" | "users" | "operators" | "access";
export type RouteScreen = "tree";

export interface AppRoute {
  /** a note to self (?note=<id>); exclusive with a conversation, page or view */
  note?: string;
  /** the conversation, when view is chat */
  agent?: string;
  runtime?: string;
  session?: string;
  /** the agent overview page (independent of the selected conversation) */
  page?: string;
  /** a hub A2A thread open over that page; it keeps the page as its agent context */
  thread?: string;
  /** a page that is not a conversation; `page` wins when both are present */
  view?: RouteView;
  /** the content panel is open over the conversation */
  panel?: boolean;
  /** the active content tab id, or "home"; absent means the panel's own first tab */
  tab?: string;
  /** narrow layout: the rail is the screen, so no session is showing */
  screen?: RouteScreen;
  /** a popped-out conversation window: no rail, the detail is the whole window */
  popout?: boolean;
}

const VIEWS: readonly RouteView[] = ["settings", "you"];
export const ADMIN_SECTIONS: readonly AdminSection[] = ["overview", "agents", "users", "operators", "access"];
const LEGACY_ADMIN: Record<string, AdminSection> = {
  roster: "agents",
  people: "users",
  agents: "agents",
  interests: "access",
  a2a: "access",
};
const SECTION_ALIASES: Record<string, AdminSection> = {
  roster: "agents",
  people: "users",
  interests: "access",
};

function text(value: string | null): string | undefined {
  const clean = value?.trim();
  return clean ? clean : undefined;
}

/** Parse a location search (`?…` or a bare `…`). Unknown, empty and repeated parameters are ignored. */
export function readRoute(search: string): AppRoute {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  } catch {
    return {};
  }
  const route: AppRoute = {};
  const note = text(params.get("note"));
  if (note) route.note = note;
  const view = params.get("view");
  if (view && (VIEWS as readonly string[]).includes(view)) {
    route.view = view as RouteView;
  }
  const page = text(params.get("page"));
  if (page) route.page = page;
  const thread = text(params.get("thread"));
  if (thread) route.thread = thread;
  const agent = text(params.get("agent"));
  const runtime = text(params.get("runtime"));
  const session = text(params.get("session"));
  if (agent) route.agent = agent;
  if (runtime) route.runtime = runtime;
  if (session) route.session = session;
  if (params.get("screen") === "tree") route.screen = "tree";
  if (params.get("popout") === "1") route.popout = true;
  if (params.get("panel") === "1") {
    route.panel = true;
    const tab = text(params.get("tab"));
    if (tab) route.tab = tab;
  }
  return route;
}

/**
 * The canonical query string for a route, with a stable order so two equal routes compare as strings.
 * A page (view/page) is exclusive: it is what the middle pane shows, and the panel only exists over a
 * conversation. The narrow `screen=tree` says the rail is the screen; the selected session travels with
 * it so the row keeps its selection and focus, and a wide window can still open that conversation.
 */
export function writeRoute(route: AppRoute): string {
  const params = new URLSearchParams();
  if (route.note) {
    params.set("note", route.note);
    if (route.screen === "tree") params.set("screen", "tree");
  } else if (route.view) {
    params.set("view", route.view);
  } else if (route.page) {
    params.set("page", route.page);
    if (route.thread) params.set("thread", route.thread);
  } else {
    if (route.agent) params.set("agent", route.agent);
    if (route.runtime) params.set("runtime", route.runtime);
    if (route.session) params.set("session", route.session);
    if (route.screen === "tree") params.set("screen", "tree");
  }
  if (route.panel && !route.view && !route.page) {
    params.set("panel", "1");
    if (route.tab) params.set("tab", route.tab);
  }
  if (route.popout) params.set("popout", "1");
  const search = params.toString();
  return search ? `?${search}` : "";
}

export function sameRoute(a: AppRoute, b: AppRoute): boolean {
  return writeRoute(a) === writeRoute(b);
}

/** The administration console's section, read from its own URL (`/admin?section=...`). */
export function readAdminSection(search: string): AdminSection {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  } catch {
    return "overview";
  }
  const raw = params.get("section");
  if (raw && (ADMIN_SECTIONS as readonly string[]).includes(raw)) return raw as AdminSection;
  if (raw && SECTION_ALIASES[raw]) return SECTION_ALIASES[raw];
  return "overview";
}

/** The canonical browser address for a console section: overview is the bare `/admin`. */
export function adminSectionPath(section: AdminSection): string {
  return section === "overview" ? "/admin" : `/admin?section=${section}`;
}

/**
 * An old in-client console link (`/?view=admin&section=users`, or the older `?view=people`) lands on
 * the standalone page with the same section. Undefined means it is not an admin link.
 */
export function legacyAdminPath(search: string): string | undefined {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  } catch {
    return undefined;
  }
  const view = params.get("view");
  if (!view) return undefined;
  if (view === "admin") return adminSectionPath(readAdminSection(search));
  if (LEGACY_ADMIN[view]) return adminSectionPath(LEGACY_ADMIN[view]);
  return undefined;
}
