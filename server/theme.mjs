// An agent's appearance comes from its harness plugin — the same loopback contract as its sessions,
// transcript and approvals. The plugin owns how the agent's file is read (a file in the agent's home,
// a table, whatever the harness is); Aviary never reads an agent's machine, and never SSHes for a
// picture. This module is what the bridge does with the plugin's answer: validate it and point the
// image at the bridge's own /avatar route, because the browser can only talk to Aviary.
//
// Types for this module live in theme.d.mts, so the frontend's tsc can import it in tests.

const IMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const INITIALS = /^[A-Za-z]{1,3}$/;
const TYPES = { gif: "image/gif", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

export const imageType = (name) => TYPES[name.split(".").pop()?.toLowerCase() ?? ""];
/** The extension a plugin's content-type maps to, so the stored file keeps its type. */
export const extOfType = (mime) => Object.entries(TYPES).find(([, type]) => type === (mime ?? "").split(";")[0].trim())?.[0];

const isHue = (value) => Number.isInteger(value) && value >= 0 && value < 360;

/**
 * Validate what a plugin said about an agent's appearance. Anything unrecognised is dropped rather than
 * refused; `avatar.image` is the plugin's own route (the bridge replaces it with its own URL) and
 * `avatar.version` lets the bridge copy the bytes only when they changed.
 */
export function normaliseTheme(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const theme = {};
  if (isHue(value.hue)) theme.hue = value.hue;
  // a plugin may send the bare image route (`{"avatar":"/avatar"}`) or the object below
  const avatarInput = typeof value.avatar === "string" ? { image: value.avatar } : value.avatar;
  if (avatarInput && typeof avatarInput === "object" && !Array.isArray(avatarInput)) {
    const avatar = {};
    if (isHue(avatarInput.hue)) avatar.hue = avatarInput.hue;
    if (typeof avatarInput.initials === "string" && INITIALS.test(avatarInput.initials)) avatar.initials = avatarInput.initials.toUpperCase();
    if (typeof avatarInput.image === "string" && avatarInput.image.trim()) avatar.image = avatarInput.image.trim();
    if (avatarInput.version !== undefined && avatarInput.version !== null) avatar.version = String(avatarInput.version);
    if (Object.keys(avatar).length > 0) theme.avatar = avatar;
  }
  return Object.keys(theme).length > 0 ? theme : undefined;
}

/**
 * `theme.avatar.image` as the browser sees it: the bridge serves the bytes, the harness never does.
 * The plugin's version becomes the URL's cache key, so the bytes can be cached for a year and a new
 * picture is a new URL rather than a revalidation of the same one.
 */
export const avatarUrl = (agentId, version) =>
  `/api/agents/${encodeURIComponent(agentId)}/avatar${
    version === undefined || version === null || version === "" ? "" : `?v=${encodeURIComponent(String(version))}`
  }`;

/**
 * The theme the browser gets: the plugin's answer over the roster default, with the image pointed at
 * the bridge's /avatar route and the plugin's internal version folded into that URL.
 */
export const publicTheme = (agentId, hue, value) => {
  const theme = normaliseTheme(value);
  const avatar = theme?.avatar;
  return {
    hue: theme?.hue ?? hue,
    ...(avatar?.image
      ? {
          avatar: {
            ...(avatar.hue !== undefined ? { hue: avatar.hue } : {}),
            ...(avatar.initials ? { initials: avatar.initials } : {}),
            image: avatarUrl(agentId, avatar.version),
          },
        }
      : avatar
        ? { avatar: { ...(avatar.hue !== undefined ? { hue: avatar.hue } : {}), ...(avatar.initials ? { initials: avatar.initials } : {}) } }
        : {}),
  };
};

/** True when the name is a plain image filename (used where a plugin's bytes are stored). */
export const isImageName = (name) => typeof name === "string" && IMAGE_NAME.test(name) && Boolean(imageType(name));
