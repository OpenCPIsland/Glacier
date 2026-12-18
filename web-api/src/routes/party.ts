/**
 * Party Routes
 *
 * - GET  /cdn/party-schedule.json        public: calendar, mode, forced party
 * - GET  /api/internal/party             game server: mode, party, active keys
 * - POST /api/internal/party-override    game server: set mode / party
 *
 * All three follow the stored party schedule (services/partyStore.ts), the
 * same one the admin panel edits.
 */
import express from "express";
import { isInternalRequest } from "../utils/internalSecret.ts";
import { logSafe } from "../utils/logSafe.ts";
import { applyChange, currentResolved, findParty, getSchedule, type Change } from "../services/partyStore.ts";
import { FORCED_END, type CatalogParty } from "../services/partySchedule.ts";

const router = express.Router();

type Mode = "auto" | "party" | "none";
const keyOfParty = (p: { id: number; name: string }) => `${p.id}|${p.name}`;

function liveState(now: Date = new Date()) {
    const schedule = getSchedule(now);
    const { resolved, catalog } = currentResolved(now);
    const byId = new Map(catalog.parties.map((p) => [p.id, p]));
    const forced = schedule.forced ? byId.get(schedule.forced.partyId) : undefined;
    const mode: Mode = schedule.allOff ? "none" : forced ? "party" : "auto";
    const t = now.getTime();
    const partyWindows = resolved.windows.filter((w) => w.kind === "party");
    const active = [...new Set(partyWindows.filter((w) => Date.parse(w.start) <= t && t < Date.parse(w.end)).map((w) => w.partyId))]
        .map((id) => byId.get(id)).filter((p): p is CatalogParty => !!p).map(keyOfParty);
    // The game reads start/end as month-day in the current year only. A skipped or ended-early party has no
    // window left this year (the next one is next year, with the same month-day), which the game would still
    // read as running today. For that case the dates go out as an empty range (start = end) so it stays
    // calendar:true but doesn't run; the real dates go out once the window starts this year.
    const year = now.getUTCFullYear();
    const today = `${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
    const gameReadsActive = (start: string, end: string) => (start <= end ? start <= today && today < end : today >= start);
    const calendar = catalog.parties.map((p) => {
        const next = partyWindows
            .filter((w) => w.partyId === p.id && !w.end.startsWith(FORCED_END) && Date.parse(w.end) > t)
            .sort((a, b) => a.start.localeCompare(b.start))[0];
        if (!next) return { id: p.id, name: p.name, start: p.defaultStart, end: p.defaultEnd, calendar: false };
        const startYear = Number(next.start.slice(0, 4));
        const endYear = Number(next.end.slice(0, 4));
        const start = next.start.slice(5, 10), end = next.end.slice(5, 10);
        // Started last year and still running (a new-year wrap): the game looks for it starting this year, so start it Jan 1.
        if (startYear === year - 1 && endYear === year) return { id: p.id, name: p.name, start: "01-01", end, calendar: true };
        if (startYear > year && gameReadsActive(start, end)) return { id: p.id, name: p.name, start, end: start, calendar: true };
        return { id: p.id, name: p.name, start, end, calendar: true };
    });
    return { mode, party: mode === "party" && forced ? keyOfParty(forced) : null, active, calendar, parties: catalog.parties };
}

router.get("/cdn/party-schedule.json", (_req, res) => {
    const s = liveState();
    res.set("Cache-Control", "public, max-age=60");
    res.json({ version: 1, mode: s.mode, party: s.party, calendar: s.calendar, serverTime: Date.now() });
});

router.get("/api/internal/party", (req, res) => {
    if (!isInternalRequest(req)) return res.status(403).json({ error: "Forbidden" });
    const s = liveState();
    res.json({ mode: s.mode, party: s.party, active: s.active });
});

router.post("/api/internal/party-override", express.json(), (req, res) => {
    if (!isInternalRequest(req)) return res.status(403).json({ error: "Forbidden" });
    const body = req.body ?? {};
    const mode = body.mode as Mode;
    if (mode !== "auto" && mode !== "party" && mode !== "none") return res.status(400).json({ error: "bad mode" });
    const setBy = typeof body.setBy === "string" && body.setBy ? `in-game:${body.setBy.slice(0, 64)}` : "in-game";

    const { catalog } = currentResolved();
    let target: CatalogParty | undefined;
    if (mode === "party") {
        target = findParty(catalog.parties, typeof body.party === "string" ? body.party : "");
        if (!target) return res.status(400).json({ error: "unknown party", valid: catalog.parties.map((p) => p.name) });
    }

    const cur = getSchedule();
    const steps: Change[] = [];
    if (mode === "none") {
        if (!cur.allOff) steps.push({ op: "allOff", on: true });
    } else {
        if (cur.allOff) steps.push({ op: "allOff", on: false });
        if (mode === "party" && cur.forced?.partyId !== target!.id) steps.push({ op: "force", partyId: target!.id });
        if (mode === "auto" && cur.forced) steps.push({ op: "unforce" });
    }
    for (const change of steps) {
        const r = applyChange(change, getSchedule().rev, setBy, { runAnyway: false });
        if (!r.ok) return res.status(400).json({ error: r.error });
    }

    console.log(`[${new Date().toISOString()}] [PARTY] in-game set mode=${mode} party=${target ? keyOfParty(target) : "-"} by ${logSafe(setBy, 72)}`);
    const s = liveState();
    res.json({ mode: s.mode, party: s.party, active: s.active });
});

export default router;