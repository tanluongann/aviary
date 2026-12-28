// The file rows in a content home: the session home's artifacts and the note home's artifacts share
// one compact row anatomy (a glyph, a 14 px title, a quiet kind, then the transfer actions) so the
// two homes cannot drift apart. The session rows also drag out as files; a note's artifacts do not.

import type { Artifact } from "../types";
import { artifactSource } from "../lib/transfer";
import { fileDragProps } from "../lib/drag";
import { ContentIcon } from "./ContentIcon";
import { DownloadButton, ShareButton } from "./Transfer";

export function ArtifactList({
  artifacts,
  onOpenArtifact,
  drag = false,
  openTestIdPrefix,
  actionTestIdPrefix = "artifact",
}: {
  artifacts: Artifact[];
  onOpenArtifact?: (artifact: Artifact) => void;
  /** session-home rows drag out as copies; note artifacts keep a plain open action */
  drag?: boolean;
  /** when set, the open button carries `${prefix}${artifactId}` as its data-testid */
  openTestIdPrefix?: string;
  /** download/share ids read `download-${prefix}-${id}` / `share-${prefix}-${id}` */
  actionTestIdPrefix?: string;
}) {
  return (
    <ul className="list-card">
      {artifacts.map((artifact) => {
        const source = artifactSource(artifact);
        return (
          <li key={artifact.id}>
            <button
              type="button"
              className="content-home-file-open"
              onClick={() => onOpenArtifact?.(artifact)}
              aria-label={`open ${artifact.title}`}
              title={artifact.title}
              {...(drag ? fileDragProps(source) : {})}
              {...(openTestIdPrefix ? { "data-testid": `${openTestIdPrefix}${artifact.id}` } : {})}
            >
              <ContentIcon kind={artifact.kind} size={14} />
              <span className="content-home-artifact-title">{artifact.title}</span>
              <span className="content-home-artifact-kind">{artifact.kind}</span>
            </button>
            <span className="content-home-file-actions">
              <DownloadButton
                source={source}
                title={artifact.title}
                className="content-action"
                size={13}
                testId={`download-${actionTestIdPrefix}-${artifact.id}`}
              />
              <ShareButton
                source={source}
                title={artifact.title}
                className="content-action"
                size={13}
                testId={`share-${actionTestIdPrefix}-${artifact.id}`}
              />
            </span>
          </li>
        );
      })}
    </ul>
  );
}
