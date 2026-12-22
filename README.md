# Geofencing Punch Heatmap

This tool validates mobile clock-in and clock-out geofencing accuracy. It plots punches on a map, audits denied poor-GPS punches with an adjustable **Max GPS Accuracy Threshold**, and compares **Before vs. Proposed** geofence radii. Everything runs 100% in the browser, with zero API keys.

**Live demo:** [https://salikthecreator.github.io/heatmap-demo/](https://salikthecreator.github.io/heatmap-demo/)

The public demo uses **synthetic** punches around three **fictional** Indianapolis-area work sites. Each site has an adjustable geofence radius, and every punch is classified as inside, outside, or denied for poor GPS accuracy.

> **All data is synthetic and generated for demonstration.** Every site name, employee ID, coordinate and punch time in this repo is made up by `scripts/generate-punches.js`. This project recreates a visualization concept from support work without using any employer or client data.

## Screenshots

Zero-API-key **Satellite** view (Esri World Imagery):

![Satellite view of the geofencing punch heatmap on Esri World Imagery, with no API key](docs/screenshots/v3-satellite-map.png)

*Satellite view — Esri World Imagery, no API key. Heatmap, geofence circles, and punch markers around the three fictional demo sites.*

Zero-API-key **Street** view (OpenStreetMap):

![Street view of the geofencing punch heatmap on OpenStreetMap, with no API key](docs/screenshots/v3-street-map.png)

*Street view — OpenStreetMap, no API key. Same synthetic punches and geofences on the street basemap.*

## Why I built it

In a technical support role, a client once asked for a way to *see* where employee punches were coming in instead of reading rows of coordinates. I built a small JavaScript heatmap tool that plotted punch locations on a map, which made it much easier to validate geofencing: you could see clusters, and punches landing just outside a boundary, at a glance. The original tool and its data stay private, so this is a public rebuild of the same idea using only generated data.

## Features

- **Heatmap layer** of punch density (punches nearer the site center are weighted a little hotter).
- **Individual punch markers**, toggleable: green = inside the geofence, red = outside.
- **Site selector**: all fictional sites, or one at a time.
- **Geofence radius slider (50 m – 500 m)** that re-checks every punch and updates the counts in real time. A "Use each site's default radius" button restores the per-site defaults (150 m / 220 m / 300 m).
- **Status filter**: All / Inside / Outside.
- **Layer toggles**: heatmap, markers, geofence circles, and an optional **"just outside" band** (+25 m past the edge) that highlights boundary cases in amber.
- **Summary (KPI) panel**: punches at the selected site(s), inside/outside counts and percentages, "just outside" count, average distance past the edge, and the farthest outside punch.
- **Punch popups** with punch ID, fictional employee ID, time, distance from center, radius, GPS accuracy and status.
- **Export Anomalies CSV**: downloads every punch outside the current geofence for the selected site(s), sorted by how far outside it is.
- **Repeatable synthetic data generator** (Node.js, no npm packages).

### New in v2

- **Satellite / Street basemap toggle** (now part of the 3-way view switch, see v3). Satellite uses Esri World Imagery and Street uses OpenStreetMap. Both are free and need **no API key**. The map starts on Satellite.
- **Dual-layer comparison (In Punches / Out Punches / Both).** Every synthetic punch has a `layer`: `in_punch` (In Punches, clock-in) or `out_punch` (Out Punches, clock-out). In Punches include a few more parking-lot and edge punches; Out Punches are mostly on-site, so switching between them shows the difference. With **Both**, Out Punches are drawn in its own magenta/orange palette so the two heatmaps can be told apart. The summary and CSV export follow the selected layer(s).
- **Live heatmap style controls.** A **Heat radius** slider (8–50 px), a **Heat opacity** slider (10–100%) and a **Gradient palette** switcher: Classic Thermal, Cyan-Blue-Red, or High-Contrast Satellite (bright colors that stand out on imagery).
- **Upload custom CSV.** Choose a CSV with the columns `lat,lng,site_id,timestamp,layer` (optional `punch_id`, `employee_id`, `type`). It is parsed **entirely in your browser** with `FileReader` and is never uploaded to any server. **Reset to Synthetic Demo Data** brings the generated data back.

## Tech stack

- Plain HTML, CSS and JavaScript (no build step, no framework)
- [Leaflet](https://leafletjs.com/) 1.9.4 for the map (loaded from a CDN)
- [Leaflet.heat](https://github.com/Leaflet/Leaflet.heat) 0.2.0 for the heatmap layer (CDN)
- OpenStreetMap tiles (Street view) and Esri World Imagery tiles (Satellite view), no API keys
- Node.js for the data generator (built-in modules only)

## Run it locally

The page loads `data/sample-punches.json` with `fetch()`, and browsers block `fetch` for pages opened straight from disk (`file://`). So serve the folder with any small local web server:

```bash
git clone https://github.com/SalikTheCreator/heatmap-demo.git
cd heatmap-demo

# Option A: Python (already installed on most systems)
python3 -m http.server 8000

# Option B: Node
npx serve .
```

Then open <http://localhost:8000> in your browser. The map tiles and Leaflet load from the internet, so you need to be online.

You can also open the hosted copy at [https://salikthecreator.github.io/heatmap-demo/](https://salikthecreator.github.io/heatmap-demo/).

### Regenerate the synthetic data

```bash
node scripts/generate-punches.js                 # default seed 42, 350 punches per site
node scripts/generate-punches.js --seed 7        # a different but repeatable dataset
node scripts/generate-punches.js --per-site 500  # more punches
```

## How it works (short version)

1. `scripts/generate-punches.js` creates fictional sites and punches. Most punches cluster near the building; some land near the geofence edge, some in a "parking lot" cluster just outside it, and a few are far-away outliers.
2. `app.js` loads the JSON and, for every punch, computes the **Haversine distance** from the punch to its site's center.
3. If that distance is less than or equal to the current radius, the punch is **inside**; otherwise it is **outside**.
4. Whenever you change the site, radius, filter or layers, the app re-runs that check, redraws the map, and updates the summary.

For a friendly, line-by-line explanation of every function, read **[HOW-IT-WORKS.md](HOW-IT-WORKS.md)**.

## Project structure

```
heatmap-demo/
├── index.html                 # page layout: controls, summary panel, map
├── styles.css                 # styling (plain CSS, responsive)
├── app.js                     # map, Haversine geofence check, filters, KPIs, CSV export
├── data/
│   └── sample-punches.json    # synthetic dataset (generated)
├── scripts/
│   └── generate-punches.js    # synthetic data generator (Node.js)
├── docs/
│   └── screenshots/           # Satellite and Street view screenshots
├── README.md
├── HOW-IT-WORKS.md            # plain-English walkthrough of the code
├── LICENSE
└── .gitignore
```

### New in v3

- **Quick Start card.** A collapsible "Quick Start: How to Import & Use" card at the top of the page walks through four steps: get a CSV (or the sample), upload and confirm the columns, switch views and slide the geofence radius, then export the outside punches. It notes that data never leaves the browser.
- **Smart CSV importer with a column mapper.** Upload or drag and drop any geo-punch CSV. Common header names are detected automatically, ignoring case, spaces and underscores: latitude (`lat`, `latitude`, `punch_lat`, `gps_lat`, `y`), longitude (`lng`, `lon`, `long`, `longitude`, `punch_lng`, `gps_lng`, `x`), site (`site_id`, `site`, `location`, `store`, `facility`), time (`timestamp`, `punch_time`, `punch_dtm`, `date_time`, `time`) and layer (`layer`, `shift`, `group`, `period`). A **Column Mapper** panel then shows the detected choices and a 3-row preview so you can confirm or change them before clicking **Import Punches**. If there is no site column, or a site name is not one of the demo sites, the site center is the average (centroid) of that site's punches. Everything is read locally in the browser; nothing is uploaded.
- **Download Sample CSV.** Saves a 12-row synthetic example (`lat,lng,site_id,timestamp,layer`) so the expected format is clear.
- **3-way view switch: Satellite | Street | Simple Plot.** Simple Plot is a clean coordinate plot drawn as SVG, with meter rings, the geofence circle, heat and status-colored dots. It needs no map tiles, which suits offline demos and distraction-free anomaly review.

- **Custom geofence placement and what-if comparison.** Move a site's geofence center by typing exact latitude/longitude, or turn on **Click map to move geofence** and click the map or Simple Plot. Set the radius in **meters or feet** with the slider or the number box. A **Before vs. Proposed Geofence** readout compares the proposal with each site's original center and default radius (for example `-36 punches inside`). The original boundary is drawn as a grey dotted ring and a moved pin is purple. **Reset Pin to Site Default** restores it.
- **Outside-Punch vs. GPS Accuracy Analyzer.** Each outside punch is checked against its GPS accuracy: **Likely GPS Drift** when the distance past the edge is within the accuracy, **Confirmed Outside** when it is farther, and **Unknown Accuracy** when an uploaded CSV has no accuracy column (the Column Mapper can map `accuracy_m`, `gps_accuracy`, `accuracy` or `horiz_accuracy`). The **Outside-Punch Accuracy Breakdown** shows counts and percentages plus the average GPS accuracy of outside vs. inside punches. The outside anomalies table has an **Accuracy Verdict** column and an All Outside / Confirmed Outside / Likely GPS Drift filter, and the exported Anomalies CSV includes the verdict.

### New in v3.1

- **In Punches / Out Punches.** The two comparison layers are now the punch directions: `in_punch` (In Punches) and `out_punch` (Out Punches), with the toggle **In Punches | Out Punches | Both**. The CSV mapper still accepts the older labels: `in`, `in_punch`, `clock_in` and `baseline` count as In Punches; `out`, `out_punch`, `clock_out` and `post_fix` count as Out Punches.
- **Max GPS Accuracy Threshold (default 75 m).** Enterprise WFM geofence setup usually pairs the radius with an accuracy limit: a phone reports a latitude and longitude plus an accuracy radius, and if that accuracy is worse than the limit the punch is denied. The slider and number box sit next to the geofence radius, run from 10 m to 200 m, and switch to feet with the m / ft toggle.
- **Bad-Punch Audit Classification.** Every punch gets one class:
  - **Clean Inside**: inside the geofence, and accuracy is within the threshold (or missing).
  - **Denied — Poor GPS Accuracy**: accuracy is worse than the threshold, even if the reported position looks inside.
  - **Outside — Within Accuracy Margin (GPS Drift)**: outside, accuracy within the threshold, and no farther past the edge than its accuracy.
  - **Confirmed Outside**: outside, and still outside after allowing for its GPS accuracy.
  - **Unknown Accuracy**: outside, with no accuracy in the file.
  The Summary bar, the Bad-Punch Audit Breakdown, the filter pills (All Bad | Denied — Poor GPS Accuracy | Confirmed Outside | GPS Drift), the marker colors and popups, the audit table and the exported CSV all use these classes. The export now contains every bad punch, including denied punches that look inside.
- **Poor-reception punches in the synthetic data.** About 6.5% of generated punches have accuracy between 76 m and 180 m, and many of them look inside the geofence. The Download Sample CSV now includes `accuracy_m` and two poor-accuracy rows.
- **Before vs. Proposed** now counts accepted (Clean Inside) punches, so it reacts to the pin, the radius and the accuracy threshold.

## Why Leaflet + Esri instead of Google Maps

The earlier prototype used the Google Maps JavaScript API and its `visualization.HeatmapLayer`. Two problems came with that:

- **API key and billing.** Google Maps needs an API key tied to a billing account, and a key committed to a public repo can be copied and misused.
- **Deprecated heatmap.** Google deprecated `HeatmapLayer` in May 2025 and removed it from the Maps JavaScript API in version 3.65, so old demos that rely on it stop drawing heat.

Leaflet is open source, and Leaflet.heat draws the heatmap itself. Esri World Imagery and OpenStreetMap tiles are free to use with attribution. The result needs no API key, no billing account and no third-party script loader such as `polyfill.io`.

## What I learned

- How to measure distance between GPS coordinates correctly with the Haversine formula instead of treating latitude/longitude like flat x/y values.
- How a geofence radius changes which punches count as valid, and why punches just outside the edge deserve a closer look (GPS accuracy).
- How to structure a small front-end app around one `render()` function that redraws everything from the current state.
- How to generate realistic-looking but fully synthetic location data.

## Possible improvements

- Date range and IN/OUT punch-type filters.
- Use each punch's GPS accuracy to mark "uncertain" punches near the edge.
- Polygon geofences instead of circles.
- ~~Let the user upload their own synthetic CSV.~~ (done in v2)
- ~~Deploy to GitHub Pages.~~ (live at [https://salikthecreator.github.io/heatmap-demo/](https://salikthecreator.github.io/heatmap-demo/))

## Privacy note

This repository contains no employer or client names, data, coordinates, screenshots or code. If you adapt it, keep it that way.

## License

MIT. See [LICENSE](LICENSE).
