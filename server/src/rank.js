/** English only: a link whose audio is labelled, and none of it English, is out. Unlabelled stays, ranked lower. */
export function speaksEnglish(audio) {
  return !audio?.length || audio.includes("en");
}

const FREE_TV = /cloudfront|wurl|amagi|localnow|amdvids|pluto|jmp2\.uk|uplynk|roku|samsung|tubi|xumo|vizio|vidaa/i;

/** Higher is better. `candidate` is the listed link, `health` what our own test found. */
export function score(candidate, health) {
  let points = 0;
  // The right station matters more than a sharper picture.
  if (candidate.verified) points += 300;
  // Free TV services carry spin-offs under the same name ("Bravo Vault", "CNN Originals").
  if (isMain(candidate)) points += 400;
  // The first audio track is what most players start with.
  if (health.audio?.[0] === "en") points += 120;
  else if (health.audio?.length) points -= 100;
  else if (candidate.verified) points += 100; // US stations often leave the language unlabelled
  points += { 2160: 230, 1440: 225, 1080: 220, 720: 170, 576: 90, 540: 85, 480: 70 }[bucket(health.height)] ?? 0;
  if (candidate.url.startsWith("https:")) points += 25;
  if (health.cors) points += 25; // plays on a Chromecast without help
  if (health.type === "ts") points -= 40; // plays in apps, but not on a Chromecast
  if (health.codec !== "h264") points -= 60; // older Chromecasts only play H.264
  points -= Math.min(60, (health.ms ?? 0) / 100);
  points -= Math.min(150, (health.fails ?? 0) * 40);
  points -= candidate.order * 0.5;
  return points;
}

export function bucket(height) {
  return [2160, 1440, 1080, 720, 576, 540, 480].find((h) => (height ?? 0) >= h * 0.93) ?? 0;
}

export const isMain = (candidate) => Boolean(candidate.national) && !FREE_TV.test(candidate.url);

export function label(candidate, health, { localNews = false } = {}) {
  const parts = [`${bucket(health.height) || health.height}p`];
  if (health.audio?.[0] === "en") parts.push("English");
  else if (health.audio?.includes("en")) parts.push("Choose English audio");
  if (!health.audio?.length && !candidate.verified) parts.push("Language not confirmed");
  if (isMain(candidate)) parts.push("Main channel");
  else if (localNews) parts.push("Local news");
  else parts.push(candidate.verified ? "US station" : "Station not confirmed");
  return parts.join(" · ");
}
