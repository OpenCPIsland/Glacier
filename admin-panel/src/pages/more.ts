import { html, type SafeHtml } from "../web.ts";
import { can } from "../../shared/permissions.ts";
import type { StaffRow } from "../store.ts";
import { NAV, icon } from "./nav.ts";

export function moreBody(staff: StaffRow): SafeHtml {
  const links = NAV.filter((l) => !l.key && can(staff.role, staff.extras, l.action));
  return html`<ul class="menu">${links.map((l) => html`<li><a href="${l.href}">${icon(l.icon)}<span>${l.label}</span></a></li>`)}</ul>`;
}