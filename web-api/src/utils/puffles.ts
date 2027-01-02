// Puffles: what the puffle screen sells (data/puffles.json, the client's
// PuffleCatalog ids and prices) and the rule for the names players give them.
import puffles from "../../data/puffles.json";
import { filterText } from "../services/moderation.ts";

const PRICES: Record<string, number> = puffles.puffles;
/** How many puffles one account can own (the client's PuffleConfig MaxOwnedPuffles). */
export const MAX_OWNED_PUFFLES: number = puffles.maxOwned;
// The head items puffles can wear (the client's PuffleOutfitCatalog ids). All free.
const OUTFITS = new Set<string>(puffles.outfits);

/** The coin price of a puffle the game sells, or null for an id it doesn't. */
export function puffleCost(puffleId: unknown): number | null {
    return typeof puffleId === "string" && Object.hasOwn(PRICES, puffleId) ? PRICES[puffleId]! : null;
}

/** Whether an id is a head item puffles can wear. */
export function isPuffleOutfit(outfit: unknown): outfit is string {
    return typeof outfit === "string" && OUTFITS.has(outfit);
}

export const MAX_PUFFLE_NAME = 20;

// The client's puffle ids are Guid.ToString("N"): 32 hex characters.
const OWNED_ID = /^[0-9a-f]{32}$/;

export function isOwnedPuffleId(id: unknown): id is string {
    return typeof id === "string" && OWNED_ID.test(id);
}

/**
 * A puffle name as it is stored: NFKC-folded and trimmed, 1 to 20
 * characters, no control characters or "<" ">" (Unity rich text), with the
 * chat filter's masking applied. null when it can't be used (empty, too
 * long, or the filter blocks it).
 */
export function cleanPuffleName(raw: unknown): string | null {
    if (typeof raw !== "string" || !raw.isWellFormed()) return null;
    const name = raw.normalize("NFKC").trim();
    const length = [...name].length;
    if (length < 1 || length > MAX_PUFFLE_NAME) return null;
    if (/[\p{Cc}\p{Cf}<>]/u.test(name)) return null;
    const filtered = filterText(name);
    return filtered.blocked ? null : filtered.text;
}
