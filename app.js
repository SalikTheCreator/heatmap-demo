/**
 * app.js — Punch Heatmap Demo (v3.1)
 * ================================
 * Loads SYNTHETIC punch data, draws it on a Leaflet map, and checks every
 * punch against a geofence circle around its fictional site.
 *
 * v2 adds, inspired by an earlier prototype:
 *   - a Satellite (Esri World Imagery) / Street (OpenStreetMap) basemap toggle,
 *     free and with no API key
 *   - two comparison layers (In Punches = in_punch, Out Punches = out_punch) that can
 *     be shown one at a time or together, each with its own heat layer
 *   - live heatmap style controls: heat radius, heat opacity, gradient palette
 *   - a client-side CSV upload (parsed in the browser, never sent anywhere)
 *
 * v3 adds:
 *   - a smart CSV importer with a column mapper: common header names are
 *     detected automatically, the user confirms them, then clicks Import
 *   - a "Download Sample CSV" template
 *   - a third view, Simple Plot: a coordinate plot with meter rings that
 *     needs no map tiles
 *   - custom geofence placement: move a site's geofence center by typing
 *     coordinates or clicking the map/plot, set the radius in meters or
 *     feet, and see a Before vs. Proposed comparison
 *
 * Flow:
 *   1. loadData()          fetch data/sample-punches.json
 *   2. initMap()           create the Leaflet map, tiles and layer groups
 *   3. wireControls()      connect the dropdown, sliders, filters and buttons
 *   4. render()            recompute distances/status and redraw everything
 *
 * render() runs again every time a control changes, so the numbers and the
 * map always match the current settings.
 *
 * All data is fictional. See HOW-IT-WORKS.md for a plain-English walkthrough.
 */

(function () {
  "use strict";

  /* =====================================================================
   * 1. SETTINGS
   * ===================================================================== */
  const DATA_URL = "data/sample-punches.json";
  const BOUNDARY_BAND_METERS = 25; // "just outside" = outside, but by <= 25 m
  const EARTH_RADIUS_METERS = 6371000; // mean radius of the Earth

  const COLORS = {
    inside: "#16a34a",
    outside: "#dc2626",
    band: "#f59e0b",
    geofence: "#2563eb",
    denied: "#7c3aed",
    unknown: "#64748b",
  };

  // Free basemaps. Neither needs an API key. Note the Esri URL order is
  // {z}/{y}/{x} (row before column), unlike OpenStreetMap's {z}/{x}/{y}.
  const BASEMAPS = {
    satellite: {
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      options: {
        maxZoom: 19,
        attribution:
          "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community",
      },
    },
    street: {
      url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      options: {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      },
    },
  };

  // Heatmap color ramps: position 0..1 -> color, from cool (few punches) to hot.
  const PALETTES = {
    thermal: { 0.2: "#1e3a8a", 0.4: "#0ea5e9", 0.6: "#22c55e", 0.8: "#facc15", 1.0: "#dc2626" },
    cyanBlueRed: { 0.2: "#1d4ed8", 0.45: "#22d3ee", 0.65: "#a3e635", 0.85: "#facc15", 1.0: "#ef4444" },
    satellite: { 0.15: "#00ffff", 0.4: "#00ff66", 0.65: "#ffff00", 0.85: "#ff8800", 1.0: "#ff0044" },
  };

  // When both layers are shown, Out Punches gets its own purple/magenta/orange ramp
  // so the two heatmaps can be told apart.
  const LAYER2_PALETTE = { 0.2: "#6d28d9", 0.45: "#c026d3", 0.65: "#f472b6", 0.85: "#fb923c", 1.0: "#fde047" };

  const LAYER_LABELS = {
    in_punch: "In Punches",
    out_punch: "Out Punches",
    BOTH: "In and Out Punches",
  };

  /* =====================================================================
   * 2. APP STATE
   * The single source of truth for what the user has selected.
   * ===================================================================== */
  const state = {
    sites: [],
    punches: [],
    siteId: "ALL",        // "ALL" or a siteId like "SITE-A"
    radiusOverride: 150,  // meters, from the slider; null = use each site's default
    statusFilter: "ALL",  // "ALL" | "INSIDE" | "OUTSIDE"
    showHeat: true,
    showMarkers: true,
    showGeofence: true,
    showBand: false,
    // v2
    basemap: "satellite",  // "satellite" | "street"
    layerFilter: "BOTH",   // "in_punch" | "out_punch" | "BOTH"
    maxAccuracy: 75,       // v3.1: Max GPS Accuracy Threshold in meters (10-200)
    heatRadius: 22,        // px
    heatOpacity: 0.85,     // 0.1 .. 1
    palette: "cyanBlueRed",
    dataSource: "synthetic", // "synthetic" | "upload"
    // v3: basemap can also be "plot" (Simple Plot)
    verdictFilter: "ALL",  // "ALL" | "confirmed" | "drift" | "unknown"
    showAllAnomalies: false,
    unit: "m",             // "m" | "ft" for showing/typing the radius
    centers: {},           // siteId -> { lat, lng } custom geofence centers
    placeMode: false,      // when true, clicking the map/plot moves the geofence
  };

  // The synthetic dataset is kept so "Reset to Synthetic Demo Data" can restore it.
  let syntheticData = null;

  // Leaflet objects that live for the whole session.
  let map = null;
  let baseLayer = null;
  let heatLayer1 = null; // In Punches (in_punch), or whichever single layer is shown
  let heatLayer2 = null; // Out Punches (out_punch), only used when Both is shown
  let markerLayer = null;
  let geofenceLayer = null;
  let siteLabelLayer = null;

  /* =====================================================================
   * 3. MATH HELPERS
   * ===================================================================== */

  /** Convert degrees to radians (Math trig functions expect radians). */
  function toRadians(degrees) {
    return (degrees * Math.PI) / 180;
  }

  /**
   * Haversine distance between two {lat, lng} points, in meters.
   *
   * Why not Pythagoras? Latitude/longitude are angles on a sphere, and a
   * degree of longitude is shorter than a degree of latitude (except at the
   * equator). Haversine measures the great-circle distance along the Earth's
   * surface, which is accurate enough for distances of a few kilometers.
   */
  function haversineMeters(a, b) {
    const lat1 = toRadians(a.lat);
    const lat2 = toRadians(b.lat);
    const dLat = toRadians(b.lat - a.lat);
    const dLng = toRadians(b.lng - a.lng);

    const h =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);

    const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    return EARTH_RADIUS_METERS * c;
  }

  /** The radius that applies to a site right now (slider value or its default). */
  function radiusForSite(site) {
    return state.radiusOverride === null ? site.defaultRadiusMeters : state.radiusOverride;
  }

  const FEET_PER_METER = 3.280839895;

  /** The proposed geofence center for a site: a custom pin, or the site's own center. */
  function centerForSite(site) {
    return state.centers[site.siteId] || { lat: site.lat, lng: site.lng };
  }

  function hasCustomCenter(site) {
    return !!state.centers[site.siteId];
  }

  function metersToUnit(m) {
    return state.unit === "ft" ? m * FEET_PER_METER : m;
  }

  function unitToMeters(v) {
    return state.unit === "ft" ? v / FEET_PER_METER : v;
  }

  function formatRadius(m) {
    return state.unit === "ft" ? Math.round(metersToUnit(m)) + " ft" : Math.round(m) + " m";
  }

  /**
   * Work out, for one punch, how far it is from its site center and whether
   * that is inside the geofence. Returns a NEW object so the original data
   * is never modified.
   */
  function evaluatePunch(punch, siteById) {
    const site = siteById[punch.siteId];
    const distance = haversineMeters(punch, centerForSite(site));
    const radius = radiusForSite(site);
    const inside = distance <= radius;
    const justOutside = !inside && distance - radius <= BOUNDARY_BAND_METERS;
    return Object.assign({}, punch, {
      siteName: site.name,
      distanceMeters: distance,
      radiusMeters: radius,
      inside,
      justOutside,
      status: inside ? "INSIDE" : "OUTSIDE",
      verdict: auditClass({ inside, accuracyMeters: punch.accuracyMeters, distanceMeters: distance, radiusMeters: radius }, state.maxAccuracy),
    });
  }

  /* =====================================================================
   * 4. DATA LOADING
   * ===================================================================== */
  async function loadData() {
    const response = await fetch(DATA_URL);
    if (!response.ok) {
      throw new Error("Could not load " + DATA_URL + " (HTTP " + response.status + ")");
    }
    const data = await response.json();
    if (!Array.isArray(data.sites) || !Array.isArray(data.punches)) {
      throw new Error("Unexpected data format in " + DATA_URL);
    }
    return data;
  }

  /* =====================================================================
   * 5. MAP SETUP
   * ===================================================================== */
  function initMap() {
    map = L.map("map", { preferCanvas: true }); // canvas draws many dots faster than SVG

    setBasemap(state.basemap);

    // Layer groups let us add/remove lots of shapes in one go.
    geofenceLayer = L.layerGroup().addTo(map);
    siteLabelLayer = L.layerGroup().addTo(map);
    markerLayer = L.layerGroup().addTo(map);

    // Two heat layers are created empty and filled in render().
    if (typeof L.heatLayer === "function") {
      heatLayer1 = L.heatLayer([], heatOptions(PALETTES[state.palette])).addTo(map);
      heatLayer2 = L.heatLayer([], heatOptions(LAYER2_PALETTE)).addTo(map);
    } else {
      // If the leaflet.heat CDN failed to load, the rest of the app still works.
      showMessage("Heatmap plugin did not load (offline?). Markers and stats still work.");
      document.getElementById("toggleHeat").disabled = true;
    }
  }

  function heatOptions(gradient) {
    return {
      radius: state.heatRadius,
      blur: Math.round(state.heatRadius * 0.8),
      maxZoom: 17,
      minOpacity: 0.35,
      gradient,
    };
  }

  /** Swap the background tiles between Satellite and Street. */
  function setBasemap(name) {
    if (name === "plot" || !map) return;
    const choice = BASEMAPS[name] ? name : "satellite";
    if (baseLayer) map.removeLayer(baseLayer);
    baseLayer = L.tileLayer(BASEMAPS[choice].url, BASEMAPS[choice].options).addTo(map);
    state.basemap = choice;
  }

  /** Zoom/pan so the selected site(s) and their geofences fit on screen. */
  function fitMapToSelection() {
    if (!map || state.basemap === "plot") return;
    const sites = visibleSites();
    const bounds = L.latLngBounds([]);
    for (const site of sites) {
      // Expand by the radius (converted roughly to degrees) plus a margin.
      const r = radiusForSite(site) * 1.8;
      const dLat = r / 111320;
      const dLng = r / (111320 * Math.cos(toRadians(site.lat)));
      bounds.extend([site.lat - dLat, site.lng - dLng]);
      bounds.extend([site.lat + dLat, site.lng + dLng]);
    }
    map.fitBounds(bounds, { padding: [20, 20] });
  }

  /* =====================================================================
   * 6. FILTERING
   * ===================================================================== */
  function visibleSites() {
    return state.siteId === "ALL" ? state.sites : state.sites.filter((s) => s.siteId === state.siteId);
  }

  /** Does this punch belong to the comparison layer(s) currently shown? */
  function inSelectedLayer(p) {
    return state.layerFilter === "BOTH" || (p.layer || "in_punch") === state.layerFilter;
  }

  /**
   * Punches for the selected site AND comparison layer, each annotated with
   * distance + status. Summary numbers and the CSV export use this list.
   */
  function evaluatedPunchesForSite() {
    const siteById = Object.fromEntries(state.sites.map((s) => [s.siteId, s]));
    return state.punches
      .filter((p) => (state.siteId === "ALL" || p.siteId === state.siteId) && inSelectedLayer(p))
      .map((p) => evaluatePunch(p, siteById));
  }

  /** Apply the All / Inside / Outside status filter. */
  function applyStatusFilter(evaluated) {
    if (state.statusFilter === "ALL") return evaluated;
    return evaluated.filter((p) => p.status === state.statusFilter);
  }

  /* =====================================================================
   * 7. HEATMAP INTENSITY
   * ===================================================================== */

  /**
   * Turn punches into [lat, lng, intensity] points for leaflet.heat.
   *
   * A heat map gets "hotter" where points overlap. Each point adds its
   * intensity (0 to 1). We give punches closer to the site center a slightly
   * higher weight, and far-away punches a lower one, so the core of activity
   * at the building glows brightest while lone outliers stay faint.
   *
   *   weight = 0.35 + 0.65 * (1 - min(distance / (2 * radius), 1))
   *   -> at the center:        1.00
   *   -> at the geofence edge: 0.675
   *   -> at 2x radius or more: 0.35
   */
  function heatIntensity(punch) {
    const ratio = Math.min(punch.distanceMeters / (2 * punch.radiusMeters), 1);
    return 0.35 + 0.65 * (1 - ratio);
  }

  function toHeatPoints(evaluated) {
    return evaluated.map((p) => [p.lat, p.lng, heatIntensity(p)]);
  }

  /* =====================================================================
   * 8. DRAWING
   * ===================================================================== */
  function drawGeofences() {
    geofenceLayer.clearLayers();
    siteLabelLayer.clearLayers();
    if (!state.showGeofence) return;

    for (const site of visibleSites()) {
      const r = radiusForSite(site);
      const c = centerForSite(site);

      // "Before" boundary: the site's original center and default radius, shown
      // faintly whenever the proposal differs from it.
      if (hasCustomCenter(site) || Math.abs(r - site.defaultRadiusMeters) > 0.01) {
        L.circle([site.lat, site.lng], {
          radius: site.defaultRadiusMeters,
          color: "#64748b",
          weight: 2,
          dashArray: "2 6",
          fill: false,
        })
          .bindTooltip(site.name + " · before: default " + site.defaultRadiusMeters + " m")
          .addTo(geofenceLayer);
      }

      L.circle([c.lat, c.lng], {
        radius: r,
        color: COLORS.geofence,
        weight: 2,
        dashArray: "6 6",
        fillColor: COLORS.geofence,
        fillOpacity: 0.06,
      })
        .bindTooltip(site.name + " · geofence " + formatRadius(r) + (hasCustomCenter(site) ? " · moved pin" : ""))
        .addTo(geofenceLayer);

      // Optional "just outside" band: a second ring 25 m beyond the geofence.
      if (state.showBand) {
        L.circle([c.lat, c.lng], {
          radius: r + BOUNDARY_BAND_METERS,
          color: COLORS.band,
          weight: 1.5,
          dashArray: "2 6",
          fill: false,
        }).addTo(geofenceLayer);
      }

      if (hasCustomCenter(site)) {
        // Original site center, small and grey, plus a line to the moved pin.
        L.circleMarker([site.lat, site.lng], { radius: 4, color: "#64748b", fillColor: "#94a3b8", fillOpacity: 1 })
          .bindTooltip(site.name + " · original center")
          .addTo(siteLabelLayer);
        L.polyline([[site.lat, site.lng], [c.lat, c.lng]], { color: "#7c3aed", weight: 2, dashArray: "4 4" }).addTo(siteLabelLayer);
      }

      L.circleMarker([c.lat, c.lng], {
        radius: 5,
        color: hasCustomCenter(site) ? "#7c3aed" : "#1e3a8a",
        fillColor: hasCustomCenter(site) ? "#7c3aed" : "#1e3a8a",
        fillOpacity: 1,
      })
        .bindTooltip(site.name, { permanent: true, direction: "top", className: "site-label", offset: [0, -6] })
        .addTo(siteLabelLayer);
    }
  }

  function markerColor(p) {
    if (p.verdict === "denied") return COLORS.denied;
    if (p.verdict === "clean") return COLORS.inside;
    if (p.verdict === "drift") return COLORS.band;
    if (p.verdict === "unknown") return COLORS.unknown;
    if (state.showBand && p.justOutside) return COLORS.band;
    return COLORS.outside;
  }

  function popupHtml(p) {
    const when = p.timestamp.replace("T", " ");
    return (
      "<strong>" + escapeHtml(p.punchId) + "</strong> · " + escapeHtml(p.type) + "<br>" +
      "Employee: " + escapeHtml(p.employeeId) + "<br>" +
      "Site: " + escapeHtml(p.siteName) + "<br>" +
      "Time: " + escapeHtml(when) + "<br>" +
      "Distance from center: " + p.distanceMeters.toFixed(1) + " m<br>" +
      "Geofence radius: " + p.radiusMeters + " m<br>" +
      "GPS accuracy: " + (p.accuracyMeters === null || p.accuracyMeters === undefined ? "unknown" : "±" + p.accuracyMeters + " m") + "<br>" +
      "Max GPS accuracy: " + state.maxAccuracy + " m<br>" +
      "Audit class: <strong>" + VERDICT_LABELS[p.verdict] + "</strong><br>" +
      "Layer: " + escapeHtml(LAYER_LABELS[p.layer] || LAYER_LABELS.in_punch) + "<br>" +
      "Status: <strong style='color:" + markerColor(p) + "'>" +
      (p.inside ? "Inside" : p.justOutside ? "Just outside" : "Outside") +
      "</strong>"
    );
  }

  function drawMarkers(evaluated) {
    markerLayer.clearLayers();
    if (!state.showMarkers) return;

    for (const p of evaluated) {
      L.circleMarker([p.lat, p.lng], {
        radius: 4,
        color: "#ffffff",
        weight: 1,
        fillColor: markerColor(p),
        fillOpacity: 0.85,
      })
        .bindPopup(popupHtml(p))
        .addTo(markerLayer);
    }
  }

  /**
   * Draw the heat. With Both selected, In Punches goes on heatLayer1 (chosen
   * palette) and Out Punches on heatLayer2 (its own palette). With one layer
   * selected, that layer goes on heatLayer1 in the chosen palette.
   */
  function drawHeat(evaluated) {
    if (!heatLayer1) return;
    if (!state.showHeat) {
      heatLayer1.setLatLngs([]);
      heatLayer2.setLatLngs([]);
      return;
    }
    if (state.layerFilter === "BOTH") {
      heatLayer1.setLatLngs(toHeatPoints(evaluated.filter((p) => (p.layer || "in_punch") === "in_punch")));
      heatLayer2.setLatLngs(toHeatPoints(evaluated.filter((p) => p.layer === "out_punch")));
    } else {
      heatLayer1.setLatLngs(toHeatPoints(evaluated));
      heatLayer2.setLatLngs([]);
    }
  }

  /** Push the current heat radius, opacity and palette into the heat layers. */
  function applyHeatStyle() {
    if (!heatLayer1) return;
    const blur = Math.round(state.heatRadius * 0.8);
    heatLayer1.setOptions({ radius: state.heatRadius, blur, gradient: PALETTES[state.palette] });
    heatLayer2.setOptions({ radius: state.heatRadius, blur, gradient: LAYER2_PALETTE });
    if (heatLayer1._canvas) heatLayer1._canvas.style.opacity = String(state.heatOpacity);
    if (heatLayer2._canvas) heatLayer2._canvas.style.opacity = String(state.heatOpacity);

    // Keep the legend swatch in sync with the chosen palette.
    const stops = Object.keys(PALETTES[state.palette])
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => PALETTES[state.palette][k]);
    document.getElementById("legendHeat1").style.background = "linear-gradient(90deg, " + stops.join(", ") + ")";

    setText("heatRadiusValue", state.heatRadius + " px");
    setText("heatOpacityValue", Math.round(state.heatOpacity * 100) + "%");
  }

  /* =====================================================================
   * 9. KPI STATS
   * ===================================================================== */

  /**
   * Summary numbers are always calculated for the SELECTED SITE(S), before the
   * All/Inside/Outside filter, so "Inside %" still makes sense when you are
   * only looking at outside punches on the map.
   */
  function computeStats(evaluatedForSite) {
    const total = evaluatedForSite.length;
    const inside = evaluatedForSite.filter((p) => p.inside).length;
    const outsideList = evaluatedForSite.filter((p) => !p.inside);
    const outside = outsideList.length;
    const band = evaluatedForSite.filter((p) => p.justOutside).length;

    // How far beyond the edge is each outside punch? (distance - radius)
    const beyond = outsideList.map((p) => p.distanceMeters - p.radiusMeters);
    const avgOutside = beyond.length ? beyond.reduce((sum, v) => sum + v, 0) / beyond.length : 0;

    let farthest = null;
    for (const p of outsideList) {
      if (!farthest || p.distanceMeters > farthest.distanceMeters) farthest = p;
    }

    return { total, inside, outside, band, avgOutside, farthest, list: evaluatedForSite };
  }

  function pct(part, whole) {
    return whole === 0 ? "0%" : ((part / whole) * 100).toFixed(1) + "%";
  }

  function updateKpis(stats) {
    setText("kpiTotal", stats.total.toLocaleString());
    setText("kpiInside", stats.inside.toLocaleString());
    setText("kpiInsidePct", pct(stats.inside, stats.total) + " of punches");
    setText("kpiOutside", stats.outside.toLocaleString());
    setText("kpiOutsidePct", pct(stats.outside, stats.total) + " of punches");
    setText("kpiBand", stats.band.toLocaleString());
    setText("kpiAvgOutside", stats.outside ? stats.avgOutside.toFixed(0) + " m past edge" : "–");
    setText(
      "kpiFarthest",
      stats.farthest ? stats.farthest.distanceMeters.toFixed(0) + " m (" + stats.farthest.punchId + ")" : "–"
    );
    const audit = accuracyBreakdown(stats.list);
    const shareW = (n) => (stats.total ? (n / stats.total) * 100 : 0) + "%";
    document.getElementById("barInside").style.width = shareW(audit.clean);
    document.getElementById("barDenied").style.width = shareW(audit.denied);
    document.getElementById("barDrift").style.width = shareW(audit.drift);
    document.getElementById("barConfirmed").style.width = shareW(audit.confirmed + audit.unknown);

    const radiusText =
      state.radiusOverride === null
        ? "each site's default radius"
        : "a " + state.radiusOverride + " m radius";
    setText(
      "summaryNote",
      "Checked against " + radiusText + ". Summary covers the selected site(s) and layer(s); the status filter only changes what is drawn."
    );
    setText("layerNote", "Showing " + LAYER_LABELS[state.layerFilter] + ".");
  }

  /* =====================================================================
   * 10. CSV EXPORT
   * ===================================================================== */

  /** Make one CSV cell safe: quote it if it contains a comma, quote or newline. */
  function csvCell(value) {
    const s = String(value);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function buildAnomaliesCsv(anomalies) {
    const header = [
      "punch_id", "employee_id", "site_id", "site_name", "timestamp", "punch_type",
      "latitude", "longitude", "gps_accuracy_m", "distance_from_center_m",
      "geofence_radius_m", "meters_outside", "just_outside_band", "layer", "audit_class", "max_gps_accuracy_m", "looks_inside_geofence",
    ];
    const rows = anomalies.map((p) => [
      p.punchId, p.employeeId, p.siteId, p.siteName, p.timestamp, p.type,
      p.lat, p.lng, p.accuracyMeters, p.distanceMeters.toFixed(1),
      p.radiusMeters, (p.distanceMeters - p.radiusMeters).toFixed(1), p.justOutside ? "yes" : "no",
      p.layer || "in_punch", VERDICT_LABELS[p.verdict] || "", state.maxAccuracy, p.inside ? "yes" : "no",
    ]);
    return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
  }

  function exportAnomaliesCsv() {
    const anomalies = evaluatedPunchesForSite()
      .filter(isBad)
      .sort((a, b) => b.distanceMeters - b.radiusMeters - (a.distanceMeters - a.radiusMeters));

    if (anomalies.length === 0) {
      showMessage("No bad punches for the current selection, so there is nothing to export.");
      return;
    }

    const csv = buildAnomaliesCsv(anomalies);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const sitePart = state.siteId === "ALL" ? "all-sites" : state.siteId.toLowerCase();
    const radiusPart = state.radiusOverride === null ? "default-radius" : state.radiusOverride + "m";

    const link = document.createElement("a");
    link.href = url;
    link.download = "geofence-anomalies-" + sitePart + "-" + radiusPart + "-SYNTHETIC.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  /* =====================================================================
   * 10b. SMART CSV IMPORT + COLUMN MAPPER (client-side only, v3)
   * =====================================================================
   * Flow:
   *   1. The user picks or drops a CSV. FileReader reads it locally.
   *   2. openMapper() parses it, auto-detects columns from common header
   *      names, and shows the Column Mapper with a 3-row preview.
   *   3. The user confirms or changes the dropdowns and clicks Import Punches.
   *   4. importMapped() builds punches and sites, then re-renders.
   */

  /**
   * Minimal CSV reader: handles quoted cells, doubled quotes, commas inside
   * quotes, and Windows (\r\n) or Unix (\n) line endings.
   * Returns an array of rows, each row an array of strings.
   */
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; }
          else inQuotes = false;
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(cell); cell = "";
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); cell = "";
        rows.push(row); row = [];
      } else {
        cell += ch;
      }
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim() !== ""));
  }

  // Header names we recognize, checked case-insensitively. Spaces, dashes and
  // underscores are ignored, so "Punch Time", "punch-time" and "PUNCH_TIME" all match.
  const HEADER_ALIASES = {
    lat: ["lat", "latitude", "punchlat", "gpslat", "y"],
    lng: ["lng", "lon", "long", "longitude", "punchlng", "gpslng", "x"],
    site: ["siteid", "site", "location", "store", "facility"],
    timestamp: ["timestamp", "punchtime", "punchdtm", "datetime", "time"],
    layer: ["layer", "shift", "group", "period"],
    punchId: ["punchid", "id"],
    employeeId: ["employeeid", "employee", "empid"],
    type: ["type", "punchtype", "inout"],
    accuracy: ["accuracym", "gpsaccuracy", "accuracy", "horizaccuracy", "accuracymeters", "gpsaccuracym"],
  };

  const MAPPER_FIELDS = [
    { key: "lat", label: "Latitude", required: true },
    { key: "lng", label: "Longitude", required: true },
    { key: "site", label: "Site (optional)", required: false },
    { key: "timestamp", label: "Timestamp (optional)", required: false },
    { key: "layer", label: "In / Out punches (optional)", required: false },
    { key: "accuracy", label: "GPS accuracy, m (optional)", required: false },
  ];

  function normalizeHeader(h) {
    return String(h).replace(/^\ufeff/, "").trim().toLowerCase().replace(/[\s_\-]+/g, "");
  }

  /** Guess which column holds each field. Returns { lat: index or -1, ... }. */
  function detectColumns(header) {
    const norm = header.map(normalizeHeader);
    const used = new Set();
    const found = {};
    for (const key of Object.keys(HEADER_ALIASES)) {
      let idx = -1;
      for (const alias of HEADER_ALIASES[key]) {
        const i = norm.indexOf(alias);
        if (i !== -1 && !used.has(i)) { idx = i; break; }
      }
      if (idx !== -1) used.add(idx);
      found[key] = idx;
    }
    return found;
  }

  // The CSV currently open in the mapper.
  let pendingCsv = null; // { name, header, rows }

  function setDataNote(text) {
    setText("dataSourceNote", text);
  }

  function handleCsvFile(file) {
    if (!file) return;
    // FileReader reads the file from the user's disk into memory. Nothing is sent anywhere.
    const reader = new FileReader();
    reader.onload = () => {
      try {
        openMapper(String(reader.result), file.name);
      } catch (err) {
        showMessage("Could not read that CSV: " + err.message);
      }
    };
    reader.onerror = () => showMessage("Could not read that file.");
    reader.readAsText(file);
  }

  /** Parse the file and show the Column Mapper, pre-filled with detected columns. */
  function openMapper(text, fileName) {
    const rows = parseCsv(text);
    if (rows.length < 2) throw new Error("The CSV needs a header row and at least one data row.");
    const header = rows[0].map((h) => h.trim());
    pendingCsv = { name: fileName, header, rows: rows.slice(1) };

    const detected = detectColumns(header);
    const box = document.getElementById("mapperFields");
    box.innerHTML = "";
    for (const field of MAPPER_FIELDS) {
      const label = document.createElement("label");
      label.className = "mapper-field";
      const span = document.createElement("span");
      span.textContent = field.label;
      const select = document.createElement("select");
      select.id = "map_" + field.key;
      const none = document.createElement("option");
      none.value = "-1";
      none.textContent = field.required ? "— choose a column —" : "— none —";
      select.appendChild(none);
      header.forEach((h, i) => {
        const opt = document.createElement("option");
        opt.value = String(i);
        opt.textContent = h || "(column " + (i + 1) + ")";
        select.appendChild(opt);
      });
      select.value = String(detected[field.key]);
      select.addEventListener("change", updateMapperStatus);
      label.appendChild(span);
      label.appendChild(select);
      box.appendChild(label);
    }

    // 3-row preview
    const preview = document.getElementById("mapperPreview");
    let html = "<table><thead><tr>" + header.map((h) => "<th>" + escapeHtml(h) + "</th>").join("") + "</tr></thead><tbody>";
    for (const r of pendingCsv.rows.slice(0, 3)) {
      html += "<tr>" + header.map((_, i) => "<td>" + escapeHtml(r[i] === undefined ? "" : r[i]) + "</td>").join("") + "</tr>";
    }
    preview.innerHTML = html + "</tbody></table>";

    setText("mapperFile", fileName + " · " + pendingCsv.rows.length + " rows · " + header.length + " columns");
    document.getElementById("mapperPanel").hidden = false;
    updateMapperStatus();
    document.getElementById("mapperPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function mapperChoice(key) {
    const el = document.getElementById("map_" + key);
    return el ? Number(el.value) : -1;
  }

  function updateMapperStatus() {
    const ok = mapperChoice("lat") !== -1 && mapperChoice("lng") !== -1;
    document.getElementById("importBtn").disabled = !ok;
    const siteMissing = mapperChoice("site") === -1;
    setText(
      "mapperStatus",
      !ok
        ? "Pick the Latitude and Longitude columns to continue."
        : siteMissing
          ? "No site column: the center of all uploaded points will be used as the site."
          : "Ready. Check the choices, then click Import Punches."
    );
  }

  function closeMapper() {
    document.getElementById("mapperPanel").hidden = true;
    document.getElementById("csvUpload").value = "";
    pendingCsv = null;
  }

  /** Accept a few spellings for the layer column. Unknown labels are mapped later. */
  /** GPS accuracy in meters, or null when missing / not a positive number. */
  function parseAccuracy(text) {
    const v = Number(String(text || "").replace(/[^0-9.\-]/g, ""));
    return String(text || "").trim() !== "" && Number.isFinite(v) && v > 0 ? v : null;
  }

  /**
   * Bad-Punch Audit Classification (enterprise WFM style):
   *   denied    = accuracy_m > maxAccuracy (fails the GPS accuracy gate, even if the
   *               reported position looks inside the geofence)
   *   clean     = distance <= radius AND (accuracy_m <= maxAccuracy or missing)
   *   drift     = distance > radius AND accuracy_m <= maxAccuracy AND past edge <= accuracy_m
   *               ("Outside — Within Accuracy Margin (GPS Drift)")
   *   confirmed = distance > radius AND past edge > accuracy_m ("Confirmed Outside")
   *   unknown   = distance > radius AND no GPS accuracy available
   */
  function auditClass(p, maxAccuracy) {
    const known = !(p.accuracyMeters === null || p.accuracyMeters === undefined);
    if (known && p.accuracyMeters > maxAccuracy) return "denied";
    if (p.inside) return "clean";
    if (!known) return "unknown";
    return p.distanceMeters - p.radiusMeters <= p.accuracyMeters ? "drift" : "confirmed";
  }

  const VERDICT_LABELS = {
    clean: "Clean Inside",
    denied: "Denied — Poor GPS Accuracy",
    drift: "Outside — Within Accuracy Margin (GPS Drift)",
    confirmed: "Confirmed Outside",
    unknown: "Unknown Accuracy",
  };
  const isBad = (p) => p.verdict !== "clean";
  const DEFAULT_MAX_ACCURACY = 75;

  function normalizeLayer(value) {
    const v = String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (["", "in", "in_punch", "inpunch", "clock_in", "clockin", "punch_in", "punchin", "baseline", "1", "layer_1", "layer1", "before"].includes(v)) return "in_punch";
    if (["out", "out_punch", "outpunch", "clock_out", "clockout", "punch_out", "punchout", "post_fix", "postfix", "2", "layer_2", "layer2", "after"].includes(v)) return "out_punch";
    return undefined; // custom label, e.g. "Shift A"
  }

  function slugId(name, n) {
    return "UP-" + (String(name).toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || String(n));
  }

  /**
   * Build punches from the pending CSV using the mapper choices.
   * Sites: known demo sites (SITE-A/B/C or their names) keep their centers.
   * Any other site name becomes a new site centered on the average (centroid)
   * of its punches. With no site column, all punches share one centroid site.
   */
  function importMapped() {
    if (!pendingCsv) return;
    const cols = {};
    for (const f of MAPPER_FIELDS) cols[f.key] = mapperChoice(f.key);
    const detected = detectColumns(pendingCsv.header);
    detected.accuracy = cols.accuracy;
    if (cols.lat === -1 || cols.lng === -1) return;

    const known = syntheticData ? syntheticData.sites : state.sites;
    const knownByKey = {};
    for (const s of known) {
      knownByKey[s.siteId.toUpperCase()] = s;
      knownByKey[s.name.toUpperCase()] = s;
    }

    const raw = [];
    let skipped = 0;
    for (const cells of pendingCsv.rows) {
      const get = (i) => (i === -1 || i === undefined || cells[i] === undefined ? "" : cells[i].trim());
      const latText = get(cols.lat), lngText = get(cols.lng);
      const lat = Number(latText), lng = Number(lngText);
      const ok = latText !== "" && lngText !== "" && Number.isFinite(lat) && Number.isFinite(lng) &&
        Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
      if (!ok) { skipped++; continue; }
      raw.push({
        lat, lng,
        siteLabel: cols.site === -1 ? "" : get(cols.site),
        timestamp: get(cols.timestamp),
        layerRaw: get(cols.layer),
        punchId: get(detected.punchId),
        employeeId: get(detected.employeeId),
        type: get(detected.type).toUpperCase(),
        accuracy: parseAccuracy(get(detected.accuracy)),
      });
    }
    if (raw.length === 0) {
      setText("mapperStatus", "No usable rows: check that the Latitude and Longitude columns hold decimal degrees.");
      return;
    }

    // Layers: known spellings map directly. Other labels: the first two distinct
    // labels (in file order) become In Punches and Out Punches.
    const customLabels = [];
    for (const r of raw) {
      if (normalizeLayer(r.layerRaw) === undefined && !customLabels.includes(r.layerRaw)) customLabels.push(r.layerRaw);
    }

    // Sites
    const sitesById = {};
    const groups = {}; // siteId -> [{lat,lng}]
    for (const r of raw) {
      let site;
      const key = r.siteLabel.toUpperCase();
      if (cols.site !== -1 && knownByKey[key]) {
        site = knownByKey[key];
      } else {
        const label = cols.site === -1 || r.siteLabel === "" ? "Uploaded punches" : r.siteLabel;
        const id = cols.site === -1 || r.siteLabel === "" ? "UPLOADED" : slugId(label, 0);
        site = sitesById[id] || { siteId: id, name: label, kind: "Uploaded site", lat: 0, lng: 0, defaultRadiusMeters: 150, custom: true };
      }
      sitesById[site.siteId] = site;
      r.siteId = site.siteId;
      (groups[site.siteId] = groups[site.siteId] || []).push(r);
    }
    const sites = Object.values(sitesById).map((s) => {
      if (!s.custom) return s;
      const pts = groups[s.siteId];
      const lat = pts.reduce((sum, p) => sum + p.lat, 0) / pts.length;
      const lng = pts.reduce((sum, p) => sum + p.lng, 0) / pts.length;
      return Object.assign({}, s, { lat, lng });
    });

    const punches = raw.map((r, i) => {
      let layer = normalizeLayer(r.layerRaw);
      if (layer === undefined && cols.layer === -1 && (r.type === "IN" || r.type === "OUT")) layer = r.type === "IN" ? "in_punch" : "out_punch";
      if (layer === undefined) layer = customLabels.indexOf(r.layerRaw) <= 0 ? "in_punch" : "out_punch";
      return {
        punchId: r.punchId || "U-" + String(i + 1).padStart(4, "0"),
        employeeId: r.employeeId || "(uploaded)",
        siteId: r.siteId,
        timestamp: r.timestamp,
        type: r.type === "IN" || r.type === "OUT" ? r.type : "–",
        lat: r.lat,
        lng: r.lng,
        accuracyMeters: r.accuracy, // number, or null when unknown
        simulatedBehavior: "uploaded",
        layer,
      };
    });

    state.sites = sites;
    state.punches = punches;
    state.siteId = "ALL";
    state.dataSource = "upload";
    state.centers = {};
    rebuildSiteSelect();
    document.getElementById("resetDataBtn").disabled = false;
    const customCount = sites.filter((s) => s.custom).length;
    setDataNote(
      "Showing " + punches.length + " punches from " + pendingCsv.name +
      (skipped ? " (" + skipped + " row(s) skipped)" : "") +
      (customCount ? ". " + customCount + " site(s) centered on the average of their punches" : "") +
      ". Read locally only."
    );
    closeMapper();
    updateRadiusLabel();
    render();
    fitMapToSelection();
  }

  function rebuildSiteSelect() {
    const select = document.getElementById("siteSelect");
    select.innerHTML = "";
    const all = document.createElement("option");
    all.value = "ALL";
    all.textContent = state.dataSource === "upload" ? "All sites in file" : "All fictional sites";
    select.appendChild(all);
    for (const site of state.sites) {
      const opt = document.createElement("option");
      opt.value = site.siteId;
      opt.textContent = site.name + " (" + site.kind.replace("Fictional ", "") + ")";
      select.appendChild(opt);
    }
    select.value = state.siteId;
  }

  function resetToSyntheticData() {
    if (!syntheticData) return;
    state.sites = syntheticData.sites;
    state.punches = syntheticData.punches;
    state.centers = {};
    state.siteId = "ALL";
    state.dataSource = "synthetic";
    rebuildSiteSelect();
    closeMapper();
    document.getElementById("resetDataBtn").disabled = true;
    setDataNote("Showing the synthetic demo data.");
    updateRadiusLabel();
    render();
    fitMapToSelection();
  }

  /** Download a 12-row synthetic CSV template so users can see the format. */
  function buildSampleCsv() {
    const header = ["lat", "lng", "site_id", "timestamp", "layer", "accuracy_m"];
    const rows = [
      [39.868612, -86.144077, "SITE-A", "2026-03-02T07:58:12", "in_punch", 12],
      [39.868455, -86.144390, "SITE-A", "2026-03-02T08:01:45", "in_punch", 8],
      [39.870102, -86.144512, "SITE-A", "2026-03-02T08:03:20", "in_punch", 96],
      [39.868701, -86.143866, "SITE-A", "2026-03-02T16:02:11", "out_punch", 10],
      [39.773244, -86.176201, "SITE-B", "2026-03-03T06:55:03", "in_punch", 15],
      [39.772118, -86.174980, "SITE-B", "2026-03-03T07:10:37", "in_punch", 30],
      [39.773390, -86.176602, "SITE-B", "2026-03-03T14:48:59", "out_punch", 9],
      [39.773005, -86.176455, "SITE-B", "2026-03-03T15:01:22", "out_punch", 18],
      [39.790311, -86.069722, "SITE-C", "2026-03-04T05:59:41", "in_punch", 22],
      [39.787902, -86.067310, "SITE-C", "2026-03-04T06:12:08", "in_punch", 142],
      [39.790144, -86.069955, "SITE-C", "2026-03-04T17:30:15", "out_punch", 11],
      [39.790402, -86.069501, "SITE-C", "2026-03-04T17:45:50", "out_punch", 27],
    ];
    return [header, ...rows].map((r) => r.join(",")).join("\r\n") + "\r\n";
  }

  function downloadSampleCsv() {
    downloadTextFile(buildSampleCsv(), "sample-geo-punches-SYNTHETIC.csv", "text/csv;charset=utf-8");
  }

  function downloadTextFile(text, filename, mime) {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /* =====================================================================
   * 10c. SIMPLE PLOT VIEW (v3) — a coordinate plot with no map tiles
   * ===================================================================== */
  const SVG_NS = "http://www.w3.org/2000/svg";

  function svgEl(name, attrs, text) {
    const el = document.createElementNS(SVG_NS, name);
    for (const k of Object.keys(attrs || {})) el.setAttribute(k, String(attrs[k]));
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function heatColorFor(palette, v) {
    const stops = Object.keys(palette).map(Number).sort((a, b) => a - b);
    let chosen = palette[stops[0]];
    for (const s of stops) if (v >= s) chosen = palette[s];
    return chosen;
  }

  /** Draw one site's plot into a square SVG: meter rings, geofence, heat, dots. */
  function buildPlotSvg(site, punches, size) {
    const radius = radiusForSite(site);
    const center = centerForSite(site);
    const moved = hasCustomCenter(site);
    const cosLat = Math.cos(toRadians(site.lat));
    const pts = punches.map((p) => ({
      p,
      e: (p.lng - site.lng) * 111320 * cosLat,
      n: (p.lat - site.lat) * 111320,
    }));
    const ce = (center.lng - site.lng) * 111320 * cosLat;
    const cn = (center.lat - site.lat) * 111320;
    let extent = Math.max(radius * 1.3, site.defaultRadiusMeters * 1.3, Math.abs(ce) + radius * 1.2, Math.abs(cn) + radius * 1.2);
    for (const q of pts) extent = Math.max(extent, Math.abs(q.e) * 1.08, Math.abs(q.n) * 1.08);
    const half = size / 2;
    const scale = (half - 24) / extent;
    const X = (e) => half + e * scale;
    const Y = (n) => half - n * scale;

    const svg = svgEl("svg", { viewBox: "0 0 " + size + " " + size, class: "plot-svg", role: "img", "aria-label": "Coordinate plot for " + site.name });

    // meter rings
    const step = extent > 1400 ? 250 : extent > 700 ? 100 : 50;
    for (let m = step; m < extent; m += step) {
      svg.appendChild(svgEl("circle", { cx: half, cy: half, r: m * scale, class: "plot-ring" }));
      svg.appendChild(svgEl("text", { x: half + 4, y: half - m * scale - 3, class: "plot-text" }, m + " m"));
    }
    svg.appendChild(svgEl("line", { x1: half, y1: 0, x2: half, y2: size, class: "plot-ring" }));
    svg.appendChild(svgEl("line", { x1: 0, y1: half, x2: size, y2: half, class: "plot-ring" }));

    // heat: density grid with a reach based on the heat radius slider
    if (state.showHeat) {
      const groups = state.layerFilter === "BOTH"
        ? [
            { list: pts.filter((q) => (q.p.layer || "in_punch") === "in_punch"), palette: PALETTES[state.palette] },
            { list: pts.filter((q) => q.p.layer === "out_punch"), palette: LAYER2_PALETTE },
          ]
        : [{ list: pts, palette: PALETTES[state.palette] }];
      const G = 60;
      const cell = size / G;
      const reach = Math.max(1, Math.round((state.heatRadius / 22) * 2.2));
      for (const g of groups) {
        const grid = new Array(G * G).fill(0);
        for (const q of g.list) {
          const gx = Math.floor(X(q.e) / cell), gy = Math.floor(Y(q.n) / cell);
          const w = heatIntensity(q.p);
          for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
            const nx = gx + dx, ny = gy + dy;
            if (nx < 0 || ny < 0 || nx >= G || ny >= G) continue;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > reach) continue;
            grid[ny * G + nx] += w * (1 - dist / (reach + 0.5));
          }
        }
        const max = Math.max(1, ...grid);
        for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
          const v = grid[y * G + x] / max;
          if (v <= 0.03) continue;
          svg.appendChild(svgEl("rect", {
            x: x * cell, y: y * cell, width: cell + 0.5, height: cell + 0.5,
            fill: heatColorFor(g.palette, v), opacity: (state.heatOpacity * (0.2 + 0.8 * v)).toFixed(3),
          }));
        }
      }
    }

    // "before" boundary, then the proposed geofence + just-outside band
    if (state.showGeofence) {
      if (moved || Math.abs(radius - site.defaultRadiusMeters) > 0.01) {
        svg.appendChild(svgEl("circle", { cx: half, cy: half, r: site.defaultRadiusMeters * scale, fill: "none", stroke: "#64748b", "stroke-width": 2, "stroke-dasharray": "2 6" }));
      }
      if (state.showBand) {
        svg.appendChild(svgEl("circle", { cx: X(ce), cy: Y(cn), r: (radius + BOUNDARY_BAND_METERS) * scale, fill: "none", stroke: COLORS.band, "stroke-width": 1.5, "stroke-dasharray": "2 6" }));
      }
      svg.appendChild(svgEl("circle", { cx: X(ce), cy: Y(cn), r: radius * scale, fill: COLORS.geofence, "fill-opacity": 0.06, stroke: COLORS.geofence, "stroke-width": 2.5, "stroke-dasharray": "7 6" }));
    }

    // dots with a native tooltip
    if (state.showMarkers) {
      for (const q of pts) {
        const dot = svgEl("circle", { cx: X(q.e), cy: Y(q.n), r: 4, fill: markerColor(q.p), "fill-opacity": 0.85, stroke: "#ffffff", "stroke-width": 1 });
        dot.appendChild(svgEl("title", {}, q.p.punchId + " · " + q.p.distanceMeters.toFixed(1) + " m · " +
          VERDICT_LABELS[q.p.verdict] + " · accuracy " + (q.p.accuracyMeters === null || q.p.accuracyMeters === undefined ? "unknown" : "±" + q.p.accuracyMeters + " m") + (q.p.timestamp ? " · " + q.p.timestamp.replace("T", " ") : "")));
        svg.appendChild(dot);
      }
    }

    if (moved) {
      svg.appendChild(svgEl("line", { x1: half, y1: half, x2: X(ce), y2: Y(cn), stroke: "#7c3aed", "stroke-width": 2, "stroke-dasharray": "4 4" }));
      svg.appendChild(svgEl("circle", { cx: half, cy: half, r: 4, fill: "#94a3b8", stroke: "#64748b", "stroke-width": 1 }));
    }
    svg.appendChild(svgEl("circle", { cx: X(ce), cy: Y(cn), r: 5, fill: moved ? "#7c3aed" : "#1e3a8a", stroke: "#ffffff", "stroke-width": 2 }));
    svg.appendChild(svgEl("text", { x: half, y: 20, "text-anchor": "middle", class: "plot-title" }, site.name + " · geofence " + formatRadius(radius) + (moved ? " · moved pin" : "")));
    svg.dataset.siteId = site.siteId;
    svg.dataset.half = String(half);
    svg.dataset.scale = String(scale);
    svg.dataset.cosLat = String(cosLat);
    svg.dataset.siteLat = String(site.lat);
    svg.dataset.siteLng = String(site.lng);
    if (state.placeMode) svg.classList.add("placing");
    svg.appendChild(svgEl("text", { x: size - 18, y: 22, "text-anchor": "middle", class: "plot-text" }, "N ↑"));
    return svg;
  }

  /** Turn a click on a plot SVG into lat/lng and move that site's geofence. */
  function handlePlotClick(e) {
    if (!state.placeMode) return;
    const svg = e.target.closest ? e.target.closest("svg.plot-svg") : null;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const size = 600; // viewBox size
    const px = ((e.clientX - rect.left) / rect.width) * size;
    const py = ((e.clientY - rect.top) / rect.height) * size;
    const half = Number(svg.dataset.half), scale = Number(svg.dataset.scale);
    const east = (px - half) / scale, north = (half - py) / scale;
    const lat = Number(svg.dataset.siteLat) + north / 111320;
    const lng = Number(svg.dataset.siteLng) + east / (111320 * Number(svg.dataset.cosLat));
    moveGeofence(svg.dataset.siteId, lat, lng);
  }

  /** Move a site's proposed geofence center. */
  function moveGeofence(siteId, lat, lng) {
    state.centers[siteId] = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
    updatePlacementPanel();
    render();
  }

  /** Which site does a typed/clicked placement apply to? */
  function placementSite() {
    const sites = visibleSites();
    if (sites.length === 1) return sites[0];
    const id = document.getElementById("placeSiteSelect").value;
    return sites.find((s) => s.siteId === id) || sites[0] || null;
  }

  function drawSimplePlot(evaluated) {
    const host = document.getElementById("simplePlot");
    host.innerHTML = "";
    const sites = visibleSites();
    host.classList.toggle("multi", sites.length > 1);
    for (const site of sites) {
      host.appendChild(buildPlotSvg(site, evaluated.filter((p) => p.siteId === site.siteId), 600));
    }
  }

  /** Switch between Satellite, Street and Simple Plot. */
  function setView(name) {
    const view = name === "street" || name === "plot" ? name : "satellite";
    state.basemap = view;
    const plot = view === "plot";
    document.getElementById("map").hidden = plot;
    document.getElementById("simplePlot").hidden = !plot;
    if (!plot && map) {
      setBasemap(view);
      map.invalidateSize();
      fitMapToSelection();
    }
    render();
  }

  /* =====================================================================
   * 10d. CUSTOM GEOFENCE PLACEMENT + BEFORE vs PROPOSED (v3)
   * ===================================================================== */

  /** Compare the "before" boundary (original center + default radius) with the proposal. */
  function computeWhatIf() {
    const siteById = Object.fromEntries(state.sites.map((s) => [s.siteId, s]));
    const punches = state.punches.filter(
      (p) => (state.siteId === "ALL" || p.siteId === state.siteId) && inSelectedLayer(p) && siteById[p.siteId]
    );
    let before = 0, proposed = 0, gained = 0, lost = 0;
    for (const p of punches) {
      const site = siteById[p.siteId];
      const dBefore = haversineMeters(p, site);
      const wasOk = auditClass({ inside: dBefore <= site.defaultRadiusMeters, accuracyMeters: p.accuracyMeters,
        distanceMeters: dBefore, radiusMeters: site.defaultRadiusMeters }, DEFAULT_MAX_ACCURACY) === "clean";
      const dNow = haversineMeters(p, centerForSite(site));
      const rNow = radiusForSite(site);
      const isOk = auditClass({ inside: dNow <= rNow, accuracyMeters: p.accuracyMeters, distanceMeters: dNow, radiusMeters: rNow }, state.maxAccuracy) === "clean";
      if (wasOk) before++;
      if (isOk) proposed++;
      if (!wasOk && isOk) gained++;
      if (wasOk && !isOk) lost++;
    }
    return { total: punches.length, before, proposed, gained, lost, delta: proposed - before };
  }

  function signed(n) {
    return (n > 0 ? "+" : n < 0 ? "\u2212" : "") + Math.abs(n);
  }

  function updateWhatIf() {
    const w = computeWhatIf();
    setText("wiBefore", w.before + " of " + w.total + " accepted");
    setText("wiProposed", w.proposed + " of " + w.total + " accepted");
    setText("wiDelta", signed(w.delta) + " punch" + (Math.abs(w.delta) === 1 ? "" : "es") + " accepted" +
      " · " + (w.total - w.proposed) + " bad/denied now");
    setText("wiDetail", w.gained + " newly accepted · " + w.lost + " newly bad/denied. Before = each site's original center, default radius and the " +
      DEFAULT_MAX_ACCURACY + " m accuracy threshold; proposed = current pin, radius and " + state.maxAccuracy + " m threshold. Accepted = Clean Inside.");
  }

  /** Refresh the placement panel: site picker, coordinate boxes, pin status. */
  function updatePlacementPanel() {
    const sel = document.getElementById("placeSiteSelect");
    const sites = visibleSites();
    const previous = sel.value;
    sel.innerHTML = "";
    for (const site of sites) {
      const opt = document.createElement("option");
      opt.value = site.siteId;
      opt.textContent = site.name;
      sel.appendChild(opt);
    }
    if (sites.some((s) => s.siteId === previous)) sel.value = previous;
    document.getElementById("placeSiteRow").hidden = sites.length <= 1;

    const site = placementSite();
    if (site) {
      const c = centerForSite(site);
      const latBox = document.getElementById("pinLat");
      const lngBox = document.getElementById("pinLng");
      if (document.activeElement !== latBox) latBox.value = c.lat.toFixed(6);
      if (document.activeElement !== lngBox) lngBox.value = c.lng.toFixed(6);
      const movedSites = visibleSites().filter(hasCustomCenter);
      setText(
        "pinStatus",
        movedSites.length
          ? "Moved pin on: " + movedSites.map((s) => s.name + " (" + Math.round(haversineMeters(s, centerForSite(s))) + " m from original)").join(", ")
          : "Pin is at the site's original center."
      );
    }
    document.getElementById("placeModeBtn").setAttribute("aria-pressed", state.placeMode ? "true" : "false");
    document.getElementById("placeModeBtn").textContent = state.placeMode ? "Click map to move geofence: ON" : "Click map to move geofence: OFF";
    document.getElementById("map").classList.toggle("placing", state.placeMode);
  }

  function applyTypedPin() {
    const site = placementSite();
    if (!site) return;
    const lat = Number(document.getElementById("pinLat").value);
    const lng = Number(document.getElementById("pinLng").value);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 ||
        document.getElementById("pinLat").value.trim() === "" || document.getElementById("pinLng").value.trim() === "") {
      showMessage("Enter a valid latitude (-90 to 90) and longitude (-180 to 180).");
      return;
    }
    moveGeofence(site.siteId, lat, lng);
  }

  function resetPins() {
    for (const site of visibleSites()) delete state.centers[site.siteId];
    updatePlacementPanel();
    render();
  }

  /** Set the radius override from a value typed in the current unit. */
  function setRadiusMeters(m) {
    const clamped = Math.min(500, Math.max(50, m));
    state.radiusOverride = Math.round(clamped * 10) / 10;
    updateRadiusLabel();
    render();
  }

  /** Max GPS Accuracy Threshold slider + number box, shown in the current unit. */
  function updateAccuracyControls() {
    const slider = document.getElementById("accSlider");
    const box = document.getElementById("accNumber");
    if (!slider || !box) return;
    if (state.unit === "ft") {
      slider.min = "33"; slider.max = "656"; slider.step = "1";
      box.min = "33"; box.max = "656"; box.step = "1";
    } else {
      slider.min = "10"; slider.max = "200"; slider.step = "5";
      box.min = "10"; box.max = "200"; box.step = "1";
    }
    const shown = String(Math.round(metersToUnit(state.maxAccuracy)));
    slider.value = shown;
    if (document.activeElement !== box) box.value = shown;
    setText("accUnitLabel", state.unit);
    setText("accThresholdValue", formatRadius(state.maxAccuracy) + (state.unit === "ft" ? " (" + state.maxAccuracy + " m)" : ""));
  }

  function setMaxAccuracy(m) {
    state.maxAccuracy = Math.round(Math.min(200, Math.max(10, m)) * 10) / 10;
    render();
  }

  function updateUnitControls() {
    const slider = document.getElementById("radiusSlider");
    const box = document.getElementById("radiusNumber");
    if (state.unit === "ft") {
      slider.min = "164"; slider.max = "1640"; slider.step = "1";
      box.min = "164"; box.max = "1640"; box.step = "1";
    } else {
      slider.min = "50"; slider.max = "500"; slider.step = "10";
      box.min = "50"; box.max = "500"; box.step = "1";
    }
    document.querySelectorAll('input[name="unit"]').forEach((r) => { r.checked = r.value === state.unit; });
    setText("radiusUnitLabel", state.unit);
    updateRadiusLabel();
  }

  /* =====================================================================
   * 10e. OUTSIDE-PUNCH ACCURACY ANALYZER (v3)
   * ===================================================================== */
  function accuracyBreakdown(forSite) {
    const outside = forSite.filter((p) => !p.inside);
    const inside = forSite.filter((p) => p.inside);
    const count = (v) => forSite.filter((p) => p.verdict === v).length;
    const avg = (list) => {
      const known = list.filter((p) => p.accuracyMeters !== null && p.accuracyMeters !== undefined);
      return known.length ? known.reduce((sum, p) => sum + p.accuracyMeters, 0) / known.length : null;
    };
    return {
      total: forSite.length,
      clean: count("clean"),
      denied: count("denied"),
      deniedInside: forSite.filter((p) => p.verdict === "denied" && p.inside).length,
      bad: forSite.filter(isBad).length,
      outside: outside.length,
      drift: count("drift"),
      confirmed: count("confirmed"),
      unknown: count("unknown"),
      avgOutside: avg(outside),
      avgInside: avg(inside),
    };
  }

  const fmtAcc = (v) => (v === null ? "–" : "±" + v.toFixed(1) + " m");
  const share = (n, total) => (total ? ((n / total) * 100).toFixed(1) + "%" : "0%");

  function updateAccuracyPanel(forSite) {
    const b = accuracyBreakdown(forSite);
    const ofBad = (n) => n + " (" + share(n, b.bad) + " of bad)";
    setText("accClean", b.clean + " (" + share(b.clean, b.total) + ")");
    setText("accBad", b.bad + " (" + share(b.bad, b.total) + ")");
    setText("accDenied", ofBad(b.denied));
    setText("accDeniedNote", b.denied ? b.deniedInside + " of them look inside the geofence" : "accuracy above " + state.maxAccuracy + " m");
    setText("accOutside", String(b.outside));
    setText("accDrift", ofBad(b.drift));
    setText("accConfirmed", ofBad(b.confirmed));
    setText("accUnknown", ofBad(b.unknown));
    setText("accThresholdNote", "Max GPS Accuracy Threshold: " + formatRadius(state.maxAccuracy) +
      (state.unit === "ft" ? " (" + state.maxAccuracy + " m)" : "") + ". Bad punches = everything except Clean Inside.");
    setText("accAvgOutside", fmtAcc(b.avgOutside));
    setText("accAvgInside", fmtAcc(b.avgInside));
    document.getElementById("accUnknownRow").hidden = b.unknown === 0;

    const rows = forSite
      .filter((p) => isBad(p) && (state.verdictFilter === "ALL" || p.verdict === state.verdictFilter))
      .sort((a, c) => (c.distanceMeters - c.radiusMeters) - (a.distanceMeters - a.radiusMeters));
    const body = document.getElementById("anomalyBody");
    body.innerHTML = "";
    const limit = state.showAllAnomalies ? rows.length : 15;
    for (const p of rows.slice(0, limit)) {
      const tr = document.createElement("tr");
      const cells = [
        p.punchId, p.siteName, (p.timestamp || "").replace("T", " "),
        p.distanceMeters.toFixed(1), (p.distanceMeters - p.radiusMeters).toFixed(1),
        p.accuracyMeters === null || p.accuracyMeters === undefined ? "–" : "±" + p.accuracyMeters,
      ];
      for (const c of cells) {
        const td = document.createElement("td");
        td.textContent = c;
        tr.appendChild(td);
      }
      const td = document.createElement("td");
      const tag = document.createElement("span");
      tag.className = "verdict verdict-" + p.verdict;
      tag.textContent = VERDICT_LABELS[p.verdict];
      td.appendChild(tag);
      tr.appendChild(td);
      body.appendChild(tr);
    }
    if (rows.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 7;
      td.textContent = forSite.some(isBad) ? "No bad punches match this filter." : "No bad punches for the current geofence and accuracy threshold.";
      tr.appendChild(td);
      body.appendChild(tr);
    }
    const more = document.getElementById("anomalyMoreBtn");
    more.hidden = rows.length <= 15;
    more.textContent = state.showAllAnomalies ? "Show top 15" : "Show all " + rows.length;
    setText("anomalyCount", rows.length + " bad punch" + (rows.length === 1 ? "" : "es") + ", farthest past the edge first.");
  }

  /* =====================================================================
   * 11. CONTROLS
   * ===================================================================== */
  function populateSiteSelect() {
    rebuildSiteSelect();
  }

  function updateRadiusLabel() {
    const label = document.getElementById("radiusValue");
    const hint = document.getElementById("radiusHint");
    const slider = document.getElementById("radiusSlider");
    const box = document.getElementById("radiusNumber");
    if (state.radiusOverride === null) {
      const parts = visibleSites().map((s) => formatRadius(s.defaultRadiusMeters));
      label.textContent = "site defaults (" + parts.join(" / ") + ")";
      hint.textContent = "Move the slider or type a radius to apply one radius to every site.";
      const first = visibleSites()[0];
      if (first) {
        slider.value = String(Math.round(metersToUnit(first.defaultRadiusMeters)));
        if (document.activeElement !== box) box.value = String(Math.round(metersToUnit(first.defaultRadiusMeters)));
      }
    } else {
      label.textContent = formatRadius(state.radiusOverride) + (state.unit === "ft" ? " (" + Math.round(state.radiusOverride) + " m)" : "");
      hint.textContent = "Drag or type to see how the inside/outside counts change.";
      slider.value = String(Math.round(metersToUnit(state.radiusOverride)));
      if (document.activeElement !== box) box.value = String(Math.round(metersToUnit(state.radiusOverride)));
    }
  }

  function wireControls() {
    const slider = document.getElementById("radiusSlider");

    document.getElementById("siteSelect").addEventListener("change", (e) => {
      state.siteId = e.target.value;
      updateRadiusLabel();
      render();
      fitMapToSelection();
    });

    slider.addEventListener("input", (e) => {
      setRadiusMeters(unitToMeters(Number(e.target.value)));
    });

    document.getElementById("radiusNumber").addEventListener("change", (e) => {
      const v = Number(e.target.value);
      if (e.target.value.trim() !== "" && Number.isFinite(v)) setRadiusMeters(unitToMeters(v));
      updateRadiusLabel();
    });

    document.querySelectorAll('input[name="unit"]').forEach((radio) => {
      radio.addEventListener("change", (e) => {
        state.unit = e.target.value === "ft" ? "ft" : "m";
        updateUnitControls();
        render();
      });
    });

    // placement controls
    document.getElementById("placeModeBtn").addEventListener("click", () => {
      state.placeMode = !state.placeMode;
      updatePlacementPanel();
    });
    document.getElementById("applyPinBtn").addEventListener("click", applyTypedPin);
    ["pinLat", "pinLng"].forEach((id) => document.getElementById(id).addEventListener("keydown", (e) => {
      if (e.key === "Enter") applyTypedPin();
    }));
    document.getElementById("resetPinBtn").addEventListener("click", resetPins);
    document.getElementById("placeSiteSelect").addEventListener("change", updatePlacementPanel);

    if (map) {
      map.on("click", (e) => {
        if (!state.placeMode) return;
        const site = placementSite();
        if (site) moveGeofence(site.siteId, e.latlng.lat, e.latlng.lng);
      });
    }
    document.getElementById("simplePlot").addEventListener("click", handlePlotClick);

    document.querySelectorAll('input[name="verdict"]').forEach((radio) => {
      radio.addEventListener("change", (e) => {
        state.verdictFilter = e.target.value;
        render();
      });
    });
    document.getElementById("anomalyMoreBtn").addEventListener("click", () => {
      state.showAllAnomalies = !state.showAllAnomalies;
      render();
    });

    document.getElementById("accSlider").addEventListener("input", (e) => {
      setMaxAccuracy(unitToMeters(Number(e.target.value)));
    });
    document.getElementById("accNumber").addEventListener("change", (e) => {
      const v = Number(e.target.value);
      if (e.target.value.trim() !== "" && Number.isFinite(v)) setMaxAccuracy(unitToMeters(v));
      updateAccuracyControls();
    });

    document.getElementById("resetRadiusBtn").addEventListener("click", () => {
      state.radiusOverride = null;
      updateRadiusLabel();
      render();
      fitMapToSelection();
    });

    document.querySelectorAll('input[name="status"]').forEach((radio) => {
      radio.addEventListener("change", (e) => {
        state.statusFilter = e.target.value;
        render();
      });
    });

    const layerToggles = {
      toggleHeat: "showHeat",
      toggleMarkers: "showMarkers",
      toggleGeofence: "showGeofence",
      toggleBand: "showBand",
    };
    for (const [id, key] of Object.entries(layerToggles)) {
      document.getElementById(id).addEventListener("change", (e) => {
        state[key] = e.target.checked;
        render();
      });
    }

    document.getElementById("exportBtn").addEventListener("click", exportAnomaliesCsv);

    // v2 controls
    document.querySelectorAll('input[name="basemap"]').forEach((radio) => {
      radio.addEventListener("change", (e) => setView(e.target.value));
    });

    document.querySelectorAll('input[name="layer"]').forEach((radio) => {
      radio.addEventListener("change", (e) => {
        state.layerFilter = e.target.value;
        render();
      });
    });

    document.getElementById("heatRadiusSlider").addEventListener("input", (e) => {
      state.heatRadius = Number(e.target.value);
      applyHeatStyle();
    });

    document.getElementById("heatOpacitySlider").addEventListener("input", (e) => {
      state.heatOpacity = Number(e.target.value) / 100;
      applyHeatStyle();
    });

    document.getElementById("paletteSelect").addEventListener("change", (e) => {
      state.palette = e.target.value;
      applyHeatStyle();
    });

    document.getElementById("csvUpload").addEventListener("change", (e) => {
      handleCsvFile(e.target.files && e.target.files[0]);
    });

    document.getElementById("resetDataBtn").addEventListener("click", resetToSyntheticData);

    // v3: mapper, sample download, drag and drop
    document.getElementById("importBtn").addEventListener("click", importMapped);
    document.getElementById("cancelImportBtn").addEventListener("click", closeMapper);
    document.getElementById("sampleCsvBtn").addEventListener("click", downloadSampleCsv);

    const drop = document.getElementById("dropZone");
    ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add("drag-over");
    }));
    ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.remove("drag-over");
    }));
    drop.addEventListener("drop", (e) => {
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleCsvFile(file);
    });
    // Dropping a file anywhere else should not navigate away from the app.
    ["dragover", "drop"].forEach((ev) => window.addEventListener(ev, (e) => e.preventDefault()));
  }

  /* =====================================================================
   * 12. RENDER (the "redraw everything" step)
   * ===================================================================== */
  function render() {
    const forSite = evaluatedPunchesForSite();     // respects site selection
    const drawn = applyStatusFilter(forSite);      // also respects status filter

    drawGeofences();
    drawMarkers(drawn);
    drawHeat(drawn);
    if (state.basemap === "plot") drawSimplePlot(drawn);
    updateWhatIf();
    updatePlacementPanel();
    updateAccuracyPanel(forSite);
    updateKpis(computeStats(forSite));

    document.getElementById("exportBtn").disabled = forSite.every((p) => !isBad(p));
    updateAccuracyControls();
  }

  /* =====================================================================
   * 13. SMALL UTILITIES
   * ===================================================================== */
  function setText(id, text) {
    document.getElementById(id).textContent = text;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[ch]);
  }

  let messageTimer = null;
  function showMessage(text) {
    const el = document.getElementById("mapMessage");
    el.textContent = text;
    el.hidden = false;
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => { el.hidden = true; }, 6000);
  }

  /* =====================================================================
   * 14. STARTUP
   * ===================================================================== */
  async function main() {
    if (typeof L === "undefined") {
      showMessage("The Leaflet map library did not load. Check your internet connection.");
      return;
    }
    initMap();
    try {
      const data = await loadData();
      state.sites = data.sites;
      data.punches = data.punches.map((p) => {
        const l = normalizeLayer(p.layer);
        return Object.assign({}, p, { layer: l || (p.type === "OUT" ? "out_punch" : "in_punch") });
      });
      state.punches = data.punches;
      syntheticData = data;
    } catch (err) {
      console.error(err);
      showMessage(
        "Could not load the sample data. If you opened index.html directly, start a local server instead: run \"npx serve .\" or \"python3 -m http.server\" in this folder, then open http://localhost:8000."
      );
      map.setView([39.81, -86.13], 11);
      return;
    }
    populateSiteSelect();
    wireControls();
    updateRadiusLabel();
    applyHeatStyle();
    updateUnitControls();
    render();
    fitMapToSelection();

    // Expose a tiny read-only hook so automated checks can inspect results.
    window.PunchHeatmapDemo = {
      haversineMeters,
      heatIntensity,
      computeStats,
      buildAnomaliesCsv,
      parseCsv,
      detectColumns,
      buildSampleCsv,
      setBasemap,
      setView,
      getSites: () => state.sites.map((x) => Object.assign({}, x)),
      computeWhatIf,
      accuracyBreakdown,
      centerForSite,
      applyHeatStyle,
      getState: () => Object.assign({}, state),
      getEvaluated: () => evaluatedPunchesForSite(),
    };
  }

  document.addEventListener("DOMContentLoaded", main);
})();
