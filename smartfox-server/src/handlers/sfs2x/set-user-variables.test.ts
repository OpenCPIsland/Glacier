import { describe, expect, test } from "bun:test";
import { variableEntry } from "../../appearance.ts";
import { SFSDataType, type OutgoingPacket, type SFSObjectData } from "../../sfs-wire.ts";
import { Session } from "../../session.ts";
import { buildUserVariablesArray } from "../../user-variables.ts";
import { handleSetUserVariables } from "./set-user-variables.ts";

function sendPuffle(session: Session, value: string | null, variable = "puffle"): OutgoingPacket[] {
  const packets: OutgoingPacket[] = [];
  const puffleValue = value === null
    ? { type: SFSDataType.NULL, value: null } as const
    : { type: SFSDataType.UTF_STRING, value } as const;
  const kind = value === null ? "null" : "string";
  const params: SFSObjectData = {
    vl: {
      type: SFSDataType.SFS_ARRAY,
      value: [variableEntry(variable, kind, puffleValue)],
    },
  };
  handleSetUserVariables(params, {
    session,
    peer: "test",
    send: (packet) => packets.push(packet),
  });
  return packets;
}

describe("puffle user variable", () => {
  test("stores CatPuffle and includes it in join snapshots", () => {
    const session = new Session();
    expect(sendPuffle(session, "cat")).toHaveLength(1);
    expect(session.puffleId).toBe("cat");

    const snapshot = buildUserVariablesArray(session, true).encodeBody("sfs2x");
    expect(snapshot.includes(Buffer.from("puffle"))).toBe(true);
    expect(snapshot.includes(Buffer.from("cat"))).toBe(true);
  });

  test("rejects unsupported puffle ids without changing state", () => {
    const session = new Session();
    session.puffleId = "cat";

    expect(sendPuffle(session, "not-a-puffle")).toHaveLength(0);
    expect(session.puffleId).toBe("cat");
  });

  test("clears the puffle from session state", () => {
    const session = new Session();
    session.puffleId = "cat";

    expect(sendPuffle(session, null)).toHaveLength(1);
    expect(session.puffleId).toBeUndefined();
  });

  test("accepts every catalog puffle", () => {
    const session = new Session();
    for (const id of ["blue", "purple_ghost", "yellow_unicorn", "blue_crystal"]) {
      expect(sendPuffle(session, id)).toHaveLength(1);
      expect(session.puffleId).toBe(id);
    }
  });

  test("stores the puffle's name and includes it in join snapshots", () => {
    const session = new Session();
    expect(sendPuffle(session, "Fluffy", "pufflename")).toHaveLength(1);
    expect(session.puffleName).toBe("Fluffy");

    const snapshot = buildUserVariablesArray(session, false).encodeBody("sfs2x");
    expect(snapshot.includes(Buffer.from("pufflename"))).toBe(true);
    expect(snapshot.includes(Buffer.from("Fluffy"))).toBe(true);

    expect(sendPuffle(session, null, "pufflename")).toHaveLength(1);
    expect(session.puffleName).toBeUndefined();
  });

  test("rejects names that aren't puffle names", () => {
    const session = new Session();
    session.puffleName = "Fluffy";
    for (const bad of ["", "x".repeat(21), "<b>Big</b>", "line\nbreak"]) {
      expect(sendPuffle(session, bad, "pufflename")).toHaveLength(0);
    }
    expect(session.puffleName).toBe("Fluffy");
  });

  test("a signed player's puffle variables are not relayed as sent", () => {
    const session = new Session();
    session.signedLogin = true;
    expect(sendPuffle(session, "blue")).toHaveLength(0);
    expect(sendPuffle(session, "Fluffy", "pufflename")).toHaveLength(0);
    expect(sendPuffle(session, null)).toHaveLength(0);
    expect(session.puffleId).toBeUndefined();
    expect(session.puffleName).toBeUndefined();
  });
});
