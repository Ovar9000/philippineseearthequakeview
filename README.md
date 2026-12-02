# Philippine Earthquake Atlas

A map of recent earthquakes in the Philippines that also shows **how deep underground** each one started. Switch to **Depth 3D** and the camera tilts so you can see quakes hanging beneath the islands, down to more than 600 km under Mindanao.

This is an educational project. The code is commented to explain _why_ each piece is there, not just what it does.

> Not an official warning service. For official earthquake information, see [PHIVOLCS](https://www.phivolcs.dost.gov.ph/).

## Run it

Requires [Bun](https://bun.sh).

```sh
bun install
bun run dev        # http://localhost:5173
bun run check      # type-check
bun run build      # production build for Cloudflare
```

## How it fits together

```
EMSC earthquake API ──► /api/quakes (SvelteKit server route) ──► browser
  (PHIVOLCS readings)     trims fields, caches 60 s               MapLibre basemap
                                                                  + deck.gl quake layer
```

| Piece   | Tool                              | Why                                                                               |
| ------- | --------------------------------- | --------------------------------------------------------------------------------- |
| UI      | Svelte 5 + SvelteKit 3            | Small bundles and simple reactive state for the controls.                         |
| Basemap | MapLibre GL + OpenFreeMap tiles   | Free, open vector map with no API key.                                            |
| Quakes  | deck.gl                           | Draws thousands of points on the GPU, and can place them _below_ the map surface. |
| Hosting | Cloudflare (`adapter-cloudflare`) | Static files on a CDN, plus one small server route.                               |

### Where the data comes from

The Philippine agency **PHIVOLCS** records the most local earthquakes, but it has no public API. Its website also blocks automated requests. **EMSC** (European-Mediterranean Seismological Centre) re-publishes PHIVOLCS's readings through a standard API ([FDSN event service](https://www.seismicportal.eu/fdsn-wsevent.html)), so this app reads from EMSC.

For the same 30 days, EMSC returned **212** Philippine quakes (160 authored by PHIVOLCS, code `PIVS`). USGS returned **32**. EMSC only has PHIVOLCS readings from about 2019 onward.

### Key files

| File                                                                   | What it does                                                                            |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [`src/lib/server/emsc.ts`](src/lib/server/emsc.ts)                     | Queries EMSC for the Philippine area and converts its GeoJSON into a slim `Quake` list. |
| [`src/routes/api/quakes/+server.ts`](src/routes/api/quakes/+server.ts) | `GET /api/quakes?days=1\|7\|30`. Validates input, adds cache headers.                   |
| [`src/lib/quakes/region.ts`](src/lib/quakes/region.ts)                 | Map bounds, depth classes and colours, marker sizing.                                   |
| [`src/lib/map/QuakeMap.svelte`](src/lib/map/QuakeMap.svelte)           | Creates the map and the deck.gl layers; tilts the camera for the depth view.            |
| [`src/routes/+page.svelte`](src/routes/+page.svelte)                   | Controls, stats, data loading and the 60-second refresh.                                |

## Concepts worth knowing

**Depth classes.** Seismologists group quakes as _shallow_ (0–70 km), _intermediate_ (70–300 km) and _deep_ (300+ km). Shallow quakes do most of the damage. Intermediate and deep quakes trace a tectonic plate sinking under another (subduction). The Philippines has two subduction zones facing opposite ways: the Manila Trench to the west and the Philippine Trench to the east.

**Showing depth.** deck.gl positions are `[longitude, latitude, z]` with `z` in metres. A quake 100 km deep gets `z = -100_000`. The depth view multiplies this by 2 so the slabs are easier to see; the page says so. deck.gl draws on its own canvas on top of the map (`interleaved: false`), which is why points below the surface stay visible.

**Colour.** Depth classes are ordered, so they use one hue that gets darker with depth ("deeper = darker"). The colours were checked for contrast against the dark basemap.

**Svelte 5 performance.** The quake list uses `$state.raw`. The array is replaced on each refresh rather than edited, so Svelte doesn't need to wrap every row in a reactive proxy. The map and deck.gl objects are kept outside reactive state entirely.

**SvelteKit 3 imports.** `#lib/...` is a [Node subpath import](https://nodejs.org/api/packages.html#subpath-imports) defined in `package.json`. Subpath imports don't guess file extensions, so TypeScript files are imported with `.js` (for example `#lib/quakes/region.js`).

**MapLibre worker.** MapLibre parses map tiles in a Web Worker and finds the worker file relative to its own script. Vite's dependency bundling moves that script, so [`QuakeMap.svelte`](src/lib/map/QuakeMap.svelte) imports the worker with `?url` and passes it to `setWorkerUrl`.

## Deploying to Cloudflare

The project uses `@sveltejs/adapter-cloudflare`, set up for **Cloudflare Workers with static assets** (see `wrangler.jsonc`). Cloudflare now recommends this over Pages for new projects. Both serve the static files from the CDN and run `/api/quakes` at the edge.

```sh
bunx wrangler login
bun run build
bunx wrangler deploy
```

To use **Cloudflare Pages** instead, replace the `main` and `assets` entries in `wrangler.jsonc` with `"pages_build_output_dir": ".svelte-kit/cloudflare"`. Then connect the GitHub repo in the Pages dashboard with build command `bun run build`.

## Roadmap

1. ~~Live map of the last 30 days, coloured by depth, sized by magnitude~~
2. ~~Tilted 3D depth view~~ · cross-section tool with presets across the Manila Trench, Philippine Trench and Moro Gulf
3. Scheduled job → Cloudflare D1 (SQLite) → yearly history files; import older USGS records (pre-2019) and merge duplicates
4. USGS Slab2 subducting-plate surfaces and GEM active fault lines
5. Time slider and replays of past sequences

## Credits

- Earthquake data: [PHIVOLCS](https://www.phivolcs.dost.gov.ph/) and other agencies via [EMSC](https://www.seismicportal.eu/)
- Basemap: [OpenFreeMap](https://openfreemap.org/), © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
