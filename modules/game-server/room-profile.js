class RoomProfile {
    /** Resolve an unambiguous provider-owned ROOM. Gaps explicitly deny entry. */
    static selectRoomProfile(rooms, count) {
        if (!Array.isArray(rooms) || !Number.isSafeInteger(count) || count < 1) {
            return null;
        }
        let match = null;
        const RANGES = [];
        for (const ROOM of rooms) {
            if (!ROOM || typeof ROOM !== 'object') {
                return null;
            }
            const { minPlayers: MIN, maxPlayers: MAX, actions: ACTIONS, startAction: START_ACTION } = ROOM;
            if (
                !Number.isSafeInteger(MIN) ||
                !Number.isSafeInteger(MAX) ||
                MIN < 1 ||
                MAX < MIN ||
                RANGES.some(([lo, hi]) => MIN <= hi && MAX >= lo) ||
                !Array.isArray(ACTIONS) ||
                !ACTIONS.length ||
                new Set(ACTIONS).size !== ACTIONS.length ||
                ACTIONS.some((id) => typeof id !== 'string' || id === 'exit' || !IDENTIFIER.test(id))
            ) {
                return null;
            }
            if (ACTIONS.includes('ready')) {
                if (
                    MIN < 2 ||
                    typeof START_ACTION !== 'string' ||
                    !IDENTIFIER.test(START_ACTION) ||
                    START_ACTION === 'exit' ||
                    ACTIONS.includes(START_ACTION)
                ) {
                    return null;
                }
            } else if (START_ACTION !== undefined) {
                return null;
            }
            RANGES.push([MIN, MAX]);
            if (count >= MIN && count <= MAX) {
                match = ROOM;
            }
        }
        return match;
    }
}
const SELECT_ROOM_PROFILE = RoomProfile.selectRoomProfile;
export { SELECT_ROOM_PROFILE as selectRoomProfile };
const IDENTIFIER = /^[a-z][a-z0-9-]{0,47}$/u;
