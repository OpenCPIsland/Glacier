// One shared poller behind Home's live view. It runs only while someone is
// watching, makes one /online + /stats poll per tick however many people
// watch, signs the calls as the longest-connected viewer (so the listener
// logs name a real staff member), and re-checks every viewer each tick: a
// staff member who was disabled or lost players.view is cut off.
import { can } from "../shared/permissions.ts";
import type { Actor } from "../shared/signing.ts";
import type { Clients } from "./clients.ts";
import type { Store, StaffRow } from "./store.ts";
import { setOpenReports } from "./pages/layout.ts";

export interface LiveRoom { name: string; server: string; locale: string; count: number; }

export interface LiveEvent {
  online: number | null;
  openReports: number | null;
  activeMutes: number | null;
  activeBans: number | null;
  worlds: { world: string; total: number; rooms: LiveRoom[] }[];
  webapi: "up" | "down";
  game: "up" | "down";
}

interface Viewer { staff: StaffRow; actor: Actor; since: number; ctl: ReadableStreamDefaultController<Uint8Array>; }

const MAX_VIEW_MS = 10 * 60_000; // the browser reconnects, which re-checks Access and the staff list
const CHECK_TIMEOUT_MS = 4000;

/** A check that hangs or throws counts as no reply, so viewers never keep a stale "up". */
async function check<T>(call: Promise<T>): Promise<T | { ok: false; detail: string }> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ ok: false; detail: string }>((done) => { timeout = setTimeout(() => done({ ok: false, detail: "timed out" }), CHECK_TIMEOUT_MS); });
  try { return await Promise.race([call, late]); }
  catch (err) { return { ok: false, detail: (err as Error).message }; }
  finally { clearTimeout(timeout); }
}

/** "Glacier:en_US:Town::1;hash;2018-110-10;NONE" -> { server: "Glacier", locale: "en_US", name: "Town" }.
 *  Anything that doesn't match keeps the raw string as the name. */
function parseRoom(raw: string): { server: string; locale: string; name: string } {
  const head = raw.split(";")[0] ?? raw;
  const [server, locale, name] = head.split(":");
  if (!server || !locale || !name) return { server: "", locale: "", name: raw };
  return { server, locale, name };
}

export function makeLive(clients: Clients, store: Store, opts: { intervalMs?: number; maxViewMs?: number } = {}) {
  const interval = opts.intervalMs ?? 5000;
  const maxView = opts.maxViewMs ?? MAX_VIEW_MS;
  const enc = new TextEncoder();
  const viewers = new Set<Viewer>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  let latest: LiveEvent | null = null;

  const send = (v: Viewer, ev: LiveEvent) => {
    try { v.ctl.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`)); } catch { drop(v); }
  };
  const drop = (v: Viewer) => {
    viewers.delete(v);
    try { v.ctl.close(); } catch { /* already closed */ }
    if (viewers.size === 0) { clearTimeout(timer); timer = undefined; latest = null; }
  };

  /** Groups by world, then merges instances of the same server/locale/room into one card. */
  function group(players: any[]): LiveEvent["worlds"] {
    const worlds = new Map<string, Map<string, LiveRoom>>();
    for (const p of players) {
      const w = typeof p?.world === "string" && p.world ? p.world : "?";
      const raw = typeof p?.room === "string" && p.room ? p.room : "?";
      const info = parseRoom(raw);
      const key = `${info.server}|${info.locale}|${info.name}`;
      const rooms = worlds.get(w) ?? new Map<string, LiveRoom>();
      const cur = rooms.get(key) ?? { ...info, count: 0 };
      cur.count++;
      rooms.set(key, cur);
      worlds.set(w, rooms);
    }
    return [...worlds].map(([world, rooms]) => ({
      world,
      total: [...rooms.values()].reduce((a, b) => a + b.count, 0),
      rooms: [...rooms.values()].sort((a, b) => b.count - a.count),
    })).sort((a, b) => b.total - a.total);
  }

  async function tick() {
    timer = undefined;
    if (polling) return;
    polling = true;
    try {
      // Re-check everyone first; whoever can't watch any more is closed.
      const now = Date.now();
      for (const v of [...viewers]) {
        const s = store.getStaff(v.staff.email);
        if (!s || s.disabled || !can(s.role, s.extras, "players.view") || now - v.since > maxView) { drop(v); continue; }
        v.staff = s; v.actor = { email: s.email, role: s.role, extras: s.extras };
      }
      if (viewers.size === 0) return;
      const lead = [...viewers].sort((a, b) => a.since - b.since)[0]!;
      const [online, stats, health] = await Promise.all([
        check(clients.callGameServer(lead.actor, "players.view", "GET", "/online")),
        check(clients.callWebApi(lead.actor, "dashboard.view", "GET", "/stats")),
        check(clients.callWebApi(lead.actor, "dashboard.view", "GET", "/health")),
      ]);
      const gameUp = online.ok && online.status === 200 && Array.isArray(online.json?.players);
      const statsOk = stats.ok && stats.status === 200;
      const webUp = health.ok && health.status === 200;
      const num = (v: unknown) => (typeof v === "number" ? v : null);
      const players: any[] = gameUp ? (online as any).json.players : [];
      const ev: LiveEvent = {
        online: gameUp ? players.length : null,
        openReports: statsOk ? num((stats as any).json?.openReports) : null,
        activeMutes: statsOk ? num((stats as any).json?.activeMutes) : null,
        activeBans: statsOk ? num((stats as any).json?.activeBans) : null,
        worlds: gameUp ? group(players) : [],
        webapi: webUp ? "up" : "down",
        game: gameUp ? "up" : "down",
      };
      // Log changes only, with the reason, so the journal says why something is "down".
      const why = (r: any) => (r.ok ? `HTTP ${r.status}` : r.detail);
      if (ev.webapi !== latest?.webapi) console.log(`[PANEL] live: web API ${ev.webapi} (${why(health)})`);
      if (ev.game !== latest?.game) console.log(`[PANEL] live: game server ${ev.game} (${why(online)})`);
      latest = ev;
      if (ev.openReports !== null) setOpenReports(ev.openReports);
      for (const v of [...viewers]) send(v, ev);
    } finally {
      polling = false;
      if (viewers.size > 0 && !timer) timer = setTimeout(tick, interval);
    }
  }

  return {
    subscribe(staff: StaffRow, actor: Actor, signal?: AbortSignal): ReadableStream<Uint8Array> {
      let me: Viewer | undefined;
      return new ReadableStream<Uint8Array>({
        start(ctl) {
          me = { staff, actor, since: Date.now(), ctl };
          viewers.add(me);
          signal?.addEventListener("abort", () => me && drop(me));
          if (latest) send(me, latest);
          if (!timer && !polling) timer = setTimeout(tick, 0);
        },
        cancel() { if (me) drop(me); },
      });
    },
  };
}