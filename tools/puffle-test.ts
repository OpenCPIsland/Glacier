// Puffles: buying, naming, equipping and the export/import of player data
// in the web API, and what the room sees of a player's puffle in the game
// server.
// - prices are the server's (data/puffles.json), not the client's;
// - names follow the puffle name rule and the chat filter;
// - for a signed login the "puffle" and "pufflename" variables come from
//   the web API's record, never from what the client says;
// - the puffle screen's data goes through export and import unchanged.
import { startWebApi, makeChecker } from "./lib/harness.ts";
import { startGameServer, GameClient, sleep } from "./lib/sfs-client.ts";
import { SFSObjectWriter, SFSArrayWriter } from "../smartfox-server/src/sfs-wire.ts";
import puffles from "../web-api/data/puffles.json";
import sfsPuffles from "../smartfox-server/data/puffles.json";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { check, finish } = makeChecker();
const KEY = "test-join-key-" + Math.random().toString(36).slice(2);
const api = await startWebApi({ env: { ALLOW_SWID_AUTH: "1", JOIN_SIGNING_KEY: KEY } });
const gs = await startGameServer(api, KEY);

const stringVar = (name: string, value: string | null) => {
  const entry = new SFSArrayWriter().putUtfString(name);
  if (value === null) entry.putVariableType("null").putNull().putBool(false);
  else entry.putVariableType("string").putUtfString(value).putBool(false);
  return new SFSObjectWriter().putSFSArray("vl", new SFSArrayWriter().putSFSArray(entry));
};
const call = async (c: GameClient, method: string, path: string, body?: unknown) => {
  const r = await fetch(`${api.base}${path}`, { method, headers: c.auth(), body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};

// Runs export or import of player data in its own process on the test's database.
async function playerData(fn: "export" | "import", username: string, content = ""): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "iceberg-puffle-"));
  const script = join(dir, "run.ts");
  writeFileSync(script, `import { exportPlayerData, importPlayerData } from ${JSON.stringify(`${api.dir}/src/services/playerData.ts`)};
const [fn, username, file, out] = process.argv.slice(2);
await Bun.write(out, fn === "export" ? exportPlayerData(username) : JSON.stringify(importPlayerData(username, await Bun.file(file).text())));`);
  const file = join(dir, "data.json");
  writeFileSync(file, content);
  const out = join(dir, "out.json");
  const proc = Bun.spawn(["bun", "run", script, fn, username, file, out], { cwd: api.dir, env: { ...process.env, ICEBERG_DB_PATH: api.dbPath }, stdout: "ignore", stderr: "pipe" });
  await proc.exited;
  if (proc.exitCode !== 0) throw new Error(await new Response(proc.stderr).text());
  return await Bun.file(out).text();
}

try {
  check(JSON.stringify(Object.keys(puffles.puffles)) === JSON.stringify(sfsPuffles.ids), "the game server knows the same puffles as the web API");

  const watcher = new GameClient(api, gs.port, "{PUFF-WATCHER}", "PuffWatcher");
  const owner = new GameClient(api, gs.port, "{PUFF-OWNER}", "PuffOwner");
  const other = new GameClient(api, gs.port, "{PUFF-OTHER}", "PuffOther");
  await watcher.connect();

  // ---- the web API ----
  await fetch(`${api.base}/player/v1`, { headers: owner.auth() });
  await fetch(`${api.base}/player/v1`, { headers: other.auth() });
  const empty = await call(owner, "GET", "/puffle/v1/inventory");
  check(empty.status === 200 && empty.body?.puffles?.length === 0 && empty.body.equippedId === null, `a new player has no puffles (${JSON.stringify(empty.body)})`);
  const coins = (await call(owner, "GET", "/player/v1")).body?.assets?.coins ?? (await call(owner, "GET", "/player/v1")).body?.data?.assets?.coins;

  const bought = await call(owner, "POST", "/puffle/v1/purchase", { puffleId: "blue", name: "  Fluffy ", cost: 0 });
  const blueId = bought.body?.purchasedId;
  check(bought.status === 200 && /^[0-9a-f]{32}$/.test(blueId), `buying a puffle -> ${bought.status} ${JSON.stringify(bought.body).slice(0, 120)}`);
  check(bought.body?.inventory?.puffles?.[0]?.name === "Fluffy" && bought.body.inventory.puffles[0].puffleId === "blue", "the puffle is stored with its name, trimmed");
  if (typeof coins === "number") check(bought.body?.newCoinTotal === coins - puffles.puffles.blue, `it costs the server's price, not the client's (${coins} -> ${bought.body?.newCoinTotal})`);
  else check(bought.body?.newCoinTotal === 1000 - puffles.puffles.blue, `it costs the server's price, not the client's (${bought.body?.newCoinTotal})`);

  for (const [what, body] of [
    ["an unknown puffle", { puffleId: "dragon", name: "Smaug" }],
    ["an empty name", { puffleId: "red", name: "   " }],
    ["a name over 20 characters", { puffleId: "red", name: "x".repeat(21) }],
    ["rich text in a name", { puffleId: "red", name: "<b>Big</b>" }],
    ["no name", { puffleId: "red" }],
  ] as const) {
    const r = await call(owner, "POST", "/puffle/v1/purchase", body);
    check(r.status === 400, `${what} is refused (${r.status})`);
  }
  const afterRefusals = await call(owner, "GET", "/puffle/v1/inventory");
  check(afterRefusals.body?.puffles?.length === 1, "refused purchases buy nothing");

  const poor = await call(owner, "POST", "/puffle/v1/purchase", { puffleId: "purple_ghost", name: "Boo", cost: 0 });
  check(poor.status === 200 && poor.body?.purchasedId === null && poor.body.inventory.puffles.length === 1, `a puffle the player can't afford isn't bought (${JSON.stringify(poor.body).slice(0, 100)})`);
  check(poor.body?.newCoinTotal === bought.body?.newCoinTotal, "and costs nothing");

  const renamed = await call(owner, "POST", "/puffle/v1/rename", { id: blueId, name: "Bubbles" });
  check(renamed.status === 200 && renamed.body?.puffles?.[0]?.name === "Bubbles", "renaming a puffle");
  const stolen = await call(other, "POST", "/puffle/v1/rename", { id: blueId, name: "Mine" });
  check(stolen.status === 400, `another player can't rename it (${stolen.status})`);
  const notTheirs = await call(other, "POST", "/puffle/v1/equip", { id: blueId });
  check(notTheirs.body?.equippedId === null, "or take it out");

  const equipped = await call(owner, "POST", "/puffle/v1/equip", { id: blueId });
  check(equipped.status === 200 && equipped.body?.equippedId === blueId, "taking a puffle out");

  // ---- export and import ----
  const exported = JSON.parse(await playerData("export", usernameOf(owner.swid)));
  check(exported.Puffles?.Puffles?.length === 1 && exported.Puffles.EquippedId === blueId && exported.Puffles.Puffles[0].name === "Bubbles", `the export carries the puffles (${JSON.stringify(exported.Puffles)})`);

  exported.Puffles.Puffles.push({ id: "not-a-client-id", puffleId: "gold", name: "Goldie" });
  exported.Puffles.EquippedId = "not-a-client-id";
  const summary = JSON.parse(await playerData("import", usernameOf(other.swid), JSON.stringify(exported)));
  check(summary.puffles === 2, `the import counts the puffles (${JSON.stringify(summary)})`);
  const imported = await call(other, "GET", "/puffle/v1/inventory");
  const goldie = imported.body?.puffles?.find((p: any) => p.puffleId === "gold");
  check(imported.body?.puffles?.length === 2 && /^[0-9a-f]{32}$/.test(goldie?.id ?? ""), `imported puffles keep names, and odd ids get new ones (${JSON.stringify(imported.body).slice(0, 160)})`);
  check(imported.body?.equippedId === goldie?.id, "the equipped puffle follows its new id");

  const noSection = { ...exported };
  delete (noSection as any).Puffles;
  await playerData("import", usernameOf(other.swid), JSON.stringify(noSection));
  check((await call(other, "GET", "/puffle/v1/inventory")).body?.puffles?.length === 2, "a file from before puffles keeps the account's puffles");

  const bad = { ...exported, Puffles: { Puffles: [{ id: blueId, puffleId: "dragon", name: "Smaug" }], EquippedId: null } };
  let refused = "";
  try { await playerData("import", usernameOf(other.swid), JSON.stringify(bad)); } catch (e) { refused = String(e); }
  check(/Puffles\.Puffles\[0\]\.puffleId/.test(refused), `an import with an unknown puffle is refused (${refused.split("\n").find((l) => l.includes("Puffles")) ?? refused.slice(0, 80)})`);
  check((await call(other, "GET", "/puffle/v1/inventory")).body?.puffles?.length === 2, "and changes nothing");

  // ---- the game server ----
  watcher.clear();
  await owner.connect();
  await sleep(600);
  const atLogin = watcher.varsOf(owner.myId);
  check(atLogin.some((v) => v.puffle === "blue") && atLogin.some((v) => v.pufflename === "Bubbles"), `the room sees the saved puffle and its name at login (${JSON.stringify(atLogin).slice(0, 160)})`);

  watcher.clear();
  owner.send(0, 12, stringVar("puffle", "gold"));
  owner.send(0, 12, stringVar("pufflename", "Faked"));
  await sleep(500);
  check(watcher.varsOf(owner.myId).length === 0, `a puffle the web API doesn't have isn't relayed (${JSON.stringify(watcher.varsOf(owner.myId))})`);

  await call(owner, "POST", "/puffle/v1/rename", { id: blueId, name: "Sir Bubbles" });
  watcher.clear();
  owner.send(0, 12, stringVar("pufflename", "Sir Bubbles"));
  await sleep(500);
  check(watcher.varsOf(owner.myId).some((v) => v.pufflename === "Sir Bubbles"), `a saved rename is relayed (${JSON.stringify(watcher.varsOf(owner.myId))})`);

  // Players who never send a position are announced after a 3 s grace.
  await sleep(3200);
  const late = new GameClient(api, gs.port, "{PUFF-LATE}", "PuffLate");
  await late.connect();
  await sleep(500);
  const snapshot = late.added.find((a) => a.id === owner.myId)?.vars;
  check(snapshot?.puffle === "blue" && snapshot?.pufflename === "Sir Bubbles", `a late joiner is sent the puffle (${JSON.stringify(snapshot).slice(0, 160)})`);

  await call(owner, "POST", "/puffle/v1/equip", { id: null });
  watcher.clear();
  owner.send(0, 12, stringVar("puffle", null));
  await sleep(500);
  const away = watcher.varsOf(owner.myId);
  check(away.some((v) => "puffle" in v && v.puffle == null) && away.some((v) => "pufflename" in v && v.pufflename == null), `putting the puffle away clears it for the room (${JSON.stringify(away)})`);

  check(!owner.closed && !watcher.closed && !late.closed, "nobody was disconnected");
} finally {
  gs.stop();
  await api.stop();
}
finish(gs.logs());

function usernameOf(swid: string): string {
  const { Database } = require("bun:sqlite");
  const db = new Database(api.dbPath);
  const row = db.query("SELECT username FROM player_identity WHERE swid = ?").get(swid) as any;
  db.close();
  return row.username;
}
