// The admin panel service. Binds 127.0.0.1 only; cloudflared publishes it
// behind Cloudflare Access. See README.md / DEPLOY.md.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Database } from "bun:sqlite";
import { loadConfig } from "./config.ts";
import { ADMIN_SESSION_COOKIE, authenticateAdminUser, loginPage, signAdminSession } from "./session.ts";
import { AccessVerifier } from "./access-jwt.ts";
import { openStore } from "./store.ts";
import { queryAudit } from "./audit.ts";
import type { Clients, CallResult } from "./clients.ts";
import * as db from "../../web-api/src/database.ts";
import { effectiveRole, isStaffAdmin } from "../../web-api/src/utils/staffRoles.ts";
import * as mod from "../../web-api/src/services/moderation.ts";
import * as chat from "../../web-api/src/services/chatLog.ts";
import * as cdn from "../../web-api/src/services/cdnConfig.ts";
import {
  notifyAdminKick,
  notifyAdminWarn,
  notifyAdminMute,
  notifyAdminUnmute,
  notifyRoleUpdate,
} from "../../web-api/src/smartfoxNotifier.ts";
import { playerRoutes as apiPlayerRoutes } from "../../web-api/src/admin/routes-players.ts";
import { moderationRoutes as apiModerationRoutes } from "../../web-api/src/admin/routes-moderation.ts";
import { reportRoutes as apiReportRoutes } from "../../web-api/src/admin/routes-reports.ts";
import { chatRoutes as apiChatRoutes } from "../../web-api/src/admin/routes-chat.ts";
import { cdnRoutes as apiCdnRoutes } from "../../web-api/src/admin/routes-cdn.ts";
import type { WebApiDeps, RouteTable } from "../../web-api/src/admin/routes.ts";
import { internalSecret } from "../../web-api/src/utils/internalSecret.ts";
import { makePipeline, withHeaders, type RouteDef } from "./pipeline.ts";
import { page, errorPage } from "./pages/layout.ts";
import { homeBody } from "./pages/home.ts";
import { moreBody } from "./pages/more.ts";
import { makeLive } from "./live.ts";
import { playerRoutes } from "./pages/players.ts";
import { reportRoutes } from "./pages/reports.ts";
import { filterRoutes } from "./pages/filter.ts";
import { chatRoutes } from "./pages/chat.ts";
import { templateRoutes } from "./pages/templates.ts";
import { makeActions } from "./actions.ts";
import { makeForms } from "./pages/action-forms.ts";
import { can } from "../shared/permissions.ts";
import { meBody } from "./pages/me.ts";
import { html } from "./web.ts";
import { makeRoleSync } from "./role-sync.ts";
import { staffRoutes } from "./pages/staff.ts";
import { auditRoutes } from "./pages/audit.ts";
import { cdnRoutes } from "./pages/cdn.ts";
import { playerAdminRoutes } from "./pages/playerAdmin.ts";

let cfg;
try {
  cfg = loadConfig(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const store = openStore(cfg.dbPath, cfg.owners);
const verifier = new AccessVerifier({
  team: cfg.team, aud: cfg.aud,
  fetchKeys: cfg.testJwksFile ? async () => JSON.parse(readFileSync(cfg.testJwksFile!, "utf8")) : undefined,
});
const allWebApiRoutes: RouteTable = {
  ...apiPlayerRoutes,
  ...apiModerationRoutes,
  ...apiReportRoutes,
  ...apiChatRoutes,
  ...apiCdnRoutes,
};

const gameRawDb = new Database(process.env.ICEBERG_DB_PATH || resolve(import.meta.dir, "../../web-api/src/cpi_data.db"));

function buildDeps(): WebApiDeps {
  return {
    rawDb: gameRawDb,
    findUsernameNoCase: db.findUsernameNoCase,
    getPlayerIdentityAndRole: db.getPlayerIdentityAndRole,
    effectiveRole,
    isStaffAdmin,
    mod,
    chat: {
      ...chat,
      getRetentionDays: (chat as any).getRetentionDays ?? (() => 30),
      setRetentionDays: (chat as any).setRetentionDays ?? (() => {}),
      queryByPlayer: (chat as any).queryByPlayer ?? (() => []),
      queryByRoom: (chat as any).queryByRoom ?? (() => []),
      search: (chat as any).search ?? (() => []),
    } as any,
    cdn,
  };
}

const clients: Clients = {
  async callWebApi(actor: Actor, _action: string, method: "GET" | "POST", reqPath: string, body?: unknown): Promise<CallResult> {
    const [pathname, qs] = reqPath.split("?");
    const def = allWebApiRoutes[pathname!];
    if (!def || def.method !== method) {
      return { ok: true, status: 404, json: { error: `Unknown web-api admin route: ${method} ${pathname}` } };
    }
    const parsedBody = method === "GET" && qs ? Object.fromEntries(new URLSearchParams(qs)) : body;
    const reply = def.run(parsedBody, buildDeps(), actor);
    return { ok: true, status: reply.status, json: reply.json };
  },
  async callGameServer(_actor: any, _action: string, method: "GET" | "POST", reqPath: string, body?: any): Promise<CallResult> {
    const [pathname] = reqPath.split("?");
    if (pathname === "/health" || pathname === "/online") {
      try {
        const notifyPort = Number(process.env.SFS_NOTIFY_PORT) || 9339;
        const res = await fetch(`http://127.0.0.1:${notifyPort}/online`, {
          method: "GET",
          headers: { "X-Internal-Secret": internalSecret() },
          signal: AbortSignal.timeout(2000),
        });
        const json: any = await res.json().catch(() => ({ players: [] }));
        if (pathname === "/health") {
          return { ok: true, status: 200, json: { ok: true, online: Array.isArray(json?.players) ? json.players.length : 0 } };
        }
        return { ok: true, status: res.status, json };
      } catch {
        return pathname === "/health"
          ? { ok: true, status: 200, json: { ok: true, online: 0 } }
          : { ok: true, status: 200, json: { players: [] } };
      }
    }
    if (pathname === "/kick" && body?.swid) {
      const ok = await notifyAdminKick(body.swid, body.username || "");
      return { ok: true, status: 200, json: { ok, kicked: ok ? 1 : 0 } };
    }
    if (pathname === "/warn" && body?.swid) {
      const ok = await notifyAdminWarn(body.swid, body.username || "", body.notice || "warned");
      return { ok: true, status: 200, json: { ok, warned: ok ? 1 : 0 } };
    }
    if (pathname === "/mute" && body?.swid) {
      const ok = await notifyAdminMute(body.swid, body.username || "", body.untilMs || 0, "admin");
      return { ok: true, status: 200, json: { ok } };
    }
    if (pathname === "/unmute" && body?.swid) {
      const ok = await notifyAdminUnmute(body.swid, body.username || "");
      return { ok: true, status: 200, json: { ok } };
    }
    if (pathname === "/session-role" && body?.username && body?.role) {
      const ok = await notifyRoleUpdate(body.username, body.role);
      return { ok: true, status: 200, json: { ok, updated: ok ? 1 : 0 } };
    }
    return { ok: true, status: 200, json: { ok: true } };
  },
};
const pipeline = makePipeline(cfg, verifier, store);

const STATIC_DIR = resolve(import.meta.dir, "../static");
const staticFile = (name: string, type: string): RouteDef => {
  const body = readFileSync(`${STATIC_DIR}/${name}`);
  return { action: "dashboard.view", method: "GET", run: async () => new Response(body, { headers: { "Content-Type": type, "Cache-Control": "private, max-age=300" } }) };
};

const live = makeLive(clients, store);

const routes: Record<string, RouteDef> = {
  "GET /": {
    action: "dashboard.view", method: "GET",
    run: async ({ staff, csrf }) => {
      const ok = (a: string) => can(staff.role, staff.extras, a);
      const recent = ok("audit.view") ? queryAudit(store, { limit: 8 }) : null;
      return page({ title: "Home", staff, csrf, active: "home", body: homeBody({ canPlayers: ok("players.view"), canReports: ok("reports.view"), recent }) });
    },
  },
  "GET /live/home": {
    action: "players.view", method: "GET",
    run: async ({ actor, staff, req }) => new Response(live.subscribe(staff, actor, req.signal), { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } }),
  },
  "GET /more": {
    action: "dashboard.view", method: "GET",
    run: async ({ staff, csrf }) => page({ title: "More", staff, csrf, active: "more", body: moreBody(staff) }),
  },
  "GET /me": {
    action: "dashboard.view", method: "GET",
    run: async ({ staff, csrf }) => page({ title: "Me", staff, csrf, body: meBody(staff, queryAudit(store, { actor: staff.email, limit: 50 })) }),
  },
  "GET /static/app.js": staticFile("app.js", "text/javascript; charset=utf-8"),
  "GET /static/panel.css": staticFile("panel.css", "text/css; charset=utf-8"),
  "GET /static/cards.css": staticFile("cards.css", "text/css; charset=utf-8"),
};
// Fonts and their licenses: a fixed list, never a path taken from the request.
for (const [name, type] of [["Inter-Regular.woff2", "font/woff2"], ["Inter-Medium.woff2", "font/woff2"], ["Inter-SemiBold.woff2", "font/woff2"], ["JetBrainsMono-Regular.woff2", "font/woff2"], ["JetBrainsMono-Medium.woff2", "font/woff2"], ["OFL-Inter.txt", "text/plain; charset=utf-8"], ["OFL-JetBrainsMono.txt", "text/plain; charset=utf-8"]] as const) {
  routes[`GET /static/fonts/${name}`] = staticFile(`fonts/${name}`, type);
}

const roleSync = makeRoleSync(clients, store);
const actions = makeActions(clients, store);
const players = playerRoutes(clients, store, makeForms(clients, store, actions), actions);
const reports = reportRoutes(clients, store, actions);
const filter = filterRoutes(clients, store), templates = templateRoutes(store);
const chat = chatRoutes(clients, store);
const glacier = playerAdminRoutes(clients, store);
Object.assign(routes, players.exact, reports.exact, filter.exact, chat.exact, templates.exact, glacier.exact, staffRoutes(store, roleSync), auditRoutes(store), cdnRoutes(clients, store, { dir: cfg.uploadDir, maxBytes: cfg.uploadMaxBytes }));

// Disabled staff (incl. emails taken out of PANEL_OWNERS) lose their game
// role too: now, and every 10 minutes in case a server was down.
const RECONCILE_MS = 10 * 60_000;
const reconcile = () => roleSync.reconcileDisabled().catch((err) => console.error(`[PANEL] reconcile failed: ${(err as Error).message}`));
reconcile();
setInterval(reconcile, RECONCILE_MS);

// Unknown pages still go through the pipeline, so a non-staff request gets
// the same 403 and learns nothing about which pages exist.
const notFound: RouteDef = {
  action: "dashboard.view", method: "GET",
  run: async ({ staff, csrf }) => withHeaders(new Response(page({ title: "Not found", staff, csrf, body: html`<p>No such page.</p>` }).toString(), { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } })),
};

const server = Bun.serve({
  hostname: process.env.ADMIN_PANEL_HOST || "0.0.0.0",
  port: cfg.port,
  idleTimeout: 30,
  // Never Bun's development error page (it shows messages and stacks).
  development: false,
  error(err) {
    console.error(`[PANEL] unhandled: ${err.stack}`);
    return withHeaders(new Response(errorPage(500, "Something went wrong. It has been logged.").toString(), { status: 500, headers: { "Content-Type": "text/html; charset=utf-8" } }));
  },
  async fetch(req) {
    const url = new URL(req.url);
    if (!cfg.team) {
      if (req.method === "GET" && url.pathname === "/login") {
        return loginPage();
      }
      if (req.method === "POST" && url.pathname === "/login") {
        const form = await req.formData();
        const username = String(form.get("username") || "");
        const password = String(form.get("password") || "");
        const authed = await authenticateAdminUser(gameRawDb, username, password);
        if (!authed) {
          return loginPage("Invalid username, password, or not an admin.");
        }
        const now = Date.now();
        store.db
          .query("INSERT OR IGNORE INTO staff (email, role, disabled, added_by, added_at, updated_at) VALUES (?, 'owner', 0, 'login', ?, ?)")
          .run(authed.toLowerCase(), now, now);
        const token = signAdminSession(cfg.csrfKey, authed);
        return new Response(null, {
          status: 303,
          headers: {
            Location: "/",
            "Set-Cookie": `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax`,
          },
        });
      }
      if (req.method === "POST" && url.pathname === "/logout") {
        return new Response(null, {
          status: 303,
          headers: {
            Location: "/login",
            "Set-Cookie": `${ADMIN_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
          },
        });
      }
      if (req.method === "GET" && url.pathname === "/static/panel.css") {
        return routes["GET /static/panel.css"]!.run({} as any);
      }
    }
    const route = routes[`${req.method} ${url.pathname}`] ?? players.match(req.method, url.pathname) ?? reports.match(req.method, url.pathname) ?? filter.match(req.method, url.pathname) ?? templates.match(req.method, url.pathname) ?? notFound;
    return pipeline.handle(req, route);
  },
});
console.log(`[PANEL] admin panel on http://127.0.0.1:${server.port} for https://${cfg.host}`);
