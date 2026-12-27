import { READY } from '../rig.js';
import { createDojang } from './simulation.js';
let game;
self.onmessage = async ({ data }) => {
    try {
        await READY;
        if (!game || data.reset) {
            game?.free();
            game = createDojang();
        }
        self.postMessage(game.advance(data));
    } catch (error) {
        self.postMessage({ error: error.message });
    }
};
