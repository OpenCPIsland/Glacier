import { html, playerText, type SafeHtml } from "../web.ts";
import type { StaffRow } from "../store.ts";
import type { AuditRow } from "../audit.ts";
import * as db from "../../../web-api/src/database.ts";

export function meBody(staff: StaffRow, recent: AuditRow[]): SafeHtml {
  const rows = recent.map((r) => html`<tr><td>${new Date(r.at).toISOString().replace("T", " ").slice(0, 19)}</td><td>${r.action}</td><td>${playerText(r.target)}</td><td>${r.result}</td></tr>`);
  let linked: SafeHtml;
  if (!staff.linkedSwid) linked = html`<span class="muted">Not linked.</span> An owner can link your game account on the Staff page.`;
  else {
    let p: { username: string; displayName?: string | null } | null = null;
    try { p = db.getPlayerBySwid(staff.linkedSwid) ?? null; } catch { /* the player database is unavailable */ }
    linked = p ? html`${playerText(p.displayName || p.username)} <span class="muted">@${playerText(p.username)} · ${staff.linkedSwid}</span>` : html`${playerText(staff.linkedSwid)} <span class="muted">(no game account with this id)</span>`;
  }
  return html`<dl><dt>Email</dt><dd>${staff.email}</dd><dt>Role</dt><dd>${staff.role}</dd>
<dt>Extra permissions</dt><dd>${staff.extras.length ? staff.extras.join(", ") : "none"}</dd>
<dt>Linked game account</dt><dd>${linked}</dd></dl>
<h2>Your last 50 actions</h2>
<table><thead><tr><th>When (UTC)</th><th>Action</th><th>Target</th><th>Result</th></tr></thead><tbody>${rows}</tbody></table>`;
}