# Exact room cutover adapter contract

This is a topology-neutral lifecycle; the transport is a capability, not a switch. A WSS relay, WebRTC star, or another topology can provide adapters without changing the cutover policy. Existing adapters are unchanged until wired to it.

1. `readOwner` gives the currently authorized room, epoch, and transport-authenticated identity; `sendChallenge` delivers a one-time nonce to that exact owner. After the owner stops sealing/admitting and flushes already committed bytes, it can send a terminal closure. Neither ordinary input forwarding nor any seal waits for acknowledgments.
2. `proveTerminal` authenticates the exact final boundary, world/seed/admission anchor, ordered input state, channel-seat evidence and canonical sealed prefix. It must reject ambiguity, not merely find an old valid prefix. The live owner is challenged only once; if the source is gone without independent terminal evidence, do not invent a closure or auto-start another room. This source contract implements the graceful live-owner mode only.
3. `fenceOwner` must revoke old-epoch ownership synchronously before returning true. The coordinator can acknowledge successful freeze once `accept` returns the boundary. Arrange a deadline wake calling `expire` (a late accept also expires it). Absence of proof does not start or unfence any authority.
4. `prepareSuccessor` binds the same room and safe seat/runtime state using the exact proof and a strictly newer epoch behind the fence; receive an abort signal. Its synchronous `publish()` commits the sole new authority atomically and returns true only once. Preparation must not start live I/O or sealing. Failed or late preparation is aborted and fails closed.

The room coordinator owns one cutover instance per requested retirement. Target-native networking, proof and storage lifetime are the adapter's responsibilities. Seat records containing credentials must remain private RAM. For Soulmori, keep canonical ordered ticks, channel and bearer tickets; no alternate stream, per-tick ACK, server combat, persistence, or automatic fresh room.

Acceptance: same coordinator contract over WSS-shaped JSON and RTC-shaped byte carriers; reject unauthenticated identity/nonce, stale epoch, missing tail and no evidence. Verify a new owner cannot publish early, twice, or after deadline. These are source-level contract fixtures, not native game recovery. A consumer still needs native RTC-to-same-room-WSS play, actual failover epochs and same public ticket, confirmed world hash, and reward exactly once before shipping.

Test: `node --test modules/game-server/tests/exact-room-cutover.mjs`.
