import type { Approval } from "../types";
import { Button } from "../ui/primitives";

export function ApprovalCard({ approval, onDecide }: { approval: Approval; onDecide: (id: string, choice: string) => void }) {
  return (
    <div role="group" aria-label={`approval ${approval.title}`} className="approval" data-testid={`approval-${approval.id}`}>
      <span className="approval-title">
        <strong>{approval.title}</strong>
        <span className="chip attention">needs your decision{approval.expiresAt ? ` · by ${approval.expiresAt.slice(11, 16)}` : ""}</span>
      </span>
      <p>{approval.detail}</p>
      <span className="approval-actions">
        {approval.options.map((opt) => (
          <Button key={opt} variant={opt === "approve" ? "primary" : "ghost"} onClick={() => onDecide(approval.id, opt)}>
            {opt}
          </Button>
        ))}
      </span>
    </div>
  );
}
