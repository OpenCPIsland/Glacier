import * as db from "../database.ts";
import { DEFAULT_COLOUR } from "../utils/appearance.ts";

db.db.exec(`
    CREATE TABLE IF NOT EXISTS avatar_images (
        swid TEXT PRIMARY KEY,
        png BLOB NOT NULL,
        colour INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    )
`);

export interface AvatarImage {
    png: Buffer;
    colour: number;
    updatedAt: number;
}

export function saveAvatarImage(swid: string, png: Buffer, colour: number): number {
    const updatedAt = Date.now();
    db.db
        .prepare(
            `INSERT INTO avatar_images (swid, png, colour, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(swid) DO UPDATE SET png = excluded.png, colour = excluded.colour, updated_at = excluded.updated_at`
        )
        .run(swid, png, colour, updatedAt);
    return updatedAt;
}

export function getAvatarImage(swid: string): AvatarImage | null {
    const row = db.db
        .prepare("SELECT png, colour, updated_at FROM avatar_images WHERE swid = ?")
        .get(swid) as { png: Uint8Array; colour: number; updated_at: number } | null;
    if (!row) return null;
    return { png: Buffer.from(row.png), colour: row.colour, updatedAt: row.updated_at };
}

export function profileColour(username: string): number {
    return db.getPlayerProfile(username).colour ?? DEFAULT_COLOUR;
}

export function currentAvatarImage(swid: string, username: string): AvatarImage | null {
    const image = getAvatarImage(swid);
    if (!image) return null;
    return profileColour(username) === image.colour ? image : null;
}
