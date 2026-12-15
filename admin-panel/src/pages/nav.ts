// Every page in the navigation, in the order shown. To add, rename, move or
// hide a page, change this list only (its route is registered separately).
import { html, type SafeHtml } from "../web.ts";

export type NavKey = "home" | "players" | "reports" | "sessions" | "more";

export interface NavItem {
  href: string;
  label: string; // pages without a key are highlighted when their title equals this
  action: string; // permission needed to see the link
  icon: string; // SVG path on a 24x24 grid
  key?: NavKey; // set on the main pages: top of the sidebar and the phone tab bar
}

export const NAV: NavItem[] = [
  { key: "home", href: "/", label: "Home", action: "dashboard.view", icon: "M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" },
  { key: "players", href: "/players", label: "Players", action: "players.view", icon: "M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 21a8 8 0 0 1 16 0z" },
  { key: "sessions", href: "/sessions", label: "Sessions", action: "players.view", icon: "M3 12h4l3-8 4 16 3-8h4" },
  { key: "reports", href: "/reports", label: "Reports", action: "reports.view", icon: "M5 3v18M5 4h13l-2 4 2 4H5" },
  { href: "/chat", label: "Chat search", action: "chat.view", icon: "M4 5h16v11H9l-5 4z" },
  { href: "/filter", label: "Word filter", action: "filter.view", icon: "M4 5h16l-6 7v6l-4 2v-8z" },
  { href: "/templates", label: "Reason templates", action: "templates.edit", icon: "M6 3h9l4 4v14H6zM9 12h7M9 16h7" },
  { href: "/staff", label: "Staff", action: "staff.view", icon: "M12 3l8 3v5c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6z" },
  { href: "/cdn", label: "CDN", action: "cdn.view", icon: "M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9.5 4.3 4.3 0 0 0 7 18z" },
  { href: "/audit", label: "Audit log", action: "audit.view", icon: "M9 3h6v4H9zM9 5H6v16h12V5h-3M9 12h6M9 16h6" },
  { href: "/me", label: "Me", action: "dashboard.view", icon: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 21a7 7 0 0 1 14 0" },
];

export const icon = (d: string): SafeHtml => html`<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;