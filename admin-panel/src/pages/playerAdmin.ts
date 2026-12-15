// Player administration for the panel (the Glacier dashboard's admin features): the player directory
// (search, status filter, sort, paging), the player editor (names, emails,
// igloo visibility, colour, mascot levels, quests, role, data export/import,
// delete, password reset) and the sessions list.
//
// The rules (who can be renamed, XP caps, quest id checks, STAFF_ADMINS and
// panel-managed roles, "coins can't be edited") live in the web API's
// dashboard.ts; this file only renders forms and calls those functions, so
// the two UIs can't drift apart. Every change is audited.
import { can } from "../../shared/permissions.ts";
import { outranks } from "../../shared/rank.ts";
import { appendAudit } from "../audit.ts";
import type { Clients } from "../clients.ts";
import { htmlResponse, withHeaders, type RouteCtx, type RouteDef } from "../pipeline.ts";
import type { Store } from "../store.ts";
import { html, playerText, visible, type SafeHtml } from "../web.ts";
import * as db from "../../../web-api/src/database.ts";
import {
    MASCOT_NAMES,
    XP_PER_LEVEL,
    applyProfileEdits,
    buildDashboardUserPayload,
    changePlayerRole,
    deletePlayer,
    importIntoPlayer,
    listAdminPlayers,
    listCpiSessions,
    listMixSessions,
    removePlayerQuest,
    type OpResult
} from "../../../web-api/src/routes/dashboard.ts";
import { currentAvatarImage, currentAvatarThumb } from "../../../web-api/src/services/avatarImages.ts";
import { exportPlayerData } from "../../../web-api/src/services/playerData.ts";
import { hashPassword, MIN_PASSWORD, MAX_PASSWORD } from "../../../web-api/src/utils/passwords.ts";
import { when } from "./fmt.ts";
import { view } from "./layout.ts";
import { SWID, playerPath, redirect } from "./shared.ts";

// ---- constants -------------------------------------------------------------

// The real penguin colour table (ids 0-47), as the dashboard's swatches use it.
const COLOURS: [string, string][] = [
    ["teal", "#47b6d1"], ["red", "#f45a58"], ["purple", "#9264f8"], ["pink", "#e259ff"], ["darkblue", "#5b76eb"], ["magenta", "#e632b9"],
    ["lightblue", "#49bcfb"], ["mint", "#59eccf"], ["limegreen", "#bced08"], ["green", "#87e400"], ["yellow", "#f4f671"], ["white", "#f8f1e7"],
    ["orange", "#f27e43"], ["brown", "#c28333"], ["grey", "#9691a5"], ["black", "#49434d"], ["red", "#ae092b"], ["black", "#1c0aaa"],
    ["Old Blue", "#2e47aa"], ["blue", "#003366"], ["Navy Blue", "#2a60bd"], ["Blueberry", "#1a8cff"], ["Baby Blue", "#6ca2ff"], ["Arctic Blue", "#88a5e1"],
    ["blurple", "#768ad4"], ["Aqua", "#00ffff"], ["aqua", "#1c96a3"], ["aqua", "#02a797"], ["Dark Green", "#006600"], ["Sand Green", "#38985c"],
    ["Spooky Lime", "#2bfba7"], ["Spooky Purple", "#4f3598"], ["Dark Purple", "#660099"], ["Spooky Plum", "#7f16ff"], ["Light Purple", "#9400fd"],
    ["Pastel Blueberry", "#8a8cff"], ["lilac", "#cdbbf0"], ["lavender", "#ae9fc8"], ["blossom", "#f7d1ea"], ["Valentine's Pink", "#f796b3"],
    ["pink", "#ff3399"], ["maroon", "#80214b"], ["Dark Red", "#830005"], ["peach", "#ff6666"], ["orange", "#ff6600"], ["mocha", "#e4bc98"],
    ["yellow", "#ffcc00"], ["Hot Cocoa", "#6f3a2a"]
];
const MASCOT_LABEL: Record<string, string> = { AuntArctic: "Aunt Arctic", Rockhopper: "Rockhopper", Rookie: "Rookie", DJCadence: "DJ Cadence" };
const NOTICES: Record<string, string> = {
    saved: "Player saved.",
    nochange: "Nothing to save: no field was changed.",
    role: "Role changed.",
    questdone: "Quest marked completed.",
    questgone: "Quest removed.",
    imported: "Data imported.",
    deleted: "Account deleted.",
    password: "Password changed. The player's game and Mix sessions were ended."
};
const IMPORT_MAX_BYTES = 16 * 1024 * 1024;
const STATUSES = ["online", "muted", "banned"];

// ---- small helpers ---------------------------------------------------------

const qs = (o: Record<string, string | number | undefined>) => {
    const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
    return p.length ? `?${p.join("&")}` : "";
};
const num = (n: number) => n.toLocaleString("en-US");
const playtime = (s: number | null | undefined) => {
    if (s === null || s === undefined || !Number.isFinite(Number(s))) return "–";
    const t = Math.max(0, Math.floor(Number(s)));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60);
    return h > 0 ? `${num(h)}h ${m}m` : `${m}m`;
};
const colourLabel = (id: number) => (COLOURS[id] ? `${id} · ${COLOURS[id]![0]} (${COLOURS[id]![1]})` : String(id));

const option = (value: string | number, label: string, current: string | number) =>
    html`<option value="${value}"${String(value) === String(current) ? html` selected` : html``}>${label}</option>`;

/** Returns a builder for sortable column headers of the table at `base`. */
const sortHeader = (base: string, keep: Record<string, string | number | undefined>, sort: string, dir: "asc" | "desc") =>
    (key: string, label: string, descFirst = false) => {
        const on = sort === key;
        const next = on ? (dir === "asc" ? "desc" : "asc") : descFirst ? "desc" : "asc";
        return html`<th${on ? html` aria-sort="${dir === "asc" ? "ascending" : "descending"}"` : html``}><a href="${base}${qs({ ...keep, sort: key, dir: next })}">${label}${on ? (dir === "asc" ? " ▲" : " ▼") : ""}</a></th>`;
    };

/** Admins and owners edit; moderators with players.edit may only change the basic fields. */
const privileged = (ctx: RouteCtx) => ctx.staff.role !== "moderator";
const isSelf = (ctx: RouteCtx, swid: string) => ctx.staff.linkedSwid !== null && ctx.staff.linkedSwid.toLowerCase() === swid.toLowerCase();
const mayEdit = (ctx: RouteCtx, swid: string, role: string) => isSelf(ctx, swid) || outranks(ctx.staff.role, role);

type Payload = NonNullable<ReturnType<typeof buildDashboardUserPayload>>;
interface Target { swid: string; username: string; role: string; u: Payload }

function loadTarget(swid: string): Target | null {
    if (!SWID.test(swid)) return null;
    const u = buildDashboardUserPayload(swid);
    return u ? { swid: u.identity.swid, username: u.identity.username, role: u.identity.role, u } : null;
}

// ---- directory -------------------------------------------------------------

export const penguin = (
    p: {
        swid: string;
        username?: string | null;
        accountName?: string | null;
        avatarThumbVersion?: string | number | null;
        avatarImageVersion?: string | number | null;
        avatar_thumb_version?: string | number | null;
        avatar_image_version?: string | number | null;
    },
    size = 36
): SafeHtml => {
    const rawSwid = String(p.swid ?? "").trim();
    const swid = rawSwid && !rawSwid.startsWith("{") ? `{${rawSwid}}` : rawSwid;
    let thumbVer = Number(p.avatarThumbVersion ?? p.avatar_thumb_version ?? 0);
    let imgVer = Number(p.avatarImageVersion ?? p.avatar_image_version ?? 0);
    if (!thumbVer && !imgVer && swid) {
        try {
            const uname = p.username ?? p.accountName;
            const target = uname ? { swid, username: uname } : db.getPlayerBySwid(swid);
            if (target) {
                if (currentAvatarThumb(target.swid, target.username)) thumbVer = 1;
                if (currentAvatarImage(target.swid, target.username)) imgVer = 1;
            }
        } catch {}
    }
    if (!thumbVer && !imgVer) return html``;
    const thumb = (size <= 36 || !imgVer) && thumbVer > 0 ? 1 : 0;
    const v = thumb ? thumbVer : imgVer;
    return html`<span class="pavatar${size > 36 ? " lg" : ""}"><img src="/glacier/avatar${qs({ swid, thumb, v: String(v) })}" alt="" width="${size}" height="${size}" loading="lazy" decoding="async"></span>`;
};

/** The player directory, with filters kept in the query string. `base` is the page it sits on. */
export function directoryBody(url: URL, base = "/players"): SafeHtml {
    const sp = url.searchParams;
    const q = (sp.get("dq") ?? "").trim().slice(0, 100);
    const status = STATUSES.includes(sp.get("status") ?? "") ? sp.get("status")! : "";
    const sort = sp.get("sort") ?? "joined";
    const dir = sp.get("dir") === "asc" ? "asc" : "desc";
    const ps = [10, 25, 50, 100].includes(Number(sp.get("ps"))) ? Number(sp.get("ps")) : 25;

    let data: ReturnType<typeof listAdminPlayers>;
    try {
        data = listAdminPlayers({ q, status, sort, dir, page: sp.get("page"), pageSize: ps });
    } catch (err) {
        console.error(`[PANEL] player directory failed: ${(err as Error).message}`);
        return html`<h2>All players</h2><p class="error">The player database isn't available.</p>`;
    }
    const keep = { dq: q, status, sort, dir, ps: ps === 25 ? undefined : ps };
    const head = sortHeader(base, keep, sort, dir);
    const form = html`<form method="get" action="${base}" class="search" role="search"><input type="search" name="dq" value="${visible(q)}" maxlength="100" placeholder="Search username, display name, email" aria-label="Search the directory">
<select name="status" aria-label="Status">${option("", "All players", status)}${option("online", "Online now", status)}${option("muted", "Muted", status)}${option("banned", "Banned", status)}</select>
<select name="ps" aria-label="Rows per page">${[10, 25, 50, 100].map((n) => option(String(n), `${n} / page`, String(ps)))}</select>
<input type="hidden" name="sort" value="${sort}"><input type="hidden" name="dir" value="${dir}">
<button type="submit">Search</button>${q || status ? html` <a href="${base}">Clear</a>` : ""}</form>`;

    const rows = data.players.map((p) => html`<tr>
<td><div class="pcell">${penguin(p)}<a href="${playerPath(p.swid)}">${playerText(p.username)}</a></div></td><td>${playerText(p.displayName)}</td>
<td>${p.email ? playerText(p.email) : p.parentEmail ? html`${playerText(p.parentEmail)} <span class="muted">(parent)</span>` : html`<span class="muted">–</span>`}</td>
<td>${num(p.coins)}</td><td>${playtime(p.playtimeSeconds)}</td><td>${p.role}</td>
<td>${p.banned ? html`<span class="pill bad">Banned</span> ` : ""}${p.muted ? html`<span class="pill warn">Muted</span> ` : ""}${p.online ? html`<span class="pill ok">Online</span>` : html`<span class="pill">Offline</span>`}</td>
<td>${when(p.createdAt)}</td><td>${p.lastLoginAt ? when(p.lastLoginAt) : html`<span class="muted">Never</span>`}</td>
<td><a href="${playerPath(p.swid)}?tab=edit">Edit</a></td></tr>`);

    const from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1, to = Math.min(data.total, data.page * data.pageSize);
    const link = (p: number, label: string) => html`<a class="btn" href="${base}${qs({ ...keep, page: p })}">${label}</a>`;
    const pager = html`<p class="muted">${data.total === 0 ? "No players" : `Showing ${from}–${to} of ${num(data.total)}`} · Page ${data.page} of ${data.totalPages}</p>
<p>${data.page > 1 ? link(data.page - 1, "Previous") : ""} ${data.page < data.totalPages ? link(data.page + 1, "Next") : ""}</p>`;

    const notice = NOTICES[sp.get("gmsg") ?? ""];
    return html`${notice ? html`<p class="banner ok" role="status">${notice}</p>` : ""}<h2>All players</h2>${form}${data.total === 0
        ? html`<p class="muted">${q || status ? "No players match your search or filter." : "No players yet."}</p>`
        : html`<table><thead><tr>${head("username", "Username")}${head("displayName", "Display name")}${head("email", "Email")}${head("coins", "Coins", true)}<th>Play time</th>${head("role", "Role")}${head("status", "Status", true)}${head("joined", "Joined", true)}${head("lastLogin", "Last login", true)}<th></th></tr></thead><tbody>${rows}</tbody></table>`}${pager}`;
}

/** Kept under its old name: players.ts puts the directory under the online list. */
export const playerDirectorySection = (url: URL): SafeHtml => directoryBody(url, "/players");

// ---- editor ----------------------------------------------------------------

// Cards of the Edit tab. Their g* classes are styled in cards.css.

function profileCard(u: Payload, priv: boolean): SafeHtml {
    const colour = Number(u.profile.colour);
    const profile = html`<section class="gcard"><h2>Profile</h2><div class="fgrid">
<label>Username ${priv ? html`<input name="username" value="${visible(u.identity.username)}" maxlength="20" required>` : html`<input value="${visible(u.identity.username)}" disabled>`}</label>
<label>Display name <input name="display_name" value="${visible(u.identity.displayName)}" maxlength="20" required></label>
<label>Email <input type="email" name="email" value="${visible(u.identity.email ?? "")}" placeholder="Not set"></label>
<label>Parent email <input type="email" name="parent_email" value="${visible(u.identity.parentEmail ?? "")}" placeholder="Not set"></label>
<label>Igloo visibility <select name="igloo">${[["2", "Public (everyone)"], ["1", "Friends only"], ["0", "Private"]].map(([v, l]) => option(v!, l!, Number(u.igloo.visibility)))}</select></label>
<label>Penguin colour <select name="colour">${COLOURS.map((_, i) => option(i, colourLabel(i), colour))}</select></label></div>
${priv ? html`<p class="muted">A rename isn't possible while the player is in game.</p>` : ""}</section>`;
    return profile;
}

function mascotCard(u: Payload, priv: boolean): SafeHtml {
    const mascots = priv ? html`<section class="gcard gwide"><h2>Mascot levels</h2>
<p class="muted">${num(XP_PER_LEVEL)} XP per level. Change the level, or the total XP for a part-way value.</p>
<div class="gqlist">${MASCOT_NAMES.map((m) => {
        const xp = Number(u.mascotXP[m] ?? 0), cap = u.mascotMaxLevels[m] ?? 0;
        const lvl = Math.floor(xp / XP_PER_LEVEL);
        return html`<div class="gmascot"><div class="ghead"><strong>${MASCOT_LABEL[m] ?? m}</strong><span class="pill">Level ${lvl} / ${cap}</span></div>
<progress value="${lvl >= cap ? XP_PER_LEVEL : xp % XP_PER_LEVEL}" max="${XP_PER_LEVEL}" aria-label="${MASCOT_LABEL[m] ?? m} progress"></progress>
<div class="fgrid"><label>Level <input type="number" name="level_${m}" min="0" max="${cap}" step="1" value="${lvl}"></label>
<label>Total XP <input type="number" name="xp_${m}" min="0" max="${cap * XP_PER_LEVEL}" step="1" value="${xp}"></label></div></div>`;
    })}</div></section>` : html`<section class="gcard gwide"><h2>Mascot levels</h2><div class="gqlist">${MASCOT_NAMES.map((m) => html`<div class="gquest"><strong>${MASCOT_LABEL[m] ?? m}</strong><span class="pill">Level ${Math.floor(Number(u.mascotXP[m] ?? 0) / XP_PER_LEVEL)} / ${u.mascotMaxLevels[m] ?? 0}</span></div>`)}</div></section>`;
    return mascots;
}

function roleSection(u: Payload, priv: boolean, self: boolean, tokens: SafeHtml): SafeHtml {
    const roleLocked = self ? "You can't change your own account's role."
        : u.identity.roleSource === "config" ? "Admin through STAFF_ADMINS on the server."
        : u.identity.roleSource === "panel" ? "Managed by the admin panel."
        : !priv ? "Only admins can change roles." : "";
    const roleCard = html`<section class="gcard"><h2>Role</h2><form method="post" action="/glacier/role" class="stack">${tokens}
<select name="role" aria-label="Role"${roleLocked ? html` disabled` : html``}>${["player", "moderator", "admin"].map((r) => option(r, r, u.identity.role))}</select>
${roleLocked ? html`<p class="muted">${roleLocked}</p>` : ""}<button type="submit"${roleLocked ? html` disabled` : html``}>Change role</button></form></section>`;
    return roleCard;
}

function questSection(u: Payload, priv: boolean, tokens: SafeHtml): SafeHtml {
    const questItems = u.quests.list.map((q) => {
        const done = q.status === 3 || q.timesCompleted > 0;
        const one = (op: string, label: string, cls = "") => html`<form method="post" action="/glacier/quest" class="inline">${tokens}<input type="hidden" name="op" value="${op}"><input type="hidden" name="quest" value="${q.questId}"><button type="submit" class="${cls}">${label}</button></form>`;
        return html`<div class="gquest"><code>${playerText(q.questId)}</code>${done ? html`<span class="pill ok">Completed</span>` : html`<span class="pill">${q.status === 2 ? "In progress" : `Status ${q.status}`}</span>`}<span class="muted">×${q.timesCompleted}</span>${priv ? html`<span class="gqact">${done ? "" : one("complete", "Complete")}${one("remove", "Remove", "ghost")}</span>` : ""}</div>`;
    });
    const questCard = html`<section class="gcard gwide"><h2>Quests (${u.quests.list.length})</h2>
${priv ? html`<p class="muted">Quest changes apply immediately. Removing a quest wipes its progress.</p><form method="post" action="/glacier/quest" class="inline">${tokens}<input type="hidden" name="op" value="complete"><input name="quest" maxlength="100" placeholder="e.g. AAC001Q001Intro" required aria-label="Quest ID"><button type="submit">Mark completed</button></form>` : ""}
${questItems.length ? html`<div class="gqlist">${questItems}</div>` : html`<p class="muted">No tracked quests.</p>`}</section>`;
    return questCard;
}

function accountCards(swid: string, u: Payload, self: boolean, tokens: SafeHtml): SafeHtml {
    const confirmField = (what: string) => html`<label><span>Type the username <b>${playerText(u.identity.username)}</b> to confirm ${what}</span> <input name="confirm" autocomplete="off" required></label>`;
    const adminCards = html`
<section class="gcard"><h2>Player data</h2>
<p><a class="btn" href="/glacier/export${qs({ swid })}">Export data</a> <span class="muted">Same file as the game's Data.Export.</span></p>
<form method="post" action="/glacier/import" enctype="multipart/form-data" class="stack">${tokens}
<p class="muted">Importing replaces ALL of this player's progress (clothes, items, coins, quests, igloos, outfits and more). Their login, names and role stay. They must be offline.</p>
<label>Data file <input type="file" name="file" accept=".txt,.json,text/plain,application/json" required></label>${confirmField("the import")}<button type="submit">Import data</button></form></section>
<section class="gcard"><h2>Password</h2><form method="post" action="/glacier/password" class="stack">${tokens}
<label>New password (${MIN_PASSWORD}-${MAX_PASSWORD} characters) <input type="password" name="new_password" autocomplete="new-password" minlength="${MIN_PASSWORD}" maxlength="${MAX_PASSWORD}" required></label>
<p class="muted">Ends the player's other dashboard, game and Mix sessions.</p><button type="submit">Set password</button></form></section>
${self ? "" : html`<section class="gcard gdanger"><h2>Delete account</h2><form method="post" action="/glacier/delete" class="stack">${tokens}
<p class="warn">This permanently deletes the account and all of its data. The player must be offline. Moderation records are kept.</p>${confirmField("the deletion")}<button type="submit" class="danger">Delete account</button></form></section>`}`;
    return adminCards;
}

/** The Edit tab of the player page, */
export function editPlayerTab(ctx: RouteCtx, swid: string): SafeHtml {
    let t: Target | null;
    try { t = loadTarget(swid); } catch (err) {
        console.error(`[PANEL] player editor failed: ${(err as Error).message}`);
        return html`<p class="error">The player database isn't available.</p>`;
    }
    if (!t) return html`<p class="muted">Player not found in the game database.</p>`;
    const u = t.u;
    const priv = privileged(ctx);
    const self = isSelf(ctx, swid);
    const notice = NOTICES[ctx.url.searchParams.get("gmsg") ?? ""];
    const banner = notice ? html`<p class="banner ok" role="status">${notice}</p>` : html``;

    const sess: any = u.session;
    const where = sess.online ? ([sess.roomName, sess.world].filter(Boolean).join(" · ") || "Online") : "Offline";
    const badges = html`<span class="pill">${u.identity.role}</span> ${sess.online ? html`<span class="pill ok">Online · ${playerText(where)}</span>` : html`<span class="pill">Offline</span>`}${u.moderation.banned ? html` <span class="pill bad">Banned</span>` : ""}${u.moderation.muted ? html` <span class="pill warn">Muted</span>` : ""}`;
    const stat = (label: string, value: SafeHtml | string) => html`<div class="gstat"><div class="gnum">${value}</div><div class="glbl">${label}</div></div>`;
    const summary = html`<section class="gcard gwide"><div class="ghead"><div><h2>${playerText(u.identity.displayName)} <span class="muted">@${playerText(u.identity.username)}</span></h2><div class="mono muted">${swid}</div></div><div>${badges}</div></div>
<div class="gstats">${stat("Coins (read only)", num(u.assets.coins))}${stat("Play time", playtime(u.identity.playtimeSeconds))}${stat("Quests completed", String(u.quests.completed))}${stat("Igloo layouts", String(u.igloo.layoutCount))}${stat("Days old", String(u.profile.daysOld))}${stat("Joined", when(u.identity.createdAt))}${stat("Last login", u.identity.lastLoginAt ? when(u.identity.lastLoginAt) : "Never")}</div></section>`;

    if (!mayEdit(ctx, swid, u.identity.role)) {
        return html`${banner}<div class="gcards">${summary}</div><p class="muted">You can't edit a player of this rank.</p>`;
    }

    const tokens = html`<input type="hidden" name="_csrf" value="${ctx.csrf}"><input type="hidden" name="swid" value="${swid}">`;

    // Profile and mascots share one form, so there is one Save.
    const editForm = html`<form method="post" action="/glacier/update" class="gform">${tokens}${profileCard(u, priv)}${mascotCard(u, priv)}
<div class="gcard gwide gbar"><span class="muted">Only the fields you change are saved.</span><button type="submit">Save player changes</button></div></form>`;

    return html`${banner}<div class="gedit">${summary}<div class="gmain">${editForm}${questSection(u, priv, tokens)}</div><div class="gside">${roleSection(u, priv, self, tokens)}${priv ? accountCards(swid, u, self, tokens) : ""}</div></div>`;
}

// ---- sessions --------------------------------------------------------------

type SessionRow = {
    platform: "cpi" | "mix"; platformLabel: string; swid: string; username: string | null; displayName: string | null;
    state: string; location: string; client: string; startedAt: string | null; lastSeenAt: string | null;
};
const STATE_LABEL: Record<string, string> = { active: "Active", opened: "Opened", open: "Open", expired: "Expired" };
const STATE_PILL: Record<string, string> = { active: " ok", opened: " warn", open: " ok", expired: "" };

function sessionsBody(ctx: RouteCtx): SafeHtml {
    const sp = ctx.url.searchParams;
    const platform = sp.get("platform") === "cpi" || sp.get("platform") === "mix" ? sp.get("platform")! : "";
    const showExpired = sp.get("expired") === "1";
    const needle = (sp.get("p") ?? "").trim().toLowerCase().slice(0, 64);
    const sortKey = sp.get("sort") ?? "started";
    const dir = sp.get("dir") === "asc" ? "asc" : "desc";
    const priv = privileged(ctx);

    let cpi: ReturnType<typeof listCpiSessions>, mix: ReturnType<typeof listMixSessions>;
    try { cpi = listCpiSessions(); mix = listMixSessions(); } catch (err) {
        console.error(`[PANEL] sessions failed: ${(err as Error).message}`);
        return html`<p class="error">The player database isn't available.</p>`;
    }
    const all: SessionRow[] = [
        ...cpi.map((s): SessionRow => ({ ...s, platformLabel: "Club Penguin Island", location: [s.room, s.world].filter(Boolean).join(" · ") || "–", client: s.clientVersion || "–" })),
        ...mix.rows.map((s: any): SessionRow => ({
            ...s,
            platform: s.app === "island" ? "cpi" : "mix",
            platformLabel: s.app === "island" ? "Club Penguin Island · Mix SDK" : s.app === "unknown" ? "Mix SDK (app unknown)" : "Disney Mix",
            location: s.presence ? `Presence: ${s.presence}` : "–",
            // The session id stays with admins.
            client: priv && s.sessionId ? `Session ${s.sessionId}` : "–"
        }))
    ];
    let rows = all;
    if (platform) rows = rows.filter((s) => s.platform === platform);
    if (!showExpired) rows = rows.filter((s) => s.state !== "expired");
    if (needle) rows = rows.filter((s) => `${s.username ?? ""} ${s.displayName ?? ""} ${s.swid ?? ""}`.toLowerCase().includes(needle));

    const getters: Record<string, (s: SessionRow) => string | number | null> = {
        platform: (s) => s.platformLabel, player: (s) => (s.displayName || s.username || "").toLowerCase() || null, state: (s) => s.state,
        location: (s) => (s.location === "–" ? null : s.location.toLowerCase()), client: (s) => (s.client === "–" ? null : s.client.toLowerCase()),
        started: (s) => (s.startedAt ? Date.parse(s.startedAt) : null), seen: (s) => (s.lastSeenAt ? Date.parse(s.lastSeenAt) : null)
    };
    const get = getters[sortKey] ?? getters.started!;
    const sign = dir === "asc" ? 1 : -1;
    rows = rows.slice().sort((a, b) => {
        const x = get(a), y = get(b);
        if (x === y) return 0;
        if (x === null) return 1;
        if (y === null) return -1;
        return (x < y ? -1 : 1) * sign;
    });

    const keep = { platform, expired: showExpired ? "1" : undefined, p: needle, sort: sortKey === "started" ? undefined : sortKey, dir: dir === "desc" ? undefined : dir };
    const opt = (v: string, label: string, cur: string) => html`<option value="${v}"${v === cur ? html` selected` : html``}>${label}</option>`;
    const sortCur = getters[sortKey] ? sortKey : "started";
    const filters = html`<form method="get" action="/sessions" class="search"><input type="search" name="p" value="${visible(needle)}" maxlength="64" placeholder="Filter by player" aria-label="Filter by player">
<select name="platform" aria-label="Platform">${option("", "All platforms", platform)}${option("cpi", "Club Penguin Island", platform)}${option("mix", "Disney Mix", platform)}</select>
<input type="hidden" name="sort" value="${sortCur}"><input type="hidden" name="dir" value="${dir}">
<label><input type="checkbox" name="expired" value="1"${showExpired ? html` checked` : html``}> Show expired</label>
<button type="submit">Apply</button> <a class="btn" href="/sessions">Reset</a> <a class="btn" href="/sessions${qs(keep)}">Refresh</a></form>`;

    const head = sortHeader("/sessions", keep, sortCur, dir);
    const list = rows.map((s) => {
        const name = playerText(s.displayName || s.username || "Unknown player");
        return html`<tr><td><span class="pill">${s.platformLabel}</span></td>
<td>${s.swid ? html`<a href="${playerPath(s.swid)}">${name}</a>` : name}${s.username && s.displayName && s.username !== s.displayName ? html` <span class="muted">@${playerText(s.username)}</span>` : ""}</td>
<td><span class="pill${STATE_PILL[s.state] ?? ""}">${STATE_LABEL[s.state] ?? s.state}</span></td><td>${playerText(s.location)}</td><td>${playerText(s.client)}</td>
<td>${s.startedAt ? when(s.startedAt) : html`<span class="muted">–</span>`}</td><td>${s.lastSeenAt ? when(s.lastSeenAt) : html`<span class="muted">–</span>`}</td></tr>`;
    });

    const counts = {
        cpiActive: cpi.filter((s) => s.state === "active").length,
        cpiOpened: cpi.filter((s) => s.state === "opened").length,
        mixOpen: mix.rows.filter((s: any) => s.state === "open" && s.app === "mix").length
    };
    const tile = (n: number, label: string) => html`<div class="tile"><div class="num">${n}</div><div class="lbl">${label}</div></div>`;
    return html`<div class="tiles">${tile(counts.cpiActive, "Island · Active")}${tile(counts.cpiOpened, "Island · Opened")}${tile(counts.mixOpen, "Mix · Open")}</div>
<p class="muted">Island: <b>Active</b> is a player in game; <b>Opened</b> is a session started but not yet confirmed. Mix: <b>Open</b> is a live session, <b>Expired</b> has passed its expiry.</p>
${filters}${!mix.available && platform !== "cpi" ? html`<p class="warn">Disney Mix sessions aren't shown: no Mix sessions table was found in the database.</p>` : ""}
${rows.length ? html`<table><thead><tr>${head("platform", "Platform")}${head("player", "Player")}${head("state", "State")}${head("location", "Location / presence")}${head("client", "Client / session")}${head("started", "Started", true)}${head("seen", "Last activity", true)}</tr></thead><tbody>${list}</tbody></table>` : html`<p class="muted">No sessions to show.</p>`}`;
}

// ---- routes ----------------------------------------------------------------

export function playerAdminRoutes(_clients: Clients, store: Store): {
    exact: Record<string, RouteDef>;
    match: (method: string, pathname: string) => RouteDef | null;
} {
    const editUrl = (swid: string, gmsg?: string) => `${playerPath(swid)}${qs({ tab: "edit", gmsg })}`;

    const fail = (ctx: RouteCtx, text: string, status: number, swid?: string) =>
        htmlResponse(view(ctx, "Player", html`<p class="error">${text}</p><p><a href="${swid && SWID.test(swid) ? editUrl(swid) : "/players"}">Back</a></p>`, { active: "players" }), status);

    const audit = (ctx: RouteCtx, swid: string, op: string, result: "ok" | "failed", detail = "", params: Record<string, unknown> = {}) => {
        try { appendAudit(store, { actor: ctx.staff.email, role: ctx.staff.role, action: "players.edit", target: swid, params: { op, ...params }, reason: null, result, detail }); }
        catch (err) { console.error(`[PANEL] audit write failed (players.edit ${op}): ${(err as Error).message}`); }
    };

    /** Finds the player from the form and checks the staff member may touch them. */
    function resolve(ctx: RouteCtx, needPrivileged: boolean): { t: Target } | { res: Response } {
        const swid = String(ctx.form?.get("swid") ?? ctx.url.searchParams.get("swid") ?? "").trim();
        let t: Target | null = null;
        try { t = loadTarget(swid); } catch (err) {
            console.error(`[PANEL] player lookup failed: ${(err as Error).message}`);
            return { res: fail(ctx, "The player database isn't available.", 502) };
        }
        if (!t) return { res: fail(ctx, "No such player.", 404) };
        if (needPrivileged && !privileged(ctx)) return { res: fail(ctx, "Only admins can do that.", 403, swid) };
        if (!mayEdit(ctx, swid, t.role)) return { res: fail(ctx, "You can't edit a player of this rank.", 403, swid) };
        return { t };
    }

    /** Runs an OpResult from dashboard.ts: audits it and redirects or shows the refusal. */
    const finish = (ctx: RouteCtx, t: Target, op: string, r: OpResult, gmsg: string, params: Record<string, unknown> = {}, back = editUrl(t.swid, gmsg)) => {
        if (!r.ok) { audit(ctx, t.swid, op, "failed", r.error, params); return fail(ctx, r.error, r.status, t.swid); }
        audit(ctx, t.swid, op, "ok", "", params);
        return redirect(back);
    };

    /** A route that acts on one player: finds them and checks permission before `run`. */
    const playerRoute = (method: "GET" | "POST", needPrivileged: boolean, run: (ctx: RouteCtx, t: Target) => Promise<Response>): RouteDef => ({
        action: "players.edit", method,
        async run(ctx) {
            const r = resolve(ctx, needPrivileged);
            return "res" in r ? r.res : run(ctx, r.t);
        },
    });

    const confirmed = (ctx: RouteCtx, t: Target) => String(ctx.form?.get("confirm") ?? "").trim() === t.username;

    const update = playerRoute("POST", false, async (ctx, t) => {
        const u = t.u, f = ctx.form!;
        const text = (k: string) => (f.has(k) ? String(f.get(k) ?? "").trim() : undefined);

        // Only what changed is sent, like the dashboard's own editor.
        const changes: Record<string, unknown> = {};
        const username = text("username"); if (username !== undefined && username !== u.identity.username) changes.username = username;
        const displayName = text("display_name"); if (displayName !== undefined && displayName !== u.identity.displayName) changes.displayName = displayName;
        const email = text("email"); if (email !== undefined && email !== (u.identity.email ?? "")) changes.email = email;
        const parentEmail = text("parent_email"); if (parentEmail !== undefined && parentEmail !== (u.identity.parentEmail ?? "")) changes.parentEmail = parentEmail;
        const igloo = text("igloo"); if (igloo !== undefined && Number(igloo) !== Number(u.igloo.visibility)) changes.iglooVisibility = Number(igloo);
        const colour = text("colour"); if (colour !== undefined && Number(colour) !== Number(u.profile.colour)) changes.colour = Number(colour);
        const xpEdits: Record<string, number> = {};
        for (const m of MASCOT_NAMES) {
            const cur = Number(u.mascotXP[m] ?? 0);
            const xp = text(`xp_${m}`), level = text(`level_${m}`);
            if (xp !== undefined && xp !== "" && Number(xp) !== cur) xpEdits[m] = Number(xp);
            else if (level !== undefined && level !== "" && Number(level) !== Math.floor(cur / XP_PER_LEVEL)) xpEdits[m] = Number(level) * XP_PER_LEVEL;
        }
        if (Object.keys(xpEdits).length) changes.mascotXP = xpEdits;

        // Changing an email on someone else's account needs no password here: staff already signed in to the panel.
        if (!Object.keys(changes).length) return redirect(editUrl(t.swid, "nochange"));
        const res = applyProfileEdits(t.swid, t.username, changes, privileged(ctx));
        const params = { fields: Object.keys(changes), ...(changes.username ? { from: t.username, to: changes.username } : {}) };
        if (!res.ok) { audit(ctx, t.swid, "edit", "failed", res.error, params); return fail(ctx, res.error, res.status, t.swid); }
        audit(ctx, t.swid, "edit", "ok", "", params);
        return redirect(editUrl(t.swid, "saved"));
    });

    const role = playerRoute("POST", true, async (ctx, t) => {
        const to = String(ctx.form?.get("role") ?? "");
        return finish(ctx, t, "role", changePlayerRole(ctx.staff.linkedSwid, t, to, ctx.staff.email), "role", { from: t.role, to });
    });

    const quest = playerRoute("POST", true, async (ctx, t) => {
        const id = String(ctx.form?.get("quest") ?? "").trim();
        if (String(ctx.form?.get("op")) === "remove") return finish(ctx, t, "quest.remove", removePlayerQuest(t, id, ctx.staff.email), "questgone", { quest: id });
        const res = applyProfileEdits(t.swid, t.username, { completeQuest: id }, true);
        return finish(ctx, t, "quest.complete", res.ok ? { ok: true, message: "" } : res, "questdone", { quest: id });
    });

    const importData = playerRoute("POST", true, async (ctx, t) => {
        const file = ctx.form!.get("file");
        if (!confirmed(ctx, t)) return fail(ctx, "That didn't match the username. Nothing was imported.", 400, t.swid);
        if (!(file instanceof File) || file.size === 0) return fail(ctx, "Choose a data file to import.", 400, t.swid);
        if (file.size > IMPORT_MAX_BYTES) return fail(ctx, "That file is too large (16 MB at most).", 400, t.swid);
        return finish(ctx, t, "import", importIntoPlayer(t, await file.text(), ctx.staff.email), "imported", { bytes: file.size });
    });

    const remove = playerRoute("POST", true, async (ctx, t) => {
                    if (!confirmed(ctx, t)) return fail(ctx, "That didn't match the username. Nothing was deleted.", 400, t.swid);
        return finish(ctx, t, "delete", deletePlayer(ctx.staff.linkedSwid, t, ctx.staff.email), "deleted", { username: t.username }, `/players?gmsg=deleted`);
    });

    const password = playerRoute("POST", true, async (ctx, t) => {
        const pw = String(ctx.form?.get("new_password") ?? "");
        if (pw.length < MIN_PASSWORD || pw.length > MAX_PASSWORD) return fail(ctx, `The password must be ${MIN_PASSWORD} to ${MAX_PASSWORD} characters.`, 400, t.swid);
        try {
            const hash = await hashPassword(pw);
            db.inTransaction(() => {
                db.setPlayerPassword(t.swid, hash);
                // Same as a self-service change: end the game and Mix sessions. Dashboard sessions end by themselves.
                db.db.prepare("DELETE FROM guest_controller_tokens WHERE swid = ?").run(t.swid);
                db.db.prepare("DELETE FROM mix_user_sessions WHERE swid = ?").run(t.swid);
            });
        } catch (err) {
            console.error(`[PANEL] password reset failed: ${(err as Error).message}`);
            audit(ctx, t.swid, "password", "failed", "error");
            return fail(ctx, "The password could not be changed.", 500, t.swid);
        }
        audit(ctx, t.swid, "password", "ok");
        return redirect(editUrl(t.swid, "password"));
    });

    const exportRoute = playerRoute("GET", true, async (ctx, t) => {
                    // Like the chat viewer: no audit row, no data.
        try {
            appendAudit(store, { actor: ctx.staff.email, role: ctx.staff.role, action: "players.edit", target: t.swid, params: { op: "export" }, reason: null, result: "ok", detail: null });
        } catch (err) {
            console.error(`[PANEL] audit write failed (players.edit export): ${(err as Error).message}`);
            return fail(ctx, "The audit log could not be written, so the export was not made. Try again.", 500, t.swid);
        }
        const now = new Date();
        const stamp = `${now.getUTCMonth() + 1}-${now.getUTCDate()}-${now.getUTCFullYear()}`;
        const safe = t.username.replace(/[^A-Za-z0-9_-]/g, "_");
        return withHeaders(new Response(exportPlayerData(t.username), {
            status: 200,
            headers: {
                "Content-Type": "text/plain; charset=utf-8",
                "Content-Disposition": `attachment; filename="Data_${safe}_${stamp}.txt"`,
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff"
            }
        }));
    });

    return {
        exact: {
            // The old directory page: the directory now lives on /players. ?edit=<username> still works.
            "GET /glacier": {
                action: "players.view", method: "GET",
                async run(ctx) {
                    const edit = (ctx.url.searchParams.get("edit") ?? "").trim();
                    if (edit) {
                        const id = db.getPlayerByDisplayName(edit);
                        if (id?.swid && can(ctx.staff.role, ctx.staff.extras, "players.edit")) return redirect(editUrl(id.swid));
                    }
                    return redirect("/players");
                },
            },
            "GET /sessions": {
                action: "players.view", method: "GET",
                async run(ctx) { return view(ctx, "Sessions", sessionsBody(ctx), { active: "sessions" }); },
            },

// A player's penguin picture (png). The version in the URL lets the browser keep it.
            // A player's penguin picture (png). The version in the URL lets the browser keep it.
// A player's penguin picture (png). The version in the URL lets the browser keep it.
            "GET /glacier/avatar": {
                action: "players.view", method: "GET",
                async run(ctx) {
                    const rawSwid = (ctx.url.searchParams.get("swid") ?? "").trim();
                    const swid = rawSwid && !rawSwid.startsWith("{") ? `{${rawSwid}}` : rawSwid;
                    const notFound = () => withHeaders(new Response("No penguin picture yet", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } }));
                    if (!SWID.test(swid)) return notFound();
                    let image: { png: Uint8Array | ArrayBuffer } | null = null;
                    try {
                        const target = db.getPlayerBySwid(swid);
                        if (target) {
                            const rawThumb = currentAvatarThumb(target.swid, target.username);
                            const thumbImg = rawThumb && rawThumb.png.byteLength >= 1024 ? rawThumb : null;
                            const fullImg = currentAvatarImage(target.swid, target.username);
                            image = ctx.url.searchParams.get("thumb") === "1"
                                ? (thumbImg ?? fullImg)
                                : (fullImg ?? thumbImg);
                        }
                    } catch (err) {
                        console.error(`[PANEL] avatar failed: ${(err as Error).message}`);
                    }
                    if (!image) return notFound();
                    const vParam = Number(ctx.url.searchParams.get("v") ?? 0);
                    const cacheControl = vParam > 1
                        ? "private, max-age=31536000, immutable"
                        : "private, max-age=60, must-revalidate";
                    return withHeaders(new Response(image.png as BodyInit, {
                        status: 200,
                        headers: { "Content-Type": "image/png", "Cache-Control": cacheControl, "X-Content-Type-Options": "nosniff" }
                    }));
                },
            },
            "GET /glacier/export": exportRoute,
            "POST /glacier/update": update,
            "POST /glacier/role": role,
            "POST /glacier/quest": quest,
            "POST /glacier/import": importData,
            "POST /glacier/delete": remove,
            "POST /glacier/password": password,
        },
        match: () => null,
    };
}