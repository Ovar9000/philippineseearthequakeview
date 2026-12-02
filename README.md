# Philippine Earthquake Atlas

A map of Philippine earthquakes that also shows **how deep underground** each one started, from 1901 to a few minutes ago. Switch to **Depth 3D** and the camera tilts so you can see quakes hanging beneath the islands, down to more than 600 km under Mindanao. Open a **cross-section** to slice through a subduction zone and see the sinking plate side-on.

This is an educational project. The code is commented to explain _why_ each piece is there, not just what it does.

> Not an official warning service. For official earthquake information, see [PHIVOLCS](https://www.phivolcs.dost.gov.ph/).

## Run it

Requires [Bun](https://bun.sh).

```sh
bun install
bun run dev        # http://localhost:5173
bun run check      # type-check
bun run test       # unit tests (bun test)
bun run build      # production build for Cloudflare
```

Without a database, the site still works: recent quakes come live from EMSC, and the page says so. The **All** time window (full history) needs the database below.

### Database (local)

```sh
bun run db:migrate   # create the tables in a local D1 database (.wrangler/state)
bun run db:history   # download USGS + EMSC history and write data/import.sql (~2 min the first time)
bun run db:import    # load it into the local database
bun run ingest:dev   # optional: run the scheduled job locally, then open http://localhost:8788/__scheduled
```

`db:history` caches the downloads in `data/cache/`, so running it again is quick. Pass `--refresh` (`bun scripts/import-history.ts --refresh`) to download everything again.

## How it fits together

```
                 every 10 min
EMSC ──────────► ingest Worker ──┐
(PHIVOLCS etc.)  (merge + upsert) │
                                  ▼
USGS + EMSC ───► import script ─► D1 (SQLite) ──► SvelteKit API ──► browser
 (one-off, 1901 → now)                             /api/quakes        MapLibre basemap
                                                   /api/history/1990  + deck.gl layers
```

| Piece    | Tool                              | Why                                                                               |
| -------- | --------------------------------- | --------------------------------------------------------------------------------- |
| UI       | Svelte 5 + SvelteKit 3            | Small bundles and simple reactive state for the controls.                         |
| Basemap  | MapLibre GL, own style            | Seafloor and land relief from free elevation tiles, plus OpenFreeMap labels.      |
| Quakes   | deck.gl                           | Draws tens of thousands of points on the GPU, and can place them _below_ the map. |
| Database | Cloudflare D1 (SQLite)            | Earthquakes are uniform rows (time, place, depth, size), which suits SQL.         |
| Updates  | A second Worker with a cron       | SvelteKit's adapter only exports a web handler; scheduled work lives on its own.  |
| Hosting  | Cloudflare (`adapter-cloudflare`) | Static files on a CDN, API at the edge, history responses cached by the CDN.      |

### Where the data comes from

The Philippine agency **PHIVOLCS** records the most local earthquakes, but it has no public API. Its website also blocks automated requests. **EMSC** (European-Mediterranean Seismological Centre) re-publishes PHIVOLCS's readings through a standard API ([FDSN event service](https://www.seismicportal.eu/fdsn-wsevent.html)), along with USGS, Indonesia's BMKG and others.

|        | Years used | Records | Notes                                                                    |
| ------ | ---------- | ------- | ------------------------------------------------------------------------ |
| USGS   | 1901 → now | 27,039  | The only source for older quakes; mostly M4.5+ outside the US.           |
| EMSC   | 2019 → now | 24,092  | PHIVOLCS readings start in 2019; thousands of small local quakes a year. |
| Merged |            | 44,845  | 6,286 quakes were reported by both and stored once.                      |

### Merging duplicates

The same earthquake often appears in both sources with slightly different numbers. [`merge.ts`](src/lib/quakes/merge.ts) treats two records as one earthquake when they are within **30 seconds, 200 km and 1.5 magnitude** of each other. These thresholds come from measuring real data:

- June–November 2026: every one of 776 USGS quakes also appeared in EMSC. The worst gaps were 36 s, 192 km and 1.4 in magnitude (99% within 16 s and 152 km).
- First half of 2019: EMSC was **missing 182 of 403** USGS quakes, so a simple "USGS before 2019, EMSC after" cut-over would lose real events. Merging keeps them.
- In a full year of EMSC data, no two _different_ quakes were within 30 s and 200 km of each other, so the thresholds don't glue separate events together.
- One agency never reports the same quake twice, so a quake that already has an EMSC record never absorbs a second EMSC record (that is an aftershock, not a duplicate).

When both describe the same quake, the page shows **PHIVOLCS** first (the local agency), then **USGS**, then others. Every agency record is remembered in `quake_sources`, so re-running the import or the scheduled job never creates duplicates. [`merge.test.ts`](src/lib/quakes/merge.test.ts) covers these rules.

### Keeping it up to date

The ingest Worker ([`src/worker/ingest.ts`](src/worker/ingest.ts)) runs every 10 minutes. It asks EMSC for every Philippine record **created or revised** since its last run (the FDSN `updatedafter` parameter), so corrected depths and magnitudes flow in too. It merges them with the same code as the import, and saves its place in the `ingest_state` table.

### Data quality

Catalogues contain mistakes and placeholders, and this site shows them as published. For example, two Celebes Sea quakes from BMKG (2019 and 2020) are listed at exactly 750 km deep, deeper than any well-established earthquake (about 700 km), and no other agency reported them. Treat single unusual values with care.

### Key files

| File                                                                                       | What it does                                                                |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| [`migrations/0001_quakes.sql`](migrations/0001_quakes.sql)                                 | The database tables: `quakes`, `quake_sources`, `ingest_state`.             |
| [`src/lib/quakes/merge.ts`](src/lib/quakes/merge.ts)                                       | Duplicate detection and which agency's record to show.                      |
| [`src/lib/sources/emsc.ts`](src/lib/sources/emsc.ts), [`usgs.ts`](src/lib/sources/usgs.ts) | Fetch each agency's GeoJSON and turn it into plain records.                 |
| [`scripts/import-history.ts`](scripts/import-history.ts)                                   | One-off history import → `data/import.sql` (or day-sized parts).            |
| [`src/worker/ingest.ts`](src/worker/ingest.ts)                                             | The scheduled Worker.                                                       |
| [`src/lib/server/store.ts`](src/lib/server/store.ts)                                       | D1 queries for reading and saving.                                          |
| [`src/routes/api/quakes/+server.ts`](src/routes/api/quakes/+server.ts)                     | `GET /api/quakes?days=1\|7\|30\|365`. Database, or EMSC live as a fallback. |
| [`src/routes/api/history/[decade]/+server.ts`](src/routes/api/history/[decade]/+server.ts) | `GET /api/history/1990`: one decade, cached by the CDN.                     |
| [`src/lib/quakes/region.ts`](src/lib/quakes/region.ts)                                     | Map bounds, magnitude and depth classes and their colours, marker sizing.   |
| [`src/lib/map/style.ts`](src/lib/map/style.ts)                                             | The basemap: bathymetry and relief, labels, the dimmed frame.               |
| [`src/lib/map/QuakeMap.svelte`](src/lib/map/QuakeMap.svelte)                               | deck.gl layers: quakes, faults, depth planes; the underground camera.       |
| [`scripts/build-geology.ts`](scripts/build-geology.ts)                                     | Clips GEM's world fault database to `static/geology/faults.json`.           |
| [`src/lib/ui/Filters.svelte`](src/lib/ui/Filters.svelte)                                   | Magnitude and depth sliders, which double as the legend.                    |
| [`src/lib/ui/Timeline.svelte`](src/lib/ui/Timeline.svelte)                                 | Time histogram, range slider and playback.                                  |
| [`src/lib/quakes/section.ts`](src/lib/quakes/section.ts)                                   | Cross-section maths and the three preset profiles.                          |
| [`src/lib/ui/CrossSection.svelte`](src/lib/ui/CrossSection.svelte)                         | The side-view chart, with hover and a table view.                           |
| [`src/routes/+page.svelte`](src/routes/+page.svelte)                                       | Controls, stats, data loading and refresh.                                  |

## Concepts worth knowing

**Depth classes.** Seismologists group quakes as _shallow_ (0–70 km), _intermediate_ (70–300 km) and _deep_ (300+ km). Shallow quakes do most of the damage. Intermediate and deep quakes trace a tectonic plate sinking under another (subduction). The Philippines has two subduction zones facing opposite ways: the Manila Trench to the west and the Philippine Trench to the east.

**Showing depth.** deck.gl positions are `[longitude, latitude, z]` with `z` in metres. A quake 100 km deep gets `z = -100_000`. The underground view multiplies this by 2 so the slabs are easier to see; the page says so. deck.gl draws on its own canvas on top of the map (`interleaved: false`), which is why points below the surface stay visible. Reference planes at 70 and 300 km (the depth-class boundaries) and a floor at 650 km give the volume a scale. The camera looks north along the Philippine Trench, so the plate sinking westward under the islands is seen in profile; drag the depth slider past 70 km (or press **Intermediate**) to see it.

**Time slider and playback.** The timeline shows a histogram of quakes over the loaded window; drag its two handles to pick any range inside it. **Play** sweeps a playhead across that range in about 30 seconds (0.5×–4×; Space also toggles). The map then shows only the quakes of a short window behind the playhead, fading as they age, and rings each new arrival. Time filtering runs on the GPU with deck.gl's `DataFilterExtension`: every quake gets a filter value (minutes since the window start), and moving the slider or the playhead only changes two numbers, so 45,000 points are never re-sent. The arrival rings come from a binary search in a time-sorted list, so each frame handles a few dozen quakes, not all of them.

**Orbit and dive.** **Orbit** is a drone shot: the camera circles the islands, one turn every 80 seconds (a `requestAnimationFrame` loop nudging the bearing). Any drag, pinch, wheel or key on the map stops it, and it pauses while a planned camera move runs, so the two never fight. **Dive below the surface** takes the camera underground, about 350 km below Mindanao, looking north, so the plates sinking under the islands are seen side on from inside the earth. MapLibre keeps its own camera at or above sea level (ask for a centre deep underground and it lowers the pitch until the camera is back at the surface), so only deck.gl's camera goes down: [`QuakeMap.svelte`](src/lib/map/QuakeMap.svelte) copies MapLibre's camera to deck.gl on every frame, lowered by up to 700 km (deck.gl's `viewState.position`) and tilted a little further up. The basemap fades out, since it can't be drawn from below, and deck.gl draws the surface overhead itself: the coastline (Natural Earth, built into `faults.json` by `build-geology.ts`), faults, trenches and the outline of the quake box. MapLibre still takes the drags, pinches and the orbit, so you can look around and fly a drone shot underground.

**Gentler map controls.** Mouse-wheel and trackpad zoom run at half MapLibre's default rate, and right-drag rotation is `linear` (the bearing follows the pointer's sideways movement) instead of the default `circular`, which spins like a wheel around the centre and reverses above and below it.

**The basemap is a chart, not a road map.** [`style.ts`](src/lib/map/style.ts) builds the map from one elevation dataset that covers land _and_ seafloor ([Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) on AWS, free, no key). MapLibre's `color-relief` layer tints it in graphite greys by height and depth (the 10 km deep Philippine Trench is the darkest), and a `hillshade` layer adds relief. Vector tiles add only coastlines, borders, sea and island names and big cities. Everything outside the Philippines is dimmed in three steps, since a fill can't blur, behind a thin frame with degree ticks.

**Faults and trenches.** From the [GEM Global Active Faults Database](https://github.com/GEMScienceTools/gem-global-active-faults), which includes a Philippine fault catalogue. `bun scripts/build-geology.ts` downloads the 10 MB world file once and writes the ~80 KB Philippine part to `static/geology/faults.json`. Trench labels are snapped to the nearest real trench line and dropped if none is close. GEM has lines for the Manila and Philippine trenches, so only those two are labelled.

**Cross-sections.** Draw a line A→B on the map and keep every quake within a set distance of it (the _swath_). For each quake, the dot product with the line's direction gives how far along the line it is, and the cross product gives how far off the line it is. Plot _distance along_ against _depth_ and a subduction zone shows up as a slanted band of quakes: the sinking plate.

| Preset            | What to look for                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| Manila Trench     | Quakes deepen toward the **east**, to about 220 km: the South China Sea plate sinking under Luzon.             |
| Philippine Trench | Quakes deepen toward the **west**, to about 200 km: the Philippine Sea plate sinking under Mindanao and Leyte. |
| Moro Gulf         | A band slanting from about 100 km down to 600 km beneath the Moro Gulf: the deepest quakes in the Philippines. |

Use **1 year** or **All** for these; 30 days is too sparse to show the slab. The maths uses a flat-Earth approximation around the line's midpoint, accurate to well under 1% over a few hundred km. [`section.test.ts`](src/lib/quakes/section.test.ts) checks it.

**Columns, not objects.** API responses send one array per field (`{ time: [...], lat: [...] }`) instead of one object per quake, so field names aren't repeated 45,000 times. See [`columns.ts`](src/lib/quakes/columns.ts).

**History in decade "files".** `/api/history/1990` always returns the same quakes, so browsers and Cloudflare's CDN cache it for a day and most visits never touch the database. Only the current decade changes, so it's cached for 15 minutes.

**Drawing 45,000 points.** Three tricks keep it smooth:

- Markers are small (an M7 is about 2.4× the width of an M1), lose their outlines and turn translucent when hundreds are shown, so dense clusters read as glowing density instead of solid patches. The strongest quakes are drawn on top. Markers grow gently once you zoom in past the whole-country view.
- Hover highlights are a separate one-point deck.gl layer. Highlighting inside the main layer would recompute colours for every quake (about 200 ms per hover).
- The cross-section chart draws its dots on a `<canvas>` and keeps SVG only for axes and labels. With 7,000+ SVG circles, switching presets took 2.5–4 s; with canvas it takes about 80 ms.

**Colour.** Quakes are coloured by **magnitude** in five classes (under 3, 3–4, 4–5, 5–6, 6+), from pale yellow through salmon, pink and magenta to violet: the colour deepens as the quakes grow. The ramp was generated in OKLCH and checked for steady lightness steps and contrast against the sea, the coastal shelf and the highest land tint. Violet, the darkest step, has the least contrast with the land, so every M6+ also gets a thin light ring, on the map, in the cross-section and in the legend. The map and interface are near-neutral graphite, and the depth classes are plain greys (darker with depth), so magnitude is the only colour on screen. The magnitude slider's track is the colour key itself.

**Svelte 5 performance.** The quake list uses `$state.raw`. The array is replaced on each refresh rather than edited, so Svelte doesn't need to wrap every row in a reactive proxy. The map and deck.gl objects are kept outside reactive state entirely.

**SvelteKit 3 imports.** `#lib/...` is a [Node subpath import](https://nodejs.org/api/packages.html#subpath-imports) defined in `package.json`. Subpath imports don't guess file extensions, so TypeScript files are imported with `.js` (for example `#lib/quakes/region.js`). Files shared with the Worker and the import script use plain relative imports.

**Cloudflare bindings in SvelteKit 3.** The adapter no longer passes `platform` to routes. Bindings such as the database come from `import { env } from 'cloudflare:workers'`, which the adapter also emulates in `bun run dev` using `wrangler.jsonc` and a local database.

**Cloudflare types.** `wrangler types` generates `worker-configuration.d.ts`. By default, once a build exists it also references the built worker in `.svelte-kit/`. That makes the file differ before and after a build, so `wrangler types --check` fails on a second build. The scripts pass `--include-main-module=false` to keep it stable, and Prettier skips the file because the check compares exact content.

**MapLibre worker.** MapLibre parses map tiles in a Web Worker and finds the worker file relative to its own script. Vite's dependency bundling moves that script, so [`QuakeMap.svelte`](src/lib/map/QuakeMap.svelte) imports the worker with `?url` and passes it to `setWorkerUrl`.

## Deploying to Cloudflare

The site uses `@sveltejs/adapter-cloudflare`, set up for **Cloudflare Workers with static assets** (see `wrangler.jsonc`). Cloudflare now recommends this over Pages for new projects.

```sh
bunx wrangler login
bunx wrangler d1 create quake-atlas   # paste the printed database_id into wrangler.jsonc AND wrangler.ingest.jsonc
bun run db:migrate:remote
bun run db:history && bun run db:import:remote
bun run build && bunx wrangler deploy  # the site (or connect the GitHub repo to Workers Builds)
bun run ingest:deploy                  # the scheduled updater
```

**On the Workers Free plan, split the history import.** D1 counts every index entry as a row written, so each quake and each source link costs 3 writes, and the full catalogue costs about 290,000. The free plan allows 100,000 writes a day; going over makes D1 refuse queries until 00:00 UTC, which takes the site down. Instead of `db:history && db:import:remote`, run:

```sh
bun scripts/import-history.ts --max-writes 90000   # writes data/import-1.sql … import-4.sql, newest first
bunx wrangler d1 execute DB --remote --file data/import-1.sql   # day 1: the last ~3 years
bunx wrangler d1 execute DB --remote --file data/import-2.sql   # day 2, after 00:00 UTC (08:00 in Manila)
# …one part per day until the last
```

Part 1 clears the catalogue and sets the ingest cursor, so deploy the ingest Worker after it. Later parts only add older quakes (`INSERT OR IGNORE`, in case the ingest Worker already stored a revised old event). The 90,000 budget leaves room for the ingest Worker's own writes that day. On the paid plan, skip all this and import in one go.

**Git repository format.** Workers Builds could not clone this project while its GitHub repository used the SHA-256 object format ("error occurred while fetching repository"). Create the repository with the default (SHA-1) format.

To use **Cloudflare Pages** for the site instead, replace the `main` and `assets` entries in `wrangler.jsonc` with `"pages_build_output_dir": ".svelte-kit/cloudflare"`, keep the `d1_databases` entry, and connect the GitHub repo in the Pages dashboard with build command `bun run build`. The ingest Worker still deploys separately with `bun run ingest:deploy`.

## Roadmap

1. ~~Live map of the last 30 days, coloured by depth, sized by magnitude~~
2. ~~Tilted 3D depth view; cross-section tool with presets across the Manila Trench, Philippine Trench and Moro Gulf~~
3. ~~Scheduled job → Cloudflare D1 (SQLite) → decade history files; USGS history since 1901, merged with EMSC~~
4. Chart-style basemap with bathymetry and relief, magnitude colours, underground view with depth planes, GEM active faults and trenches (done); USGS Slab2 plate surfaces (to do)
5. ~~Time slider and playback~~ (done); next: replays of notable sequences with captions

## Credits

- Earthquake data: [PHIVOLCS](https://www.phivolcs.dost.gov.ph/) and other agencies via [EMSC](https://www.seismicportal.eu/), and the [USGS ComCat](https://earthquake.usgs.gov/) catalogue (including ISC-GEM historical events)
- Basemap labels: [OpenFreeMap](https://openfreemap.org/), © [OpenMapTiles](https://openmaptiles.org/) © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
- Elevation and bathymetry: [Terrain Tiles](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) by Mapzen on AWS Open Data (SRTM, GMTED2010, ETOPO1 and others)
- Faults and trenches: [GEM Global Active Faults Database](https://github.com/GEMScienceTools/gem-global-active-faults) (Styron & Pagani 2020), CC BY-SA 4.0. The derived `static/geology/faults.json` is shared under the same licence.
- Coastline: [Natural Earth](https://www.naturalearthdata.com/) 1:50m, public domain
- Typeface: [Archivo](https://github.com/Omnibus-Type/Archivo) by Omnibus-Type, SIL Open Font License
