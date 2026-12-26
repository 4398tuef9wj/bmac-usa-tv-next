import { H, W } from "./logo.js";

const BLACK = 14;             // average brightness of a black picture between two ads

const CLEAR = -3;              // the model is this certain that it is a programme

function dark(gray) {
  let sum = 0;
  for (let i = 0; i < gray.length; i += 7) sum += gray[i];
  return sum / Math.ceil((W * H) / 7) < BLACK;
}

/**
 * One picture's vote: above 0 commercial, below 0 programme, null no idea.
 *
 * mode "marked": the playlist marks every break itself, so pictures have no say.
 * mode "ticker": networks that keep a news ticker on during ads (ESPN, NFL Network).
 *   The picture model decides; a logo that has proven to leave during ads overrules it.
 * mode "sports": the logo decides, but pictures that clearly are the programme are never called an ad.
 * mode "logo": the logo decides; the model alone is used until a logo is known.
 *
 * @param logo result of LogoSpotter.push
 * @param picture { sport, general } the model's scores, or null
 */
export function vote(mode, logo, picture, gray) {
  const cut = dark(gray) || Boolean(picture && picture.general > 0);
  if (mode === "marked") return { vote: -5, cut };
  if (mode === "ticker") return { vote: logo.sure ? -5 : picture ? picture.sport : null, cut };
  if (logo.present) return { vote: -5, cut };
  if (mode === "sports" && picture && (picture.sport < -2 || picture.general < CLEAR)) return { vote: -5, cut };
  if (logo.present === false) return { vote: 5, cut };
  if (!picture) return { vote: null, cut };
  return { vote: mode === "sports" ? Math.min(picture.sport, picture.general + 1) : picture.general, cut };
}
