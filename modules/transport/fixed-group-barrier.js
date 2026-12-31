/** Initial, single-host barrier for fixed membership. All later epoch decisions belong to RoomSession. */
export class FixedGroupBarrier {
    constructor({ count, self, host = null, resumed = null, send, connect, commit, start, fail }) {
        this.count = count;
        this.self = self;
        this.host = resumed?.fixedHostId ?? host;
        this.players = resumed?.players ?? null;
        this.phase = resumed ? 'recovering' : 'forming';
        this.ready = new Set();
        this.committed = new Set();
        this.armed = new Set();
        this.released = new Set();
        this.send = send;
        this.connect = connect;
        this.commit = commit;
        this.start = start;
        this.fail = fail;
    }
    setHost(host) {
        if (this.host && this.host !== host) {
            throw new Error('fixed group initial host changed');
        }
        this.host = host;
    }
    get committedRoster() {
        return this.phase === 'forming' || this.phase === 'preparing' ? null : this.players;
    }
    connected(links) {
        return this.players && this.players.every((id) => id === this.self || links.has(id));
    }
    matches(players) {
        return !!this.players && this.players.join('\n') === players?.join('\n');
    }
    pulse(links) {
        if (this.phase === 'forming' && this.host === this.self && links.size === this.count - 1) {
            this.players = Object.freeze([this.self, ...links.keys()].sort());
            this.phase = 'preparing';
            this.connect(this.players);
        }
        if (this.phase === 'preparing') {
            if (this.host === this.self) {
                this.send('*', 'fixed-prepare', this.players);
            }
            if (this.connected(links)) {
                if (this.host === this.self) {
                    this.ready.add(this.self);
                } else {
                    this.send(this.host, 'fixed-ready', this.players);
                }
            }
            if (this.host === this.self && this.ready.size === this.count && this.connected(links)) {
                this.install();
            }
        } else if (this.phase === 'committing' && this.host === this.self) {
            this.send('*', 'fixed-commit', this.players);
        } else if (this.phase === 'committed') {
            if (this.host === this.self) {
                this.send('*', 'fixed-commit', this.players);
                if (this.committed.size === this.count && this.connected(links)) {
                    this.arm();
                }
            } else {
                this.send(this.host, 'fixed-committed', this.players);
            }
        } else if (this.phase === 'arming' && this.host === this.self) {
            this.send('*', 'fixed-arm', this.players);
        } else if (this.phase === 'armed') {
            if (this.host === this.self) {
                this.send('*', 'fixed-arm', this.players);
                if (this.armed.size === this.count && this.connected(links)) {
                    this.phase = 'releasing';
                    this.released.add(this.self);
                }
            } else {
                this.send(this.host, 'fixed-armed', this.players);
            }
        } else if (this.phase === 'releasing' && this.host === this.self) {
            this.send('*', 'fixed-release', this.players);
            if (this.released.size === this.count) {
                this.phase = 'started';
                this.start();
            }
        }
    }
    receive(from, op, players, links) {
        if (op === 'fixed-prepare' && from === this.host && this.host !== this.self && this.phase === 'forming') {
            this.players = Object.freeze([...players]);
            this.phase = 'preparing';
            this.connect(players);
        }
        if (!this.matches(players) || !players.includes(from)) {
            return;
        }
        if (op === 'fixed-ready' && this.host === this.self && this.phase === 'preparing' && links.has(from)) {
            this.ready.add(from);
        } else if (op === 'fixed-commit' && from === this.host && this.phase === 'preparing' && this.connected(links)) {
            this.install();
        } else if (
            op === 'fixed-committed' &&
            this.host === this.self &&
            ['committing', 'committed'].includes(this.phase)
        ) {
            this.committed.add(from);
        } else if (op === 'fixed-arm' && from === this.host && this.phase === 'committed' && this.connected(links)) {
            this.arm();
        } else if (op === 'fixed-arm' && from === this.host && this.phase === 'armed') {
            this.send(this.host, 'fixed-armed', this.players);
        } else if (op === 'fixed-armed' && this.host === this.self && ['arming', 'armed'].includes(this.phase)) {
            this.armed.add(from);
        } else if (op === 'fixed-release' && from === this.host && this.phase === 'armed') {
            // The host has already received every peer's durable armed acknowledgement.
            // No new storage write here: another peer failing to write before release cannot
            // cause one participant to start early.
            this.phase = 'started';
            this.send(this.host, 'fixed-released', this.players);
            this.start();
        } else if (op === 'fixed-release' && from === this.host && this.phase === 'started') {
            this.send(this.host, 'fixed-released', this.players);
        } else if (op === 'fixed-released' && this.host === this.self && this.phase === 'releasing') {
            this.released.add(from);
        }
    }
    install() {
        this.phase = 'committing';
        this.commit(this.players, this.host, false)
            .then((saved) => {
                if (!saved) {
                    this.fail('fixed group roster persistence failed');
                    return;
                }
                this.phase = 'committed';
                this.committed.add(this.self);
            })
            .catch((error) => this.fail(error.message));
    }
    arm() {
        this.phase = 'arming';
        this.commit(this.players, this.host, true)
            .then((saved) => {
                if (!saved) {
                    this.fail('fixed group arm persistence failed');
                    return;
                }
                this.phase = 'armed';
                this.armed.add(this.self);
            })
            .catch((error) => this.fail(error.message));
    }
    authorizeRecovery() {
        if (this.phase === 'recovering') {
            this.phase = 'started';
        }
    }
}
