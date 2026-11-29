// Sitting and Zipline as other players see them. The client never sends
// either as "loc": players already in the room see them from the l.a
// Interact, but someone who joins later only has the "loc" variable, which
// its AvatarLocomotionStateSetter (Sitting) and ZiplineConnector (Zipline)
// read when the avatar appears.
//
// Kept apart from session.inferredLocomotionState, which decides daily
// challenges: this one is stricter about what is a seat and quicker to end,
// because a wrong value here is a penguin shown sitting on nothing.

import { SFSArrayWriter, SFSObjectWriter, encodePacket } from "./sfs-wire.ts";
import { getByRoomExcluding } from "./session-registry.ts";
import type { Session } from "./session.ts";

const ACTION_MOVE = 0;
const ACTION_JUMP = 1;
const ACTION_TORPEDO = 5;
const STATE_SITTING = 5;
const STATE_ZIPLINE = 6;

// The trigger's own name, by capitalised word: "Position" isn't a "Sit", and
// a food stand under PicnicArea isn't a seat.
const SEAT_NAME = /Sit(?![a-z])|Chair|Seat|Stool|Bench|Throne|Couch|HotTub|Towel|Blanket|PicnicTable|Log(?![a-z])/;

// Moves this soon after the Interact are the penguin walking to the seat or
// the zipline, not leaving it.
const SETTLE_MS = 1500;
const STEER_MIN = 0.01;
const STEP_MIN = 0.1;
const SEAT_LEAVE_DISTANCE = 2;
// Controls are locked for the whole ride, so no l.a arrives from far away
// until it's over. Nobody rides longer than the maximum.
const ZIPLINE_LEAVE_DISTANCE = 4;
const ZIPLINE_MAX_MS = 30000;

const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

function stateOf(path: string, inferred: number | undefined): number | undefined {
  if (inferred === STATE_ZIPLINE) return STATE_ZIPLINE;
  if (inferred === STATE_SITTING && SEAT_NAME.test(path.slice(path.lastIndexOf("/") + 1))) return STATE_SITTING;
  return undefined;
}

// The "loc" to put in a player's variables for someone who joins now.
export function visibleLocomotionState(session: Session, now = Date.now()): number {
  const s = session.shown;
  if (!s || (s.state === STATE_ZIPLINE && now - s.since > ZIPLINE_MAX_MS)) return session.locomotionState;
  s.sent = true;
  return s.state;
}

// Ends the shown state. If a late joiner was given it, the room gets the real
// "loc" (players who never had it already hold that value and ignore it). Not
// the owner: their client compares against its own copy before sending.
export function endShownState(session: Session, broadcast = true): void {
  const s = session.shown;
  if (!s) return;
  session.shown = undefined;
  if (!broadcast || !s.sent) return;
  const v = new SFSArrayWriter().putUtfString("loc").putVariableType("int").putInt(session.locomotionState).putBool(false);
  const packet = encodePacket(0, 12, new SFSObjectWriter().putInt("u", session.userId).putSFSArray("vl", new SFSArrayWriter().putSFSArray(v)));
  for (const entry of getByRoomExcluding(session.roomName, session.userId)) entry.send(packet);
}

// One l.a. `interacted` is the LOCAL object's path for an Interact, and
// `inferred` the state daily-tasks.ts read from it.
export function trackShownState(
  session: Session,
  previous: number[] | undefined,
  position: number[],
  direction: number[] | undefined,
  action: number,
  interacted: string | undefined,
  inferred: number | undefined,
  now = Date.now(),
): void {
  if (interacted !== undefined) {
    endShownState(session);
    const state = stateOf(interacted, inferred);
    if (state !== undefined) session.shown = { state, at: position, since: now, sent: false };
    return;
  }
  const s = session.shown;
  if (!s) return;
  const moved = dist(position, s.at);
  if (action === ACTION_JUMP || action === ACTION_TORPEDO) return endShownState(session);
  if (moved > (s.state === STATE_ZIPLINE ? ZIPLINE_LEAVE_DISTANCE : SEAT_LEAVE_DISTANCE)) return endShownState(session);
  const steering = direction !== undefined && Math.hypot(...direction) > STEER_MIN;
  if (action === ACTION_MOVE && steering && previous !== undefined && dist(previous, position) > STEP_MIN && now - s.since >= SETTLE_MS) endShownState(session);
}
