# USA TV Next, Best Stream fork

A fork of [yowmamasita/usa-tv-next](https://github.com/yowmamasita/usa-tv-next). The original is a static list of
links refreshed about once a day. This fork adds a small server that tests the links itself.

## What is different

- **⭐ Best Stream** is always the first choice, followed by up to four backups.
- **Dead links are hidden.** Each link must deliver a live playlist, picture and sound. It is checked again when you open a channel.
- **Channels with nothing to play are hidden** until a link works again.
- **English only.** Links labelled as another language are left out, and so is the Latino category (you can turn it back on).
- **The real channel first.** Free spin-offs that share a name, such as "CNN Originals", become backups.
- **More channels.** Gaps are filled from the public [iptv-org](https://github.com/iptv-org/iptv) list.
- **Stuck pictures are hidden,** such as "please wait" cards and frozen frames. They are tested again every 30 minutes.
- **Local news is labelled.** ABC, CBS, NBC and Fox say "(Local News)" when only a local station's news stream works.
- **Goodbye screens are skipped.** Retired Pluto TV links play an endless "it's over" clip that looks like a healthy stream.
- **Links can be copied.** They point straight at the source and need no special headers, so they can be pasted into apps such as Web Video Caster.

## Run it

Needs Docker.

```sh
cp docker-compose.example.yml docker-compose.yml
docker compose up -d --build
```

Open `http://<your-server>:7010/` for the channel list and add `http://<your-server>:7010/manifest.json` to Stremio or
Nuvio. Some apps only accept HTTPS; put it behind a reverse proxy or Tailscale Serve. There is no login, so keep it on a
private network. The first test of every channel takes a few minutes.

| Setting | Default | Meaning |
|---|---|---|
| `HIDDEN_GENRES` | `Latino` | Categories to hide, separated by commas |
| `HIDDEN_CHANNELS` | | Channel names to hide |
| `EXTRA_PLAYLISTS` | iptv-org US list | Extra M3U lists, matched by channel name |
| `UPSTREAM_BASE` | the original repository | Where updated links come from; empty uses only the files here |
| `KEEP_STREAMS` | `5` | Working links kept per channel |
| `SWEEP_HOURS` | `3` | How often every channel is tested |
| `PROBE_CONCURRENCY` | `3` | Channels tested at the same time |

`server/fixes.json` lists feeds that were wrong when checked on screen, and channels added to the original list.

Tests: `cd server && npm test` (Node 22 or newer).

## Good to know

- Video goes from the source straight to your player, not through the server.
- The links belong to third parties and can stop at any time. This project hosts no video. Check what you may watch where you live.
- ABC, CBS and NBC often only have local news feeds.
- The server refuses links that point to private network addresses.

---

# Original README

## USA TV Next

169 TV channels across 10 genres: Sports, Entertainment, News, Premium, Kids, Lifestyle, Documentaries, Local, Music, Latino.

Static Stremio addon hosted entirely on GitHub using raw URLs — no server required.

## Install

```
stremio://raw.githubusercontent.com/yowmamasita/usa-tv-next/main/manifest.json
```

[Install via Stremio Web](https://web.stremio.com/#/addons?addon=https%3A%2F%2Fraw.githubusercontent.com%2Fyowmamasita%2Fusa-tv-next%2Fmain%2Fmanifest.json)

## Choosing a stream

Feeds identified as US sources appear first. **Unverified** means the available
information could not confirm the region. Programs or ads can be in another
language, and local affiliates can run different schedules. The Latino category
includes Spanish-language channels.

Use a Stremio app with a native player for **MeTV**, **TBS** and **TNT**.
The MeTV feed carries the Sioux Falls affiliate. If TNT pauses or repeats
a scene, try another feed. Its US stream showed occasional timestamp jumps
in our December 2026 playback checks.

A channel can have no streams when no suitable source is available.

### Watching in Stremio Web

Open **ABC**, **CBS** or **NBC** and select the first stream marked **Web**.
Those three choices played in both Chrome on Windows and Firefox on Linux
in our December 2026 tests.

The **Web** label means the feed played directly in Stremio Web on Chrome.
Browser support varies. For example, **MeTV Toons** played in Chrome but
showed “Video is not supported” in Firefox. Availability also depends on
your network and the broadcaster. Some feeds carry local news or a network’s
alternate programming.

If you see “Video is not supported”, try Stremio Web with the local Stremio
streaming service disconnected. Quit the service or desktop app on your
computer, reload the browser tab and pick a **Web** stream again. The service
can try to convert live video and fail even when the browser can play it
directly. Restart the service when you need it for other streams.

For other feeds, try a Stremio app with a native player.

## Routes

| Stremio Resource | URL Path |
|---|---|
| Manifest | `/manifest.json` |
| Catalog | `/catalog/tv/all.json` |
| Catalog (genre) | `/catalog/tv/all/genre={Genre}.json` |
| Meta | `/meta/tv/{id}.json` |
| Stream | `/stream/tv/{id}.json` |

## Structure

```
manifest.json
catalog/tv/all.json
catalog/tv/all/genre={Genre}.json
meta/tv/ustv-{uuid}.json
stream/tv/ustv-{uuid}.json
public/logo.png
public/background.jpg
public/logos/usa/{channel}.png
public/posters/usa/{channel}.png
```

## Channel artwork

The [Comedy Central logo](https://github.com/tv-logo/tv-logos/blob/main/countries/united-states/comedy-central-us.png) comes from TV Logos.
