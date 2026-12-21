// Shared fact layout and values: the labelled rows and the values every home and dossier prints.
// One row component keeps properties the same height across the session home and the note home;
// the identifier stays in the reading tone and the parts around it step down to muted/faint so a
// long "provider/model" or "kind · instance · host" string reads as parts, not one run-on label.

import type { ReactNode } from "react";
import type { ModelRef, Runtime } from "../types";

/** One labelled property row: the layout that keeps status, model, context and the rest equal height. */
export function Fact({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  /** extra class for the value (`fact-secondary`, `content-home-context`, …) */
  className?: string;
}) {
  return (
    <div className="fact-row">
      <dt>{label}</dt>
      <dd className={className}>{children}</dd>
    </div>
  );
}

export function FactGroup({ children }: { children: ReactNode }) {
  return <div className="fact-group">{children}</div>;
}

export function ModelName({ model }: { model: ModelRef }) {
  return (
    <span className="fact-model">
      {model.provider && <span className="fact-model-provider">{model.provider}/</span>}
      <span className="fact-model-name">{model.model}</span>
    </span>
  );
}

export function RuntimeFact({ runtime }: { runtime: Runtime }) {
  return (
    <span className="fact-runtime">
      <span className="fact-runtime-kind">{runtime.kind}</span>
      <span className="fact-sep"> · </span>
      <span className="fact-runtime-instance">{runtime.instance}</span>
      <span className="fact-sep"> · </span>
      <span className="fact-runtime-host">{runtime.host}</span>
      {runtime.readVia && (
        <>
          <span className="fact-sep"> · </span>
          <span className="fact-runtime-via">via {runtime.readVia}</span>
        </>
      )}
    </span>
  );
}
