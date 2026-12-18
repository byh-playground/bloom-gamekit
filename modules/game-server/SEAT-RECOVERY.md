# RAM channel seat recovery after an owner crash

Capture a live channel seat pool with `captureRecovery({ roomId, epoch })`. The capture samples its own clock once and contains its exact unexpired active, held and reserved seats, including original tickets/deadlines. These are **bearer credentials**: retain this capture only in narrowly authorized live memory. Do not log it, persist it, send it to peer browsers, or expose it in diagnostics.

`restoreChannelSeats(raw, { roomId, epoch, nextEpoch, cutoffAt, sha256, options })` requires an independently authenticated exact cutoff and digest, same room, matching source epoch, and a strictly newer fenced epoch. Runtime must enforce ownership and reject all old-epoch messages at the router; this method does not transfer or fence a room by itself. Generate a capture-time receipt in the same authority transition as the world/input/journal checkpoint. A matching digest for stale bytes is not proof that these are the latest seats.

- Since physical sockets cannot survive a crash, formerly active tickets are held until cutoff plus normal reconnect grace. Capturing them does not alter the live owner. A resuming ticket receives a fresh connection identity; the failed owner's active connection identity cannot be reused.
- Already held and reserved tickets retain original expiration; time spent recovering is not credited back, and an expired reservation cannot be reissued. Restore itself calls no ticket issuer. Clocks use the same absolute time basis, never process-local elapsed time.
- No file, DO storage, or database work is performed. A same-room authority switch still requires verified canonical final-tail/closure proof, stable membership/ticket mapping, old-epoch fencing, and transport/game integration. Losing all last-boundary evidence remains unrecoverable.

Run `node --test modules/game-server/tests/channel-seat-recovery.mjs`.
