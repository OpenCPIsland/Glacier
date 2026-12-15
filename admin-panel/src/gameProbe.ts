// Whether the game server is answering. The signed admin listener (8092) has
// the live session list. The notify port is the fallback when that listener
// isn't running. Neither answering is "down" — an empty success is not.
import { signHeaders, type Actor } from "../shared/signing.ts";
import type { CallResult } from "./clients.ts";
import { internalSecret } from "../../web-api/src/utils/internalSecret.ts";

async function readJson(res: Response): Promise<any> {
  try { return await res.json(); } catch { return null; }
}

function asOnline(path: "/health" | "/online", players: unknown[]): CallResult {
  if (path === "/health") return { ok: true, status: 200, json: { ok: true, online: players.length } };
  return { ok: true, status: 200, json: { players } };
}

async function trySigned(path: "/health" | "/online", actor: Actor, secret: string): Promise<CallResult | null> {
  if (!secret) return null;
  const port = Number(process.env.SFS_ADMIN_PORT) || 8092;
  const action = path === "/health" ? "dashboard.view" : "players.view";
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "GET",
      headers: { "Content-Type": "application/json", ...signHeaders(secret, "GET", path, "", actor, action) },
      signal: AbortSignal.timeout(2000),
    });
    const json = await readJson(res);
    if (res.status !== 200 || !json) return null;
    if (path === "/online" && !Array.isArray(json.players)) return null;
    if (path === "/health" && json.ok !== true) return null;
    return { ok: true, status: 200, json };
  } catch {
    return null;
  }
}

async function tryNotify(path: "/health" | "/online"): Promise<CallResult | null> {
  const port = Number(process.env.SFS_NOTIFY_PORT) || 9339;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/online`, {
      method: "GET",
      headers: { "X-Internal-Secret": internalSecret() },
      signal: AbortSignal.timeout(2000),
    });
    const json = await readJson(res);
    if (!res.ok || !json || !Array.isArray(json.players)) return null;
    return asOnline(path, json.players);
  } catch {
    return null;
  }
}

export async function probeGameServer(path: "/health" | "/online", actor: Actor, secret: string): Promise<CallResult> {
  return (await trySigned(path, actor, secret))
    ?? (await tryNotify(path))
    ?? { ok: false, unreachable: true, detail: "game server unreachable" };
}
