import { config } from "./config.js";
import { loadChannels } from "./channels.js";
import { Health } from "./health.js";
import { createApp } from "./app.js";
import { stopAll } from "./noads/session.js";

const health = new Health();
await health.load();
const state = { channels: await loadChannels({ upstream: false }), health, updated: null };

async function refresh() {
  if (config.upstream) {
    try {
      state.channels = await loadChannels({ upstream: true });
      state.updated = new Date().toISOString();
    } catch (error) {
      console.warn(`channel update skipped, keeping the last list: ${error.message}`);
    }
  }
}

async function loop() {
  const started = Date.now();
  const done = await health.sweep(state.channels);
  if (done) console.log(`tested ${done} channels in ${Math.round((Date.now() - started) / 1000)}s`);
}

const server = createApp(state).listen(config.port, () => console.log(`listening on ${config.port}, ${state.channels.size} channels`));
await refresh();
const timers = [setInterval(refresh, Math.max(1, config.upstreamHours) * 3_600_000), setInterval(() => loop().catch(console.error), 60_000)];
loop().catch(console.error);

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    timers.forEach(clearInterval);
    stopAll();
    server.close();
    await health.save().catch(() => {});
    process.exit(0);
  });
}
