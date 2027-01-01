// What a player looks like, as the web API has it saved: the colour, the
// equipped tube, the worn clothing and the puffle following them. The outfit endpoint answers with it,
// and the game server asks for it (/api/internal/appearance) to check what a
// client says about itself, since the client is the one relaying these
// values to the other players in its room.
import * as db from "../database.ts";

export interface OutfitPart {
    equipmentId: number;
    dateTimeCreated: number;
    definitionId: number;
    parts: number[];
}

/** The worn items among the account's own equipment (ids it doesn't own never appear). */
export function outfitParts(username: string): OutfitPart[] {
    const worn = db.getOutfit(username);
    return db.getEquipment(username)
        .filter((eq) => worn.includes(eq.equipmentId))
        .map((eq) => ({
            equipmentId: eq.equipmentId,
            dateTimeCreated: eq.dateTimeCreated,
            definitionId: eq.definitionId,
            parts: eq.parts || [],
        }));
}

export const DEFAULT_COLOUR = 6;

export function appearanceOf(username: string): { colour: number; tubeId: number; parts: OutfitPart[]; puffleId: string | null; puffleName: string | null; puffleOutfit: string | null } {
    const puffle = db.getEquippedPuffle(username);
    return {
        colour: db.getPlayerProfile(username).colour ?? DEFAULT_COLOUR,
        tubeId: db.getEquippedTube(username),
        parts: outfitParts(username),
        puffleId: puffle?.puffleId ?? null,
        puffleName: puffle?.name ?? null,
        puffleOutfit: db.getEquippedPuffleOutfit(username),
    };
}
