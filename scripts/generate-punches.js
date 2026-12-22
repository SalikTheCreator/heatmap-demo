#!/usr/bin/env node
/**
 * generate-punches.js
 * -------------------
 * Creates a SYNTHETIC (made-up) dataset of mobile clock-in/clock-out punches
 * scattered around three FICTIONAL Indianapolis-area work sites.
 *
 * Nothing in this file, and nothing it produces, comes from any employer or
 * client. Site names, site centers, geofence radii, employees and punch times
 * are all invented for demonstration.
 *
 * Usage:
 *   node scripts/generate-punches.js                 # writes data/sample-punches.json
 *   node scripts/generate-punches.js --seed 7        # different but repeatable dataset
 *   node scripts/generate-punches.js --per-site 500  # more punches per site
 *   node scripts/generate-punches.js --out other.json
 *
 * v2: every punch is tagged with a "layer" so the app can compare two
 * heatmaps. v3.1: the two layers are the punch directions:
 *   "in_punch"  = In Punches  (clock-in punches)
 *   "out_punch" = Out Punches (clock-out punches)
 * v3.1: about 6.5% of punches get poor GPS reception (accuracy 76-180 m),
 * including punches whose reported position looks inside the geofence, so the
 * app's Max GPS Accuracy Threshold (default 75 m) has something to catch.
 *
 * No npm install needed: it only uses Node's built-in "fs" and "path" modules.
 */

const fs = require("fs");
const path = require("path");

/* ---------- 1. A repeatable "random" number generator ----------
 * Math.random() gives different numbers every run. mulberry32 is a tiny
 * pseudo-random generator that, given the same seed, always produces the
 * same sequence. That means the demo looks identical every time we
 * regenerate it, which is nice for screenshots and for debugging.
 */
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- 2. The fictional sites ----------
 * Centers are generic points in the Indianapolis area, deliberately NOT the
 * address of any real employer location. "defaultRadiusMeters" is just the
 * radius the demo starts with; the slider in the app can override it.
 */
const SITES = [
  {
    siteId: "SITE-A",
    name: "Northgate Demo Market",
    kind: "Fictional grocery store",
    lat: 39.8686,
    lng: -86.1441,
    defaultRadiusMeters: 150,
  },
  {
    siteId: "SITE-B",
    name: "Riverside Demo Campus",
    kind: "Fictional office campus",
    lat: 39.7731,
    lng: -86.1764,
    defaultRadiusMeters: 220,
  },
  {
    siteId: "SITE-C",
    name: "Eastside Demo Fulfillment Center",
    kind: "Fictional warehouse",
    lat: 39.7902,
    lng: -86.0698,
    defaultRadiusMeters: 300,
  },
];

const METERS_PER_DEG_LAT = 111320; // ~meters in one degree of latitude

/* ---------- 3. Pick a random point near a center ----------
 * angle  = a random compass direction (0 to 360 degrees, in radians)
 * dist   = how far out along that direction, in meters
 *
 * We then convert meters into degrees:
 *   - latitude:  1 degree is always ~111,320 m
 *   - longitude: 1 degree shrinks as you move away from the equator, so we
 *                divide by cos(latitude). At Indianapolis (~39.8 N) that is
 *                about 0.77, so a degree of longitude is only ~85,500 m.
 */
function pointAt(lat, lng, distMeters, angleRad) {
  const dLat = (distMeters * Math.cos(angleRad)) / METERS_PER_DEG_LAT;
  const dLng =
    (distMeters * Math.sin(angleRad)) /
    (METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180));
  return { lat: lat + dLat, lng: lng + dLng };
}

// Average of three uniform random numbers -> a bell-ish spread that clusters
// toward the middle (most punches near the building) with a few further out.
function clustered(rand) {
  return (rand() + rand() + rand()) / 3;
}

/* ---------- 4. Build the punches for every site ----------
 * Each site gets a mix of four made-up punch "behaviors":
 *   normal   inside/near the building, clustered toward the center
 *   boundary clustered right around the geofence edge (GPS drift cases)
 *   parking  in a "parking lot" cluster just outside the geofence
 *   far      far away outliers (e.g., punching from the road or home)
 *
 * The mix is slightly different for the two punch directions:
 *   in_punch  (In Punches):  a few more punches from the parking lot and
 *            near the edge, e.g. punching in on the way from the car.
 *   out_punch (Out Punches): almost everything lands at the building.
 */
const LAYERS = {
  in_punch: { normal: 0.66, boundary: 0.14, parking: 0.15, far: 0.05 },
  out_punch: { normal: 0.90, boundary: 0.06, parking: 0.02, far: 0.02 },
};

const LAYER_INFO = {
  in_punch: { label: "In Punches", description: "Clock-in punches" },
  out_punch: { label: "Out Punches", description: "Clock-out punches" },
};

// Share of punches with poor GPS reception, and the accuracy range they get.
const POOR_GPS_SHARE = 0.065;
const POOR_GPS_MIN = 76;
const POOR_GPS_MAX = 180;
function generatePunches(sites, rand, punchesPerSite) {
  const punches = [];
  let n = 1;
  const pad = (v) => String(v).padStart(2, "0");

  for (const site of sites) {
    const r = site.defaultRadiusMeters;
    // A made-up parking-lot direction for this site (same for all its punches).
    const parkingAngle = rand() * 2 * Math.PI;
    const employeeCount = 40; // fictional employees per site, e.g. "EMP-A-017"

    for (let i = 0; i < punchesPerSite; i++) {
      // The punch direction decides the layer: IN = In Punches, OUT = Out Punches.
      const isIn = rand() < 0.5;
      const layer = isIn ? "in_punch" : "out_punch";
      const mix = LAYERS[layer];
      const roll = rand();
      let behavior;
      let point;

      if (roll < mix.normal) {
        behavior = "normal";
        point = pointAt(site.lat, site.lng, clustered(rand) * r * 0.95, rand() * 2 * Math.PI);
      } else if (roll < mix.normal + mix.boundary) {
        behavior = "boundary";
        // Between 0.85x and 1.15x the radius: straddles the geofence edge.
        const dist = r * (0.85 + rand() * 0.3);
        point = pointAt(site.lat, site.lng, dist, rand() * 2 * Math.PI);
      } else if (roll < mix.normal + mix.boundary + mix.parking) {
        behavior = "parking";
        // Start ~1.35x the radius away in the parking direction, then jitter.
        const base = pointAt(site.lat, site.lng, r * 1.35, parkingAngle);
        point = pointAt(base.lat, base.lng, clustered(rand) * r * 0.25, rand() * 2 * Math.PI);
      } else {
        behavior = "far";
        const dist = r * (2 + rand() * 3);
        point = pointAt(site.lat, site.lng, dist, rand() * 2 * Math.PI);
      }

      // Two weeks of March 2026, around shift starts (6-9 AM) and ends (2-6 PM).
      const day = 2 + Math.floor(rand() * 14); // March 2 - 15
      const hour = isIn ? 6 + Math.floor(rand() * 3) : 14 + Math.floor(rand() * 4);
      const minute = Math.floor(rand() * 60);
      const second = Math.floor(rand() * 60);

      punches.push({
        punchId: "P-" + String(n++).padStart(4, "0"),
        employeeId:
          "EMP-" + site.siteId.slice(-1) + "-" + pad(1 + Math.floor(rand() * employeeCount)).padStart(3, "0"),
        siteId: site.siteId,
        timestamp: "2026-03-" + pad(day) + "T" + pad(hour) + ":" + pad(minute) + ":" + pad(second),
        type: isIn ? "IN" : "OUT",
        lat: Number(point.lat.toFixed(6)),
        lng: Number(point.lng.toFixed(6)),
        // Phone GPS accuracy estimate in meters (made up): usually 5-35 m,
        // but ~6.5% have poor reception at 76-180 m.
        accuracyMeters:
          rand() < POOR_GPS_SHARE
            ? Math.round(POOR_GPS_MIN + rand() * (POOR_GPS_MAX - POOR_GPS_MIN))
            : Math.round(5 + rand() * 30),
        simulatedBehavior: behavior,
        layer,
      });
    }
  }
  return punches;
}

/* ---------- 5. Command-line options and file writing ---------- */
function readArg(name, fallback) {
  const idx = process.argv.indexOf("--" + name);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

function main() {
  const seed = Number(readArg("seed", 42));
  const perSite = Number(readArg("per-site", 350));
  const outPath = path.resolve(
    readArg("out", path.join(__dirname, "..", "data", "sample-punches.json"))
  );

  const rand = mulberry32(seed);
  const punches = generatePunches(SITES, rand, perSite);

  const dataset = {
    meta: {
      description:
        "SYNTHETIC demo data. All sites, employees, coordinates and punches are fictional and generated by scripts/generate-punches.js.",
      synthetic: true,
      generator: "scripts/generate-punches.js",
      seed,
      punchesPerSite: perSite,
      layers: LAYER_INFO,
      generatedAt: new Date().toISOString(),
    },
    sites: SITES,
    punches,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(dataset, null, 2) + "\n");

  const byBehavior = {};
  for (const p of punches) byBehavior[p.simulatedBehavior] = (byBehavior[p.simulatedBehavior] || 0) + 1;
  console.log("Wrote " + punches.length + " synthetic punches across " + SITES.length + " fictional sites to " + outPath);
  console.log("Simulated behaviors:", byBehavior);
  const byLayer = {};
  for (const p of punches) byLayer[p.layer] = (byLayer[p.layer] || 0) + 1;
  console.log("Layers:", byLayer);
  const poor = punches.filter((x) => x.accuracyMeters > 75).length;
  console.log("Poor GPS accuracy (> 75 m): " + poor + " (" + ((poor / punches.length) * 100).toFixed(1) + "%)");
}

main();

// Exported so a test script can reuse the generator functions if it wants to.
module.exports = { mulberry32, generatePunches, SITES };
