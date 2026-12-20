/**
 * Resumable CDN uploads from the Unity release tools (services/cdnUploads.ts
 * is the session logic; services/cdnTokens.ts the tokens):
 *
 * - GET  /cdn-upload/bases            bases that exist (token required)
 * - GET  /cdn-upload/releases         imported releases, newest first
 * - POST /cdn-upload/begin            {kind:"base"|"release", clientVersion,
 *                                      id?, files:[{path,size,sha256}]} -> {session}
 * - GET  /cdn-upload/:session         per-file received bytes
 * - PUT  /cdn-upload/:session/<Platform>/<file>
 *        Content-Range: bytes <start>-<end>/<total>, raw octet-stream body;
 *        the chunk must continue the file exactly, a short/failed body is
 *        truncated back so a retry starts from the same offset.
 * - POST /cdn-upload/:session/commit  verify hashes, import, close
 *
 * This is the API tools/cdn-upload.ts was written against.
 *
 * Auth is the panel-issued upload token (Authorization: Bearer icb_...),
 * checked on every request, so revoking a token stops a live session.
 * Body parsers in server.ts leave octet-stream bodies alone, which is what
 * the chunk route reads. Every use is written to cdn_upload_log.
 */
import express from "express";
import { createHash } from "node:crypto";
import { createWriteStream, truncateSync } from "node:fs";
import { begin, chunkTarget, commit, expireSessions, status } from "../services/cdnUploads.ts";
import { listBases, listReleases } from "../services/cdnConfig.ts";
import { logUpload, pruneUploadLog, verifyToken, type UploadLogEntry } from "../services/cdnTokens.ts";
import { clientAddress, rateLimit } from "../utils/rateLimit.ts";
import { logSafe } from "../utils/logSafe.ts";

const router = express.Router();

const perToken = rateLimit({
    name: "cdn-upload/token", envVar: "CDN_UPLOAD_PER_TOKEN_PER_MIN", defaultLimit: 3000, windowMs: 60_000,
    keyOf: (req) => {
        const raw = req.headers.authorization ?? "";
        return raw ? createHash("sha256").update(raw).digest("hex").slice(0, 32) : null;
    },
    onLimited: (res) => res.status(429).json({ error: "too many upload requests; slow down" }),
});

// Failed-auth attempts per address (env CDN_UPLOAD_AUTH_FAILS_PER_MIN, 0 = off).
const authFails = new Map<string, { count: number; resetAt: number }>();
function authFailLimited(address: string): boolean {
    const raw = Number(process.env.CDN_UPLOAD_AUTH_FAILS_PER_MIN ?? 20);
    const limit = Number.isFinite(raw) ? raw : 20;
    if (!(limit > 0)) return false;
    const now = Date.now();
    let e = authFails.get(address);
    if (!e || e.resetAt <= now) { e = { count: 0, resetAt: now + 60_000 }; authFails.set(address, e); }
    return ++e.count > limit;
}

interface TokenInfo { id: number; label: string }

function refuse(res: express.Response, statusCode: number, error: string) {
    return res.status(statusCode).json({ error });
}

function logUse(req: express.Request, token: TokenInfo | null, action: string, result: UploadLogEntry["result"], detail?: string) {
    try { logUpload({ tokenId: token?.id ?? null, label: token?.label ?? null, address: clientAddress(req), action, detail, result }); } catch { /* logging never breaks an upload */ }
}

router.use("/cdn-upload", perToken, (req, res, next) => {
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? verifyToken(header.slice(7).trim()) : null;
    if (!token) {
        const limited = authFailLimited(clientAddress(req));
        logUse(req, null, "auth", "refused");
        return refuse(res, limited ? 429 : 401, limited ? "too many failed attempts; try again in a minute" : "bad or missing upload token");
    }
    (req as any).uploadToken = token as TokenInfo;
    next();
});

const tokenOf = (req: express.Request): TokenInfo => (req as any).uploadToken;

router.get("/cdn-upload/bases", (req, res) => {
    logUse(req, tokenOf(req), "bases", "ok");
    res.json({ bases: listBases() });
});

router.get("/cdn-upload/releases", (req, res) => {
    logUse(req, tokenOf(req), "releases", "ok");
    res.json({ releases: listReleases() });
});

router.post("/cdn-upload/begin", (req, res) => {
    const t = tokenOf(req);
    expireSessions();
    const r = begin(req.body, t.id);
    logUse(req, t, "begin", r.status === 200 ? "ok" : "refused", typeof req.body?.kind === "string" ? req.body.kind : undefined);
    res.status(r.status).json(r.json);
});

router.get("/cdn-upload/:session", (req, res) => {
    const t = tokenOf(req);
    const r = status(req.params.session!, t.id);
    res.status(r.status).json(r.json);
});

const RANGE = /^bytes (\d+)-(\d+)\/(\d+)$/;
// PUT, and POST too: some HTTP stacks only do GET/POST well.
function chunk(req: express.Request, res: express.Response) {
    const t = tokenOf(req);
    const session = req.params.session!;
    const path = String((req.params as any)[0] ?? "");
    const m = RANGE.exec(req.headers["content-range"] ?? "");
    if (!path || !m) {
        logUse(req, t, "chunk", "refused", path || undefined);
        return refuse(res, 400, "chunk needs /cdn-upload/<session>/<Platform>/<file> and Content-Range: bytes <start>-<end>/<total>");
    }
    const [, s, e, tot] = m as unknown as [string, string, string, string];
    const target = chunkTarget(session, t.id, path, Number(s), Number(e), Number(tot));
    if (!target.ok) {
        logUse(req, t, "chunk", "refused", path);
        const err = target as { ok: false; status: number; error: string };
        return refuse(res, err.status, err.error);
    }
    const start = Number(s), expected = Number(e) - start + 1;
    let received = 0;
    const out = createWriteStream(target.file, { flags: "a" });
    const rollback = () => { try { out.close(); truncateSync(target.file, start); } catch { /* best effort */ } };
    req.pipe(out);
    req.on("data", (chunk: Buffer) => { received += chunk.length; });
    out.on("error", () => { rollback(); logUse(req, t, "chunk", "error", path); if (!res.headersSent) refuse(res, 500, "writing the chunk failed"); });
    req.on("error", () => { rollback(); logUse(req, t, "chunk", "error", path); if (!res.headersSent) refuse(res, 400, "the chunk body failed; resend it"); });
    out.on("finish", () => {
        if (received !== expected) {
            rollback();
            logUse(req, t, "chunk", "refused", path);
            return refuse(res, 400, `chunk body was ${received} bytes, expected ${expected}; it was discarded`);
        }
        logUse(req, t, "chunk", "ok", path);
        res.json({ path, received: start + received });
    });
}
// Registered before the chunk wildcard: "commit" would otherwise read as a file path.
router.post("/cdn-upload/:session/commit", async (req, res) => {
    const t = tokenOf(req);
    const r = await commit(req.params.session!, t.id, t.label);
    logUse(req, t, "commit", r.status === 200 ? "ok" : (r.status >= 500 ? "error" : "refused"), String(r.json?.release?.id ?? req.params.session).slice(0, 80));
    res.status(r.status).json(r.json);
});

router.put("/cdn-upload/:session/*", chunk);
router.post("/cdn-upload/:session/*", chunk);

// Hourly housekeeping (the "run hourly" note in cdnTokens.ts meant this route).
const sweep = setInterval(() => { try { pruneUploadLog(); expireSessions(); } catch (e) { console.log(`[CDN-UPLOAD] sweep failed: ${logSafe((e as Error).message)}`); } }, 3_600_000);
sweep.unref?.();

export default router;
