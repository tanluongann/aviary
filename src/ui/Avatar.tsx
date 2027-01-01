// An agent avatar: a monogram on a hue, or the portrait the agent declared in its own appearance file.
// The hue comes from the agent's theme (or its id) and the initials from the theme (or the name) — both
// numbers/strings, so tokens.css stays the only file with a colour literal. A portrait replaces the
// monogram in the same box without moving anything else (an animated gif animates in place).

import { useState, type CSSProperties } from "react";
import { avatarHue, initialsOf } from "../lib/derive";
import { Icon, type IconName } from "./Icon";

export function Avatar({
  name,
  seed,
  hue,
  initials,
  image,
  glyph,
  aura = false,
  testId,
}: {
  name: string;
  seed: string;
  /** overrides the id-derived hue (the agent's theme, or the human's choice) */
  hue?: number;
  /** overrides the name-derived monogram */
  initials?: string;
  /** a same-origin picture the connector serves; when absent the monogram is the avatar */
  image?: string;
  /** an identity-type glyph used instead of the monogram when there is no picture */
  glyph?: IconName;
  /** a quiet animated particle ring: private mode, and an agent that has sensitive sessions */
  aura?: boolean;
  /** a second avatar for the same identity (the notes group beside the account block) needs its own id */
  testId?: string;
}) {
  // A portrait that cannot load is not an avatar: fall back to the monogram rather than a broken image,
  // and try again when the agent changes its picture. The states are keyed by the image URL rather
  // than reset in an effect: a cached image can finish loading before React's passive effects run, and
  // an effect that cleared `loaded` afterwards left the portrait invisible under the monogram forever.
  const [loadedSrc, setLoadedSrc] = useState<string>();
  const [brokenSrc, setBrokenSrc] = useState<string>();
  const showImage = Boolean(image) && brokenSrc !== image;
  const loaded = Boolean(image) && loadedSrc === image;
  const face = (
    <span
      className={`avatar ${showImage ? "has-image" : ""}`}
      style={{ "--avatar-hue": hue ?? avatarHue(seed) } as CSSProperties}
      aria-hidden="true"
      data-testid={testId ?? `avatar-${seed}`}
    >
      {/* the monogram stays under the portrait until it has actually loaded, so a slow or failed
          image is never an empty disc */}
      {!(showImage && loaded) && (
        <span className={`avatar-fallback${glyph ? " avatar-glyph" : ""}`}>
          {glyph ? <Icon name={glyph} size={16} /> : (initials ?? initialsOf(name))}
        </span>
      )}
      {showImage && (
        <img
          className={`avatar-image${loaded ? " is-loaded" : ""}`}
          src={image}
          alt=""
          onLoad={() => setLoadedSrc(image)}
          onError={() => {
            setBrokenSrc(image);
            setLoadedSrc(undefined);
          }}
        />
      )}
    </span>
  );
  if (!aura) return face;
  return (
    <span className="avatar-aura" data-aura="private">
      <span className="avatar-aura-ring" aria-hidden="true" />
      <span className="avatar-aura-particles" aria-hidden="true">
        <span className="avatar-aura-particles-layer is-one" />
        <span className="avatar-aura-particles-layer is-two" />
        <span className="avatar-aura-particles-layer is-three" />
      </span>
      {face}
    </span>
  );
}
