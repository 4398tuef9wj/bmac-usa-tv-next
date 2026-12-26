/** The small picture model in vision/, which tells commercials from the game. Optional: null when absent or slow. */
import { config } from "../config.js";

const SIDE = 224;
const PICTURE_BYTES = SIDE * SIDE * 3;
const TIMEOUT_MS = 4000;
const REST_MS = 30000;
let restUntil = 0;

const enabled = () => Boolean(config.noAds.vision) && Date.now() >= restUntil;

/** @returns {Promise<{sport:number,general:number}[]|null>} above 0 looks like a commercial, below 0 like the programme */
async function scores(pictures) {
  if (!pictures.length || !enabled()) return null;
  try {
    const response = await fetch(`${config.noAds.vision}/score`, { method: 'POST', body: Buffer.concat(pictures), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    return Array.isArray(body.scores) && body.scores.length === pictures.length ? body.scores : null;
  } catch (error) {
    restUntil = Date.now() + REST_MS;
    console.warn(`[noads] picture model unavailable, showing everything: ${error.message}`);
    return null;
  }
}

export { enabled, scores, SIDE, PICTURE_BYTES };
