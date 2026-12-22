# How It Works: A Plain-English Walkthrough

Hi Salik! This guide walks through every part of [`SalikTheCreator/heatmap-demo`](https://github.com/SalikTheCreator/heatmap-demo) so you can explain any line of it in an interview. Read it with the code open next to it. The hosted demo is at [https://salikthecreator.github.io/heatmap-demo/](https://salikthecreator.github.io/heatmap-demo/).

---

## 0. The big picture

The app answers one question: **"Which punches happened inside the allowed area around a work site, and which didn't?"**

1. A Node script makes up fake punches around three fake sites and saves them to a JSON file.
2. The web page loads that JSON.
3. For each punch, the page measures how far the punch is from its site's center.
4. If the distance is **within the geofence radius**, the punch is *inside* (green). If not, it's *outside* (red).
5. The page draws the results on a map (heatmap + dots + circles) and fills in the summary numbers.
6. Any time you move a control, steps 3–5 run again.

There are only three code files to understand:

| File | Runs where | Job |
|---|---|---|
| `scripts/generate-punches.js` | Node.js (your terminal) | Creates the fake data |
| `index.html` + `styles.css` | Browser | The page structure and look |
| `app.js` | Browser | All the logic |

---

## 1. The synthetic data generator (`scripts/generate-punches.js`)

### 1.1 Why generate data at all?
The real tool you built at work used client data, which can't be shared. Generating fake data lets you show the same idea publicly with zero privacy risk. It also lets you *control* the data, so you can deliberately include tricky cases like punches right on the boundary.

### 1.2 `mulberry32(seed)`: repeatable "random" numbers
`Math.random()` gives different numbers every time. `mulberry32` is a tiny formula that produces a sequence of numbers that *look* random but is always the same if you start from the same **seed** (42 by default). It returns a function; each time you call that function you get the next number between 0 and 1.

Why it matters: the demo looks identical every time you regenerate it, which is handy for screenshots and for checking that a change didn't break anything. Run `node scripts/generate-punches.js --seed 7` to get a different-looking but still repeatable dataset.

### 1.3 `SITES`: the three fictional sites
```js
{ siteId: "SITE-A", name: "Northgate Demo Market", kind: "Fictional grocery store",
  lat: 39.8686, lng: -86.1441, defaultRadiusMeters: 150 }
```
Each site has a center point (`lat`, `lng`) and a starting geofence radius. The names say "Demo" on purpose, and the centers are generic spots in the Indianapolis area, not any real employer's address.

### 1.4 `pointAt(lat, lng, distMeters, angleRad)`: move away from a center
To place a punch "120 m north-east of the site", we need to turn meters into degrees of latitude/longitude:

- **Latitude** (north/south): 1 degree ≈ 111,320 m everywhere.
- **Longitude** (east/west): 1 degree gets shorter the farther you are from the equator, because the lines of longitude meet at the poles. We divide by `cos(latitude)`. In Indianapolis (~39.8° N) `cos(39.8°)` ≈ 0.77, so 1 degree of longitude ≈ 85,500 m.

`Math.cos(angle)` gives the north/south part of the direction and `Math.sin(angle)` gives the east/west part.

### 1.5 `clustered(rand)`: bunch punches toward the middle
Adding three random numbers and dividing by 3 gives values that are usually near 0.5 and rarely near 0 or 1. Multiplying a distance by that makes most punches land fairly close to the building, like real people clocking in near the entrance or on the floor.

### 1.6 `generatePunches(...)`: four kinds of punches
For each punch we roll one random number and pick a "behavior":

| Behavior | Chance | Where it lands | Real-world story it imitates |
|---|---|---|---|
| `normal` | ~78% | Within ~0.95× the radius, clustered toward the center | Normal on-site punches |
| `boundary` | ~10% | Between 0.85× and 1.15× the radius | GPS drift near the edge |
| `parking` | ~8% | A cluster about 1.35× the radius away, in one direction | People punching from the parking lot |
| `far` | ~4% | 2× to 5× the radius away | Punches far off-site |

Each punch also gets a fake ID (`P-0001`), a fake employee ID (`EMP-A-017`), a timestamp in March 2026, `IN` or `OUT`, coordinates rounded to 6 decimals (about 0.1 m precision), a made-up GPS accuracy, and the `simulatedBehavior` label.

### 1.7 `main()`: read options and write the file
It reads optional `--seed`, `--per-site` and `--out` flags, builds the dataset object (`meta`, `sites`, `punches`), and writes `data/sample-punches.json`. `JSON.stringify(dataset, null, 2)` makes the file nicely indented so humans can read it.

---

## 2. The page (`index.html`)

- The `<head>` loads Leaflet's CSS and our `styles.css`.
- The left `<aside>` holds the **Controls** card (site dropdown, radius slider, status radios, layer checkboxes, export button), the **Summary** card (KPI boxes), and the **Legend**.
- The right side is `<div id="map">`, which Leaflet turns into the interactive map.
- At the bottom, three `<script>` tags load Leaflet, Leaflet.heat, and then `app.js`. Order matters: `app.js` uses `L`, so Leaflet must load first.

Every control has an `id` (like `radiusSlider`) so JavaScript can find it with `document.getElementById(...)`.

---

## 3. The app logic (`app.js`)

The whole file is wrapped in `(function () { ... })();`. That's an **IIFE** (immediately invoked function expression). It keeps our variables private so they don't leak into the global page scope.

### 3.1 Settings and state
- Constants like `BOUNDARY_BAND_METERS = 25` and `EARTH_RADIUS_METERS = 6371000` live at the top so they're easy to find and change.
- `state` is one object holding everything the user has chosen: which site, which radius, which status filter, and which layers are on. Keeping it in one place means `render()` can always redraw from a single source of truth.

### 3.2 The Haversine distance formula: `haversineMeters(a, b)`

**The problem:** latitude and longitude are *angles on a ball*, not flat x/y coordinates. If you computed `sqrt((lat2-lat1)² + (lng2-lng1)²)`, you'd get a meaningless number in "degrees", and you'd ignore that a degree of longitude is shorter than a degree of latitude away from the equator.

**The idea:** the Haversine formula finds the shortest distance between two points *along the surface of a sphere* (the "great-circle" distance).

Step by step, as written in the code:

1. **Convert to radians.** Trig functions in JavaScript use radians, not degrees: `radians = degrees × π / 180`. `toRadians` does this.
2. **Find the differences**: `dLat = lat2 − lat1` and `dLng = lng2 − lng1`, in radians.
3. **Compute `h`**, the square of half the chord length between the points:
   `h = sin²(dLat / 2) + cos(lat1) × cos(lat2) × sin²(dLng / 2)`
   The `cos(lat1) × cos(lat2)` part is what shrinks the longitude difference as you move away from the equator.
4. **Turn `h` into an angle** `c` (the central angle between the points, in radians):
   `c = 2 × atan2(√h, √(1 − h))`
   (`atan2` is used instead of `asin` because it's numerically safer for very small and very large distances.)
5. **Multiply by the Earth's radius** to get meters: `distance = 6,371,000 × c`.

**Sanity checks** (you can run these in the browser console on the demo page):
```js
const H = PunchHeatmapDemo.haversineMeters;
H({lat: 39.7684, lng: -86.1581}, {lat: 39.7684, lng: -86.1581});  // 0  (same point)
H({lat: 0, lng: 0}, {lat: 1, lng: 0});                           // ≈ 111,195 m (1° of latitude)
H({lat: 40.7128, lng: -74.0060}, {lat: 51.5074, lng: -0.1278});  // ≈ 5,570,000 m (NYC → London)
```

### 3.3 Geofence radius filtering: `evaluatePunch(punch, siteById)`

A **geofence** here is a circle: a center point plus a radius. A punch is inside if its distance from the center is less than or equal to the radius.

```js
const distance = haversineMeters(punch, site);
const radius = radiusForSite(site);
const inside = distance <= radius;
const justOutside = !inside && distance - radius <= BOUNDARY_BAND_METERS;
```

- `siteById` is a lookup object like `{ "SITE-A": {...}, ... }`, so finding a punch's site is instant instead of searching the list each time.
- `radiusForSite` returns the slider value, or the site's own default if you clicked "Use each site's default radius" (which sets `state.radiusOverride` to `null`).
- `justOutside` marks punches that missed the geofence by 25 m or less. These are the most interesting ones to review, because phone GPS is often off by 5–30 m, so a punch just past the edge might really have been on site.
- `Object.assign({}, punch, {...})` copies the punch and adds the new fields (`distanceMeters`, `inside`, `status`, …) **without changing the original data**.

Because this function is cheap, we can re-run it for all 1,050 punches every time the slider moves, which is why the counts update live.

### 3.4 Loading the data: `loadData()`
`fetch(DATA_URL)` asks the web server for the JSON file. `await` pauses until the answer arrives. If the file is missing or the JSON is malformed, it throws an error, and `main()` catches it and shows a helpful message. The most common cause: opening `index.html` directly from disk, which browsers block for `fetch`. Running `python3 -m http.server` fixes that.

### 3.5 Map setup: `initMap()`
- `L.map("map", { preferCanvas: true })` creates the map and tells Leaflet to draw dots on one canvas instead of as hundreds of SVG elements, which is faster.
- `L.tileLayer(...)` adds the OpenStreetMap background images. The attribution text is required by OpenStreetMap's license.
- **Layer groups** (`geofenceLayer`, `markerLayer`, `siteLabelLayer`) are containers. `clearLayers()` empties one in a single call before we redraw.
- `L.heatLayer([], {...})` creates the empty heatmap. If the plugin failed to load, the app still works with markers and stats.

`fitMapToSelection()` zooms so the selected site(s) and their geofences fit on screen. It builds a bounding box around each site, expanded by about 1.8× the radius.

### 3.6 Filtering
- `visibleSites()`: all sites, or just the chosen one.
- `evaluatedPunchesForSite()`: keeps punches for the chosen site and annotates each one with distance and status.
- `applyStatusFilter(evaluated)`: keeps all, only inside, or only outside punches, depending on the radio buttons. This only affects what's **drawn**; the summary always counts the whole site so the percentages stay meaningful.

### 3.7 Heatmap intensity weighting: `heatIntensity(punch)`

The heatmap gets each point as `[lat, lng, intensity]`. Where points overlap, their intensities add up, so busy areas glow hotter (yellow/red) and sparse areas stay cool (blue).

We also give each punch its own weight based on how far it is from the site center:

```js
const ratio = Math.min(punch.distanceMeters / (2 * punch.radiusMeters), 1);
return 0.35 + 0.65 * (1 - ratio);
```

| Punch location | ratio | intensity |
|---|---|---|
| Right at the center | 0 | 1.00 |
| On the geofence edge | 0.5 | 0.675 |
| 2× the radius away or farther | 1 | 0.35 |

So the core of activity at the building glows brightest, while a lone far-away outlier shows as a faint spot instead of looking like a hot cluster. `toHeatPoints` applies this to every punch.

### 3.8 Drawing
- `drawGeofences()`: draws a dashed blue `L.circle` for each visible site using the current radius, plus a small dark center dot with the site name label. If the "just outside" band is on, it adds a second amber ring 25 m beyond the edge.
- `markerColor(p)`: green if inside, amber if just outside (only when the band is on), otherwise red.
- `drawMarkers(evaluated)`: one `L.circleMarker` per punch, with a popup built by `popupHtml(p)`. The popup text goes through `escapeHtml` so data can never inject HTML into the page.
- `drawHeat(evaluated)`: replaces the heat layer's points, or clears them if the heatmap toggle is off.

### 3.9 KPI stats: `computeStats(evaluatedForSite)`
Given the evaluated punches for the selected site(s), it calculates:

| KPI | How it's calculated |
|---|---|
| Punches at selected site(s) | `total = list.length` |
| Inside geofence | count of `p.inside`, plus percentage of total |
| Outside geofence | `total − inside`, plus percentage |
| Just outside (+25 m) | count of `p.justOutside` |
| Avg. distance outside | average of `distance − radius` over outside punches only ("how far past the edge") |
| Farthest outside | the outside punch with the largest `distanceMeters`, shown with its punch ID |

`updateKpis(stats)` writes those values into the page and sets the width of the green/red bar to the inside percentage.

### 3.10 CSV export: `buildAnomaliesCsv` and `exportAnomaliesCsv`
1. Take the evaluated punches for the selected site(s) and keep only the **outside** ones (the "anomalies").
2. Sort them by `meters_outside` (`distance − radius`), largest first, so the worst outliers are at the top.
3. `buildAnomaliesCsv` builds a header row and one row per punch, joining cells with commas and rows with `
` (the line ending spreadsheet apps expect). `csvCell` wraps any value containing a comma, quote or newline in quotes, and doubles inner quotes, so names like "Site, North" don't break the columns.
4. `exportAnomaliesCsv` wraps the text in a `Blob` (an in-memory file), creates a temporary download link with `URL.createObjectURL`, clicks it, and cleans up. The file name includes the site and radius, for example `geofence-anomalies-site-c-default-radius-SYNTHETIC.csv` or `geofence-anomalies-all-sites-150m-SYNTHETIC.csv`.

No server is involved: the file is created entirely in the browser.

### 3.11 Controls: `wireControls()`
Each control gets an **event listener**. When the user changes it, the listener updates `state` and calls `render()`:

| Control | Event | What happens |
|---|---|---|
| Site dropdown | `change` | sets `state.siteId`, re-renders, re-fits the map |
| Radius slider | `input` (fires continuously while dragging) | sets `state.radiusOverride`, re-renders |
| Default radius button | `click` | sets `radiusOverride = null`, re-renders, re-fits |
| All / Inside / Outside radios | `change` | sets `state.statusFilter`, re-renders |
| Layer checkboxes | `change` | sets the matching `show...` flag, re-renders |
| Export button | `click` | downloads the anomalies CSV |

### 3.12 `render()`: redraw everything
```js
const forSite = evaluatedPunchesForSite();   // site filter + distances + status
const drawn = applyStatusFilter(forSite);    // + inside/outside filter
drawGeofences();
drawMarkers(drawn);
drawHeat(drawn);
updateKpis(computeStats(forSite));
```
This is the heart of the app. Instead of patching individual pieces when something changes, every change re-computes and redraws from `state`. It's simple to reason about, and it's the same idea React uses (UI = function of state).

### 3.13 Startup: `main()`
Runs when the page has loaded (`DOMContentLoaded`): checks Leaflet loaded, creates the map, loads the data, fills the site dropdown, connects the controls, renders, and fits the map. At the end it puts a few functions on `window.PunchHeatmapDemo` so you can test the math from the browser console.

---

## 4. Try these experiments to learn by changing things

1. Change `BOUNDARY_BAND_METERS` from 25 to 50 and see how the "Just outside" count changes.
2. In `heatIntensity`, return `0.6` for every punch (equal weight) and compare the heatmap.
3. In the generator, raise the `parking` share and regenerate the data to see a bigger off-site cluster.
4. Add a date filter: add `fromDate`/`toDate` inputs, store them in `state`, and filter by `p.timestamp` inside `evaluatedPunchesForSite()`.
5. Add an IN/OUT filter the same way, using `p.type`.

## 5. Interview sound bites

- **"How do you decide if a punch is inside the geofence?"** "I compute the Haversine great-circle distance from the punch to the site center and compare it to the radius. Haversine accounts for the Earth being curved and for longitude degrees shrinking away from the equator."
- **"Why highlight punches just outside?"** "Consumer GPS is often off by several meters, so punches within about 25 m past the edge are the ones most worth a second look, rather than treating every outside punch the same."
- **"How is the data safe to share?"** "It's entirely generated by a script. Sites, employees and coordinates are fictional, so nothing from any employer or client is exposed."


---

## 6. What's new in v2

### 6.1 Satellite / Street basemap toggle
`BASEMAPS` in `app.js` holds two free tile sources:

```js
satellite: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
street:    "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
```

Notice Esri puts the row (`{y}`) before the column (`{x}`), while OpenStreetMap uses `{x}/{y}`. `setBasemap(name)` removes the current tile layer from the map and adds the chosen one. The map starts on **Satellite**, like the original prototype. Each source's attribution is shown in the corner of the map, as its terms require. No API key is involved.

**Why not Google Maps?** The Google Maps `HeatmapLayer` was deprecated in May 2025 and removed in API version 3.65, and Google Maps needs a billed API key that is risky to publish. Leaflet + Leaflet.heat + Esri/OSM tiles gives the same satellite heatmap look with no key.

### 6.2 Dual-layer comparison (In Punches vs Out Punches)
The generator tags each punch with `layer`:
- `in_punch` = **In Punches** (clock-in punches). About a third of these punches are boundary, parking or far cases.
- `out_punch` = **Out Punches** (clock-out punches). About 90% are normal on-site punches.

Each punch's layer follows its `type`: IN punches are In Punches and OUT punches are Out Punches.

In the app, `state.layerFilter` is `in_punch`, `out_punch` or `BOTH`. `evaluatedPunchesForSite()` keeps only punches in the selected layer(s), so the markers, summary numbers and CSV export all follow the toggle.

There are **two** heat layers, `heatLayer1` and `heatLayer2`:
- **Both:** In Punches are drawn on `heatLayer1` with the chosen palette, and Out Punches on `heatLayer2` with its own purple/magenta/orange palette (`LAYER2_PALETTE`), so overlap is easy to read.
- **In Punches or Out Punches only:** that layer is drawn on `heatLayer1` with the chosen palette.

### 6.3 Live heatmap style controls
- **Heat radius** (8–50 px) sets how wide each punch's glow is. The blur is kept at 80% of the radius.
- **Heat opacity** (10–100%) sets the transparency of the heat canvases (`heatLayer._canvas.style.opacity`).
- **Gradient palette** picks one of `PALETTES`: `thermal` (Classic Thermal), `cyanBlueRed` (Cyan-Blue-Red, the default) or `satellite` (High-Contrast Satellite, bright cyan/green/yellow/red that stands out on imagery).

`applyHeatStyle()` calls `setOptions(...)` on both heat layers, which makes Leaflet.heat redraw with the new settings, and updates the labels and legend swatch.

### 6.4 CSV upload (client-side only)
1. The file input's `change` event passes the chosen file to `handleCsvFile`.
2. `FileReader.readAsText` reads it **from your own computer into the browser's memory**. Nothing is sent to a server.
3. `parseCsv` splits the text into rows and cells, handling quoted cells, doubled quotes and Windows or Unix line endings.
4. `punchesFromCsv` finds the columns by header name (`lat`/`latitude`, `lng`/`longitude`, `site_id`, `timestamp`, `layer`, ...). It skips rows with bad coordinates, an unknown `site_id` (must be SITE-A, SITE-B or SITE-C) or an unknown layer, and reports how many were skipped. Missing punch IDs become `U-0001`, `U-0002`, ...
5. The uploaded punches replace `state.punches` and the app re-renders.

**Reset to Synthetic Demo Data** restores the original dataset, which was saved in `syntheticData` when the page loaded.

Try it with a small file like this:

```csv
lat,lng,site_id,timestamp,layer
39.8686,-86.1441,SITE-A,2026-03-02T08:00:00,in_punch
39.8702,-86.1441,SITE-A,2026-03-02T08:01:00,out_punch
```

### 6.5 v2 interview sound bite
- **"Why Leaflet instead of Google Maps?"** "Google's heatmap layer was deprecated and removed, and Google Maps needs a billed API key. Leaflet with Leaflet.heat and free Esri satellite or OpenStreetMap tiles gives the same result with no key and no billing risk."


## 7. What's new in v3

### 7.1 Quick Start card
`index.html` has a `<details class="quickstart" open>` card at the top with four steps and a privacy note. Users can collapse it.

### 7.2 Smart CSV import and Column Mapper
1. `handleCsvFile(file)` reads the file with `FileReader` (local only) and calls `openMapper(text, fileName)`.
2. `parseCsv` splits the text into rows. `detectColumns(header)` normalizes each header (lowercase, remove spaces, `_` and `-`) and matches it against `HEADER_ALIASES`.
3. The mapper builds one `<select>` per field (latitude, longitude, site, timestamp, layer), pre-selected with the detected column, plus a preview of the first 3 data rows.
4. **Import Punches** calls `importMapped()`. Rows with invalid coordinates are skipped and counted. Site names that match a demo site ID or name use that site's center. Other site names, or no site column, create sites centered on the average of their punches. For unknown layer labels, the first distinct label becomes In Punches and the second becomes Out Punches.
5. **Reset to Synthetic Demo Data** restores the synthetic dataset and the three demo sites.

### 7.3 Download Sample CSV
`downloadSampleCsv()` builds a 12-row synthetic CSV in memory and downloads it with a temporary link, the same technique as the anomalies export.

### 7.4 Simple Plot view
`.setView("plot")` hides the Leaflet map and shows `#simplePlot`. `drawSimplePlot()` draws one SVG per visible site: meter rings, the geofence circle (plus the +25 m band if enabled), a heat grid using the chosen palette, radius and opacity, and status-colored dots with hover tooltips. Switching back to Satellite or Street shows the Leaflet map again and calls `map.invalidateSize()`.

### 7.5 Custom geofence placement and what-if comparison
- `.centerForSite(site)` returns the custom pin for a site (`state.centers[siteId]`) or the site's own center. `evaluatePunch` measures distance from that center, so every count, dot color and export follows the moved pin.
- Placement: type coordinates and click **Move Pin to Coordinates**, or turn on **Click map to move geofence** and click. On the Leaflet map the click gives `e.latlng`; on the Simple Plot, `handlePlotClick` converts the click position back into meters east/north and then into latitude/longitude.
- Radius units: the radius is always stored in meters. With feet selected, the slider, number box and labels convert using 1 m = 3.28084 ft.
- `computeWhatIf()` counts punches inside the "before" boundary (original center + the site's default radius) and inside the proposed geofence, and shows the difference plus how many became newly inside or newly outside.

### 7.6 Outside-punch accuracy analyzer
`accuracyVerdict(p)` compares `distanceMeters - radiusMeters` with `accuracyMeters` for outside punches. `accuracyBreakdown()` counts each verdict and averages known accuracies for outside and inside punches. The anomalies table lists outside punches with their verdict and can be filtered by verdict; `buildAnomaliesCsv` adds an `accuracy_verdict` column.

## 8. What's new in v3.1

### 8.1 In Punches and Out Punches
The generator sets each punch's `layer` from its `type`: `in_punch` for IN and `out_punch` for OUT. The toggle in `index.html` offers In Punches | Out Punches | Both, and `normalizeLayer()` maps `in`, `in_punch`, `clock_in`, `baseline` (and similar) to In Punches and `out`, `out_punch`, `clock_out`, `post_fix` (and similar) to Out Punches. If an uploaded file has no layer column but has a punch type column, the type decides the layer.

### 8.2 Max GPS Accuracy Threshold
`state.maxAccuracy` starts at 75 m and can be set from 10 m to 200 m with `#accSlider` or `#accNumber`. Values are stored in meters; `metersToUnit()` and `unitToMeters()` convert them when the m / ft toggle changes, just like the radius.

### 8.3 Bad-punch audit classification
`auditClass(p, maxAccuracy)` returns one of:
- `denied` when accuracy is known and greater than the threshold (checked first, so a poor-accuracy punch is denied even inside the fence)
- `clean` when the punch is inside
- `unknown` when the punch is outside and has no accuracy
- `drift` when outside and `distance - radius <= accuracy`
- `confirmed` otherwise

`evaluatePunch()` stores the result as `verdict`. `accuracyBreakdown()` counts each class, `updateAccuracyPanel()` fills the breakdown and the audit table, and `buildAnomaliesCsv()` exports every bad punch (anything that is not Clean Inside) with `audit_class`, `max_gps_accuracy_m` and `looks_inside_geofence`.

### 8.4 Poor-reception punches
The generator gives about 6.5% of punches an accuracy from 76 m to 180 m (`POOR_GPS_SHARE`). Many of them are reported inside the geofence, which shows why the accuracy gate matters for finding bad punches.

### 8.5 What-if readout
`computeWhatIf()` counts punches that are Clean Inside before (original center, default radius, 75 m threshold) and after (current pin, radius and threshold), and reports the change plus how many punches are bad or denied now.
