# Region input host recovery contract (source candidate)

`RegionInputHost.captureRecovery()` captures a canonical same-epoch RAM checkpoint at the host's exclusive `nextTick` boundary. It carries the roster, ordered admissions and activation ticks, limits, stop boundary, per-sender sequence and reservation high-water marks, and accepted pending commands exactly in host order. Payload bytes are encoded losslessly. The host's normal submit, reserve, and seal paths never call it or await it.

`RegionInputHost.restoreRecovery(raw, { group, nextTick, sha256, options })` requires caller-verified expected identity, boundary, options, and SHA-256 of the canonical UTF-8 capture. The digest must come from independent trusted evidence. Hashing an untrusted incoming capture and passing its own hash does not authenticate it. Rejected restore never leaks a partial host to the caller. Import is bounded to 16 MiB of JSON text (plus a tighter limit based on configured player/command capacities).

This is only the input-host part of exact continuation, not a failover protocol. Do not enable a restored host without fencing the old owner. Same epoch here preserves replay parity; handing the room to a new epoch needs a separate explicit rebinding protocol. Room lease and seed, authoritative world checkpoint and sealed journal, and channel seats/tickets are separate from this snapshot. A latest boundary that no surviving authenticated copy can prove is not recoverable, and no path should wait for per-seal acknowledgements to create one.

Run: `node --test modules/region-sync/tests/host-recovery.mjs`.
