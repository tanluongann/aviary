export interface AdminGuidePrincipal {
  id?: string;
  kind?: string;
  role?: string;
  serviceAccount?: boolean;
  trustSource?: string;
}

export interface AdminGuide {
  contract: 1;
  kind: "aviary-administration";
  principal: { kind: string; id?: string; role?: string; serviceAccount?: boolean; trust?: string };
  authentication: string;
  may: string[];
  mayNot: string[];
  endpoints: Record<string, string>;
  patch: { path: string; method: string; body: Record<string, unknown>; rule: string };
}

export const ADMIN_CONTRACT: 1;

export function adminGuide(input?: { principal?: AdminGuidePrincipal; publicUrl?: string }): AdminGuide;
