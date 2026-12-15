import { html, type SafeHtml } from "../web.ts";
import { can } from "../../shared/permissions.ts";
import type { StaffRow } from "../store.ts";
import type { RouteCtx } from "../pipeline.ts";
import { NAV, icon, type NavItem, type NavKey } from "./nav.ts";

// The nav badge shows the last open-reports count any page or the live
// poller learned; it is never a reason to call a listener from page().
let knownOpenReports: number | null = null;
export const setOpenReports = (n: number | null) => { knownOpenReports = typeof n === "number" ? n : null; };

export type { NavKey };
// The pages outside the main four, for anything that still imports this name.
export const MORE_LINKS = NAV.filter((n) => !n.key);

export function page(opts: { title: string; staff: StaffRow; csrf: string; body: SafeHtml; active?: NavKey; openReports?: number | null; flash?: string | null; heading?: boolean }): SafeHtml {
  const { title, staff, csrf, body, active = "more", flash = null, heading = true } = opts;
  const openReports = opts.openReports ?? knownOpenReports;
  const ok = (action: string) => can(staff.role, staff.extras, action);
  const allowed = NAV.filter((n) => ok(n.action));
  const main = allowed.filter((n) => n.key), rest = allowed.filter((n) => !n.key);
  const current = NAV.find((n) => n.key === active) ?? NAV.find((n) => n.label === title);
  const badge = (n: NavItem) => (n.key === "reports" && openReports ? html`<span class="badge" data-live="openReports">${openReports}</span>` : "");
  const link = (n: NavItem, on = n === current) => html`<a href="${n.href}"${on ? html` class="on" aria-current="page"` : ""}>${icon(n.icon)}<span>${n.label}</span>${badge(n)}</a>`;
  const side = html`${main.map((n) => link(n))}${rest.map((n) => link(n))}`;
  // Phones have no sidebar, so the other pages are reached through More.
  const more: NavItem = { href: "/more", label: "More", action: "dashboard.view", icon: "M5 12h.01M12 12h.01M19 12h.01" };
  const bar = html`${main.map((n) => link(n))}${rest.length ? link(more, title === "More" || (!!current && !current.key)) : ""}`;
  return html`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${title} · Glacier</title><link rel="stylesheet" href="/static/panel.css"><link rel="stylesheet" href="/static/cards.css"><link rel="stylesheet" href="/static/panel-avatar.css"></head>
<body>
<div class="shell">
<nav class="side" aria-label="Main"><div class="brand">Glacier</small></div>${side}<div class="who">${staff.email}<br>${staff.role}</div></nav>
<main>${heading ? html`<h1>${title}</h1>` : ""}${flash ? html`<div class="flash" role="status">${flash}</div>` : ""}${body}</main>
</div>
<nav class="tabbar" aria-label="Main">${bar}</nav>
<form id="csrf" hidden><input type="hidden" name="_csrf" value="${csrf}"></form>
<script src="/static/app.js" defer></script></body></html>`;
}

/** A full page for the signed-in staff member: what route handlers use. */
export const view = (ctx: RouteCtx, title: string, body: SafeHtml, more: { active?: NavKey; flash?: string | null; heading?: boolean } = {}): SafeHtml =>
  page({ title, body, staff: ctx.staff, csrf: ctx.csrf, ...more });

export function errorPage(status: number, message: string): SafeHtml {
  return html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${status}</title><link rel="stylesheet" href="/static/panel.css"></head>
<body><div class="shell"><main><h1>${status}</h1><p>${message}</p></main></div></body></html>`;
}