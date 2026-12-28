// One glyph per kind of document in the content panel. The mapping is here, once, so the tab strip
// and the transcript's artifact chips cannot disagree about what an image or a URL looks like.

import type { ContentKind } from "../lib/content";
import { Icon, type IconName } from "../ui/Icon";

const ICONS: Record<ContentKind, IconName> = {
  html: "chart",
  url: "external",
  image: "image",
  audio: "volume",
  video: "video",
  pdf: "pdf",
  markdown: "file",
  text: "file",
  file: "file",
};

export function ContentIcon({ kind, size = 14 }: { kind: ContentKind; size?: number }) {
  return <Icon name={ICONS[kind]} size={size} />;
}
