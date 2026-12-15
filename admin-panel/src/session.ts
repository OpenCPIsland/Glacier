import crypto from "node:crypto";
import { Database } from "bun:sqlite";
import * as db from "../../web-api/src/database.ts";
import { verifyPassword } from "../../web-api/src/utils/passwords.ts";
import { effectiveRole } from "../../web-api/src/utils/staffRoles.ts";

export const ADMIN_SESSION_COOKIE = "admin_panel_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function signAdminSession(secret: string, username: string): string {
    const exp = Date.now() + SESSION_TTL_MS;
    const payload = Buffer.from(JSON.stringify({ u: username, exp })).toString("base64url");
    const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
    return `${payload}.${sig}`;
}

export function verifyAdminSession(secret: string, cookieHeader: string | null): { username: string } | null {
    if (!cookieHeader) return null;
    const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${ADMIN_SESSION_COOKIE}=([^;]+)`));
    if (!match) return null;
    const parts = decodeURIComponent(match[1]!).split(".");
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    const expected = crypto.createHmac("sha256", secret).update(payload!).digest("base64url");
    if (sig!.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig!), Buffer.from(expected))) {
        return null;
    }
    try {
        const data = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8"));
        if (!data.u || typeof data.exp !== "number" || Date.now() > data.exp) return null;
        return { username: String(data.u) };
    } catch {
        return null;
    }
}

export async function authenticateAdminUser(gameDb: Database, username: string, password: string): Promise<string | null> {
    const canonical = db.findUsernameNoCase(username.trim());
    if (!canonical) return null;
    const identity = gameDb
        .query("SELECT swid FROM player_identity WHERE username = ? LIMIT 1")
        .get(canonical) as { swid: string } | null;
    if (!identity) return null;
    const storedHash = db.getPlayerPassword(identity.swid);
    if (!storedHash) return null;
    const verified = await verifyPassword(password, storedHash);
    if (!verified.ok) return null;
    const roleRow = gameDb
        .query("SELECT role FROM players WHERE username = ? LIMIT 1")
        .get(canonical) as { role: string | null } | null;
    if (effectiveRole(canonical, roleRow?.role ?? null) !== "admin") return null;
    return canonical;
}

export function loginPage(error?: string): Response {
    const errHtml = error ? `<p style="color:#ff6b6b;margin:0 0 12px">${error.replace(/</g, "&lt;")}</p>` : "";
    return new Response(
        `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Admin Panel Login</title>
  <link rel="stylesheet" href="/static/panel.css" />
</head>
<body style="display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;">
  <form method="POST" action="/login" style="width:100%;max-width:360px;padding:24px;border:1px solid #2b313a;border-radius:10px;background:#161b22;">
    <h1 style="margin:0 0 16px;font-size:20px;">Admin Panel Login</h1>
    ${errHtml}
    <label style="display:block;margin-bottom:12px;">Username
      <input type="text" name="username" required autocomplete="username" style="width:100%;margin-top:4px;padding:8px;box-sizing:border-box;" />
    </label>
    <label style="display:block;margin-bottom:16px;">Password
      <input type="password" name="password" required autocomplete="current-password" style="width:100%;margin-top:4px;padding:8px;box-sizing:border-box;" />
    </label>
    <button type="submit" style="width:100%;padding:10px;cursor:pointer;">Sign in</button>
  </form>
</body>
</html>`,
        { status: error ? 401 : 200, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
}
