export interface ShellBadge {
  working: number;
  attention: number;
  unread: number;
  unreadFresh: boolean;
}

export const ZERO_BADGE: Readonly<ShellBadge>;
export function cleanBadge(value: unknown): ShellBadge;
export function sameBadge(a: ShellBadge, b: ShellBadge): boolean;
export function dockBadge(badge: ShellBadge): string;
export function trayTitle(badge: ShellBadge): string;
export function trayTooltip(badge: ShellBadge): string;
