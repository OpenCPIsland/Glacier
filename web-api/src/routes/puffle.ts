/**
 * Puffle Routes
 *
 * The puffles a player buys, names and takes out from the puffle screen.
 * Each response is the client's PuffleInventory (plain JSON, not signed).
 *
 * Endpoints:
 * - GET  /puffle/v1/inventory - Get owned puffles (GetPuffleInventoryOperation)
 * - POST /puffle/v1/purchase  - Buy and name a puffle (PurchasePuffleOperation)
 * - POST /puffle/v1/rename    - Rename an owned puffle (RenamePuffleOperation)
 * - POST /puffle/v1/free     - Send an owned puffle back to the Puffle Wilds (FreePuffleOperation)
 * - POST /puffle/v1/equip     - Take a puffle out, or put it away (EquipPuffleOperation)
 * - GET  /puffle/v1/roaming        - Whether the player's puffles roam in their igloo (GetPuffleRoamingOperation)
 * - POST /puffle/v1/roaming        - Turn igloo roaming on or off (SetPuffleRoamingOperation)
 * - GET  /puffle/v1/roaming/:owner - An igloo owner's roaming puffles, for visitors (GetOwnerRoamingPufflesOperation)
 * - POST /puffle/v1/outfit    - Put a head item on the puffle, or take it off (EquipPuffleOutfitOperation)
 */

import express from "express";
import { randomBytes } from "node:crypto";
const router = express.Router();
import * as db from "../database.ts";
import { puffleCost, cleanPuffleName, isOwnedPuffleId, isPuffleOutfit, MAX_OWNED_PUFFLES } from "../utils/puffles.ts";

/**
 * GET /puffle/v1/inventory
 * Response: PuffleInventory { puffles: [{ id, puffleId, name, outfit }], equippedId, equippedOutfit }
 */
router.get('/puffle/v1/inventory', (req, res) => {
    const { username } = req.player;
    res.json(db.getPuffleInventory(username));
});

/**
 * POST /puffle/v1/purchase
 * Request: PufflePurchaseRequest { puffleId, name, cost }. The price is the
 * server's own (data/puffles.json); the client's cost is ignored.
 * Response: PufflePurchaseResponse { inventory, purchasedId, newCoinTotal }.
 * Like the client's offline purchase, a player who can't afford it, or who
 * already owns MAX_OWNED_PUFFLES, gets purchasedId null and nothing is bought.
 */
router.post('/puffle/v1/purchase', (req, res) => {
    const { username } = req.player;
    const puffleId = req.body?.puffleId;
    const price = puffleCost(puffleId);
    if (price === null) {
        console.log(`[PUFFLE] ${username} purchase refused (unknown puffle ${JSON.stringify(String(puffleId)).slice(0, 40)})`);
        return res.status(400).json({ code: 'UNKNOWN_PUFFLE' });
    }
    const name = cleanPuffleName(req.body?.name);
    if (name === null) {
        console.log(`[PUFFLE] ${username} purchase refused (name)`);
        return res.status(400).json({ code: 'BAD_NAME' });
    }

    const bought = db.inTransaction(() => {
        if (db.getPlayerCoins(username) < price) return null;
        if (db.getPuffleInventory(username).puffles.length >= MAX_OWNED_PUFFLES) return null;
        const id = randomBytes(16).toString('hex');
        db.addPlayerCoins(username, -price);
        db.addPuffle(username, id, puffleId, name);
        return id;
    });
    if (bought) console.log(`[PUFFLE] ${username} bought ${puffleId} for ${price} coins`);
    else console.log(`[PUFFLE] ${username} can't buy ${puffleId} (${price} coins, or at the ${MAX_OWNED_PUFFLES} puffle limit)`);

    res.json({
        inventory: db.getPuffleInventory(username),
        purchasedId: bought,
        newCoinTotal: db.getPlayerCoins(username)
    });
});

/**
 * POST /puffle/v1/rename
 * Request: PuffleRenameRequest { id, name }
 * Response: PuffleInventory
 */
router.post('/puffle/v1/rename', (req, res) => {
    const { username } = req.player;
    const id = req.body?.id;
    const name = cleanPuffleName(req.body?.name);
    if (!isOwnedPuffleId(id) || name === null) {
        console.log(`[PUFFLE] ${username} rename refused`);
        return res.status(400).json({ code: 'BAD_NAME' });
    }
    if (!db.renamePuffle(username, id, name)) {
        return res.status(400).json({ code: 'UNKNOWN_PUFFLE' });
    }
    res.json(db.getPuffleInventory(username));
});

/**
 * POST /puffle/v1/free
 * Request: PuffleFreeRequest { id }. Removes the puffle from the account;
 * if it was out it is put away.
 * Response: PuffleInventory
 */
router.post('/puffle/v1/free', (req, res) => {
    const { username } = req.player;
    const id = req.body?.id;
    if (!isOwnedPuffleId(id) || !db.freePuffle(username, id)) {
        console.log(`[PUFFLE] ${username} free refused`);
        return res.status(400).json({ code: 'UNKNOWN_PUFFLE' });
    }
    console.log(`[PUFFLE] ${username} freed a puffle`);
    res.json(db.getPuffleInventory(username));
});

/**
 * POST /puffle/v1/equip
 * Request: PuffleEquipRequest { id }. An id the player doesn't own (or
 * null) puts the puffle away, as the client's offline equip does.
 * Response: PuffleInventory
 */
router.post('/puffle/v1/equip', (req, res) => {
    const { username } = req.player;
    const id = req.body?.id;
    db.setEquippedPuffle(username, isOwnedPuffleId(id) ? id : null);
    res.json(db.getPuffleInventory(username));
});

/**
 * POST /puffle/v1/outfit
 * Request: PuffleOutfitEquipRequest { outfit }. The head item goes on the
 * puffle that is out (each puffle keeps its own); with none out nothing
 * changes. Head items are free and all unlocked; an id that isn't one (or
 * null) takes the head item off.
 * Response: PuffleInventory
 */
router.post('/puffle/v1/outfit', (req, res) => {
    const { username } = req.player;
    const outfit = req.body?.outfit;
    db.setEquippedPuffleOutfit(username, isPuffleOutfit(outfit) ? outfit : null);
    res.json(db.getPuffleInventory(username));
});

/**
 * GET /puffle/v1/roaming
 * Response: PuffleRoaming { enabled }
 */
router.get('/puffle/v1/roaming', (req, res) => {
    const { username } = req.player;
    res.json({ enabled: db.getPuffleRoaming(username) });
});

/**
 * POST /puffle/v1/roaming
 * Request: PuffleRoamingRequest { enabled }
 * Response: PuffleRoaming { enabled }
 */
router.post('/puffle/v1/roaming', (req, res) => {
    const { username } = req.player;
    db.setPuffleRoaming(username, req.body?.enabled === true);
    res.json({ enabled: db.getPuffleRoaming(username) });
});

/**
 * GET /puffle/v1/roaming/:owner
 * owner is the igloo owner's display name. Response: PuffleRoaming
 * { enabled, puffles: [{ id, puffleId, name, outfit }] } - every puffle the
 * owner has, including the one out with them, or none when roaming is off.
 */
router.get('/puffle/v1/roaming/:owner', (req, res) => {
    const owner = db.getPlayerByDisplayName(String(req.params.owner));
    if (!owner || !db.getPuffleRoaming(owner.username)) {
        return res.json({ enabled: false, puffles: [] });
    }
    res.json({ enabled: true, puffles: db.getPuffleInventory(owner.username).puffles });
});

export default router;
