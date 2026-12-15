# run-planner

A single-page running route planner. Pick a start, a distance, the terrain and
the shape of the run; the page downloads the OpenStreetMap street network around
the start, routes dozens of candidate loops or out-and-backs in the browser,
scores them (distance error, retracing, hills, busy-road crossings) and keeps the
best three. Each result can be downloaded as GPX or opened in Google Maps.

The page is plain HTML, CSS and native ES modules with no build step. Leaflet is
loaded from the cdnjs CDN; the Plotter design-system assets and everything else
are served from this package. Fonts are vendored, so no Google Fonts request is
made.

## Layout

| Path                                | Contents                                                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `index.html`                        | Page shell, inline SVG trainer header, form, result panel, Leaflet CDN tags with SRI and fallback notice. |
| `style.css`                         | Instrument layout, system finish tokens for the inline trainer and narrow-screen styling.                 |
| `src/map.css`                       | Map surface and Leaflet overlay styling.                                                                  |
| `src/results.css`                   | Result cards, route metrics and elevation profile styling.                                                |
| `src/main.js`                       | Entry point: checks for Leaflet, applies the system finish, then initialises the app modules.             |
| `src/dom.js`                        | DOM helpers (`$`, `esc`, `status`).                                                                       |
| `src/config.js`                     | Remembered settings in `localStorage` and the segmented controls.                                         |
| `src/geo.js`                        | Spherical distance, destination, resampling and turn-point helpers.                                       |
| `src/net.js`                        | Fetch wrapper with a 429 retry and the small worker pool.                                                 |
| `src/api.js`                        | Photon/Nominatim geocoding, OSRM routing, Valhalla fallback, polyline6 decoding.                          |
| `src/elevation.js`                  | Open-Meteo elevation sampling and its cache.                                                              |
| `src/network.js`                    | Overpass download, graph build, Dijkstra, crossing count, local routing.                                  |
| `src/candidates.js`                 | Online-router candidates and the retrace/elevation-profile measures.                                      |
| `src/score.js`                      | Scoring and selection of the best three distinct routes.                                                  |
| `src/mapview.js`                    | The only module that touches Leaflet: map, basemap, start pin, route layers.                              |
| `src/start.js`                      | The start point and the typed/geolocation/map-tap ways to set it.                                         |
| `src/gpx.js`                        | GPX download and the Google Maps link.                                                                    |
| `src/ui.js`                         | Result cards, compass heading, elevation sparkline and the selection handler.                             |
| `src/plot.js`                       | The plot orchestration.                                                                                   |
| `test/`                             | `node:test` suites for the pure geometry and street-network logic.                                        |
| `vendor/design-system/foundations/` | Build-time runtime copy: base stylesheet graph, three fonts and licences, and the icon sprite.            |

## Checks and build

Run from the repository root. The tests are plain `node:test` files with no
dependencies, and the modules import cleanly outside a browser:

```sh
nix shell nixpkgs#nodejs_22 -c node --test 'packages/run-planner/test/*.test.js'
```

Lint and format the JavaScript (oxlint cannot lint HTML or CSS):

```sh
nix run nixpkgs#oxlint -- -c packages/run-planner/.oxlintrc.json packages/run-planner/src packages/run-planner/test
nix run nixpkgs#oxfmt -- -c packages/run-planner/.oxfmtrc.json --write packages/run-planner
nix run nixpkgs#oxfmt -- -c packages/run-planner/.oxfmtrc.json --check packages/run-planner
```

Build the site directory. The package injects `config.packages.design-system`,
copies the runtime assets to `vendor/design-system/foundations/` without any
JavaScript modules, and install-check verifies their paths. The result contains
`index.html`, `style.css`, `src/` and `vendor/design-system/foundations/` only:

```sh
nix build .#run-planner
```

Preview the built assets over HTTP (serve `result/`, not the source tree, so the
vendored design-system files are present):

```sh
nix run nixpkgs#python3 -- -m http.server --directory result 8080
```

Run the lint check through the flake:

```sh
nix build .#checks.x86_64-linux.run-planner-lint
```

The site is deployed as a Cloudflare Workers static-assets site. Preview the
OpenTofu/terranix plan with:

```sh
nix run .#cloudflare.plan
```

## Third-party services

The page talks directly to these origins from the visitor's browser. Requests
include the visitor's start point (coordinates or typed address), the route
geometry and, for the basemap, the visible map tiles, so **the visitor's
location is sent to each service it calls**:

- `https://overpass-api.de`, `https://maps.mail.ru/osm/tools/overpass/api/interpreter`, `https://overpass.private.coffee/api/interpreter` — street network (Overpass API).
- `https://routing.openstreetmap.de` — OSRM foot routing (online fallback).
- `https://valhalla1.openstreetmap.de` — Valhalla pedestrian routing (second fallback).
- `https://photon.komoot.io` — Photon geocoding, biased to the current map centre.
- `https://nominatim.openstreetmap.org` — Nominatim geocoding fallback.
- `https://api.open-meteo.com` — elevation samples for the hill profile.
- `https://server.arcgisonline.com` — Esri World Street Map basemap tiles.
- `https://cdnjs.cloudflare.com` — Leaflet 1.9.4 CSS and JS (pinned, with SRI).

The Plotter fonts are bundled from the design system package and served from
this site; no Google Fonts request is made.

## Known caveats

- `overpass-api.de` is listed first and is the busiest public instance; it
  returns 502 or times out at times. The page then falls back to the other two
  Overpass endpoints before giving up.
- Nominatim is a fallback and is used at most once per plot, but its
  [usage policy](https://operations.osmfoundation.org/policies/nominatim/)
  still applies: no bulk geocoding, and a valid identifying user agent or
  referer for high volume.
- Elevation comes from a ~90 m terrain model, so climb and gradient figures are
  approximate.
- The street graph is cached in `localStorage` for 30 days per start point
  (~1 km key); a first plot near a new start can take up to a minute.
- The page needs to be served over http(s). Opening `index.html` from `file://`
  blocks module scripts, and the page shows a notice instead of running.
