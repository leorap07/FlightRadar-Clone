const jumpTargets = [
  {
    label: "North Atlantic",
    note: "Transoceanic corridor",
    center: [48.5, -32],
    zoom: 4,
  },
  {
    label: "North America",
    note: "US + Canada lanes",
    center: [39.8, -98.5],
    zoom: 4,
  },
  {
    label: "Europe",
    note: "Dense short-haul web",
    center: [50.2, 10.1],
    zoom: 5,
  },
  {
    label: "East Asia",
    note: "Japan, Korea, China",
    center: [35.8, 127.7],
    zoom: 5,
  },
  {
    label: "Middle East",
    note: "Long-haul crossing",
    center: [25.4, 51.2],
    zoom: 5,
  },
  {
    label: "Oceania",
    note: "Australia + Tasman",
    center: [-27.8, 134.8],
    zoom: 4,
  },
];

const appState = {
  config: null,
  flights: [],
  filteredFlights: [],
  totalStates: 0,
  selectedIcao24: null,
  markers: new Map(),
  markerLayer: null,
  trackLayer: null,
  selectedTrack: null,
  refreshIntervalMs: 12000,
  refreshCountdown: 12,
  refreshTimerId: null,
  pollTimerId: null,
  searchTerm: "",
  lastFetchTime: null,
  tiltDegrees: 22,
};

const elements = {
  connectionLabel: document.querySelector("#connection-label"),
  locateButton: document.querySelector("#locate-button"),
  mapStage: document.querySelector(".map-stage"),
  mapStyleControls: document.querySelector("#map-style-controls"),
  jumpGrid: document.querySelector("#jump-grid"),
  flightList: document.querySelector("#flight-list"),
  flightListTitle: document.querySelector("#flight-list-title"),
  visibleCount: document.querySelector("#visible-count"),
  selectedTitle: document.querySelector("#selected-title"),
  selectedSubtitle: document.querySelector("#selected-subtitle"),
  selectedStats: document.querySelector("#selected-stats"),
  selectedBadge: document.querySelector("#selected-badge"),
  historyBadge: document.querySelector("#history-badge"),
  historyList: document.querySelector("#history-list"),
  trackStatus: document.querySelector("#track-status"),
  updateStamp: document.querySelector("#update-stamp"),
  modeLabel: document.querySelector("#mode-label"),
  aircraftCount: document.querySelector("#aircraft-count"),
  avgAltitude: document.querySelector("#avg-altitude"),
  fastestSpeed: document.querySelector("#fastest-speed"),
  refreshTimer: document.querySelector("#refresh-timer"),
  boundsLabel: document.querySelector("#bounds-label"),
  flightSearch: document.querySelector("#flight-search"),
  tiltRange: document.querySelector("#tilt-range"),
  tiltLabel: document.querySelector("#tilt-label"),
  tiltReset: document.querySelector("#tilt-reset"),
};

let map;
let activeBaseLayer;

const baseLayerConfigs = {
  roadmap: {
    label: "Map",
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    options: {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    },
  },
  satellite: {
    label: "Satellite",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    options: {
      attribution: "Tiles &copy; Esri",
      maxZoom: 18,
    },
  },
  terrain: {
    label: "Terrain",
    url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
    options: {
      attribution: "Map data &copy; OpenStreetMap contributors, SRTM | Map style &copy; OpenTopoMap",
      maxZoom: 17,
    },
  },
};

function formatNumber(value, suffix = "") {
  if (value === null || value === undefined || Number.isNaN(value)) return "N/A";
  return `${Math.round(value).toLocaleString()}${suffix}`;
}

function metersToFeet(value) {
  if (value === null || value === undefined) return null;
  return value * 3.28084;
}

function msToKnots(value) {
  if (value === null || value === undefined) return null;
  return value * 1.94384;
}

function flightAltitudeFeet(flight) {
  return metersToFeet(flight.geoAltitude ?? flight.baroAltitude);
}

function formatTimestamp(unixSeconds) {
  if (!unixSeconds) return "N/A";
  return new Date(unixSeconds * 1000).toLocaleString();
}

function aircraftCategoryLabel(category) {
  const mapLabels = new Map([
    [2, "Light"],
    [3, "Small"],
    [4, "Large"],
    [5, "High vortex large"],
    [6, "Heavy"],
    [8, "Rotorcraft"],
    [14, "Unmanned"],
  ]);
  return mapLabels.get(category) || "Unknown";
}

function estimateViewArea(bounds) {
  const latSpan = Math.abs(bounds.getNorth() - bounds.getSouth());
  const lonSpan = Math.abs(bounds.getEast() - bounds.getWest());
  return latSpan * lonSpan;
}

function compactAltitudeLabel(flight) {
  if (flight.onGround) return "GND";
  const altitude = flightAltitudeFeet(flight);
  if (!Number.isFinite(altitude)) return "N/A";
  return `${Math.max(0, Math.round(altitude / 1000))}k ft`;
}

function markerLiftPixels(flight) {
  if (flight.onGround) return 0;

  const altitude = flightAltitudeFeet(flight);
  if (!Number.isFinite(altitude)) return 0;

  const normalized = Math.min(Math.max(altitude, 0), 42000) / 42000;
  const tiltRatio = appState.tiltDegrees / 88;
  const zoomRatio = map ? Math.max(1, map.getZoom() / 5.2) : 1;
  return Math.round((18 + normalized * 220) * (0.35 + tiltRatio * 1.55) * zoomRatio);
}

function shouldShowAltitudeTag(flight, selected) {
  if (selected) return true;
  if (flight.onGround) return map ? map.getZoom() >= 8 : false;
  return appState.tiltDegrees >= 12 || (map ? map.getZoom() >= 6 : false);
}

function applyTiltScene() {
  const tiltRatio = appState.tiltDegrees / 88;
  const sceneScale = 1.02 + tiltRatio * 0.4;
  const sceneShift = 8 + tiltRatio * 104;

  elements.mapStage.style.setProperty("--map-tilt", `${appState.tiltDegrees}deg`);
  elements.mapStage.style.setProperty("--map-scene-scale", sceneScale.toFixed(3));
  elements.mapStage.style.setProperty("--map-scene-shift", `${sceneShift.toFixed(1)}px`);
  elements.mapStage.style.setProperty("--tilt-strength", tiltRatio.toFixed(3));
  elements.tiltLabel.textContent = `Tilt ${appState.tiltDegrees}°`;
}

function planeIcon(flight, selected = false) {
  const rotation = Number.isFinite(flight.trueTrack) ? flight.trueTrack : 0;
  const stateClass = flight.onGround ? "ground" : "in-air";
  const selectedClass = selected ? "selected" : "";
  const altitudeClass = shouldShowAltitudeTag(flight, selected) ? "show-tag" : "";
  const lift = markerLiftPixels(flight);

  return L.divIcon({
    className: "",
    iconSize: [92, 92],
    iconAnchor: [46, 74],
    html: `
      <div
        class="aircraft-marker ${stateClass} ${selectedClass} ${altitudeClass}"
        style="--heading:${rotation}deg; --lift:${lift}px"
      >
        <div class="aircraft-shadow"></div>
        <div class="aircraft-column"></div>
        <div class="aircraft-altitude-tag">${compactAltitudeLabel(flight)}</div>
        <div class="aircraft-glyph">
          <svg viewBox="0 0 64 64" aria-hidden="true">
            <path d="M36 2c-1.7 0-3 1.3-3 3v16.4l-9.6 8.1-9.7-1.5-3.7 4.1 10.9 4.6L22 48l-7.8 5.6v4.4L30.7 54 33 62h6l2.3-8 16.5 4v-4.4L50 48l1.1-11.3L62 32.1 58.3 28l-9.7 1.5-9.6-8.1V5c0-1.7-1.3-3-3-3Z"/>
          </svg>
        </div>
      </div>
    `,
  });
}

function updateBoundsLabel() {
  if (!map || !map._loaded) {
    elements.boundsLabel.textContent = "Initializing map";
    return;
  }
  const bounds = map.getBounds();
  elements.boundsLabel.textContent =
    `${bounds.getSouth().toFixed(1)} / ${bounds.getWest().toFixed(1)} to ` +
    `${bounds.getNorth().toFixed(1)} / ${bounds.getEast().toFixed(1)}`;
}

function resetCountdown() {
  clearInterval(appState.refreshTimerId);
  appState.refreshCountdown = Math.round(appState.refreshIntervalMs / 1000);
  elements.refreshTimer.textContent = `${appState.refreshCountdown}s`;

  appState.refreshTimerId = window.setInterval(() => {
    appState.refreshCountdown -= 1;
    if (appState.refreshCountdown <= 0) {
      appState.refreshCountdown = Math.round(appState.refreshIntervalMs / 1000);
    }
    elements.refreshTimer.textContent = `${appState.refreshCountdown}s`;
  }, 1000);
}

function renderJumpGrid() {
  elements.jumpGrid.innerHTML = "";
  jumpTargets.forEach((target) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "jump-card";
    button.innerHTML = `<strong>${target.label}</strong><span>${target.note}</span>`;
    button.addEventListener("click", () => {
      map.flyTo(target.center, target.zoom, { duration: 1.1 });
    });
    elements.jumpGrid.appendChild(button);
  });
}

function createMap() {
  map = L.map("map", {
    zoomControl: false,
    preferCanvas: true,
    worldCopyJump: true,
  });

  L.control.zoom({ position: "bottomright" }).addTo(map);
  setBaseLayer("roadmap");

  appState.markerLayer = L.layerGroup().addTo(map);
  appState.trackLayer = L.layerGroup().addTo(map);

  map.on("moveend", () => {
    updateBoundsLabel();
    fetchStates();
  });
}

function setBaseLayer(styleKey) {
  const config = baseLayerConfigs[styleKey];
  if (!config || !map) return;

  if (activeBaseLayer) {
    map.removeLayer(activeBaseLayer);
  }

  activeBaseLayer = L.tileLayer(config.url, config.options).addTo(map);

  elements.mapStyleControls
    .querySelectorAll(".map-style-button")
    .forEach((button) => {
      button.classList.toggle("active", button.dataset.style === styleKey);
    });
}

function filterFlights() {
  const term = appState.searchTerm.trim().toLowerCase();
  if (!term) {
    appState.filteredFlights = [...appState.flights];
    return;
  }

  appState.filteredFlights = appState.flights.filter((flight) => {
    const haystack = [
      flight.callsign,
      flight.icao24,
      flight.originCountry,
      aircraftCategoryLabel(flight.category),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(term);
  });
}

function updateSummary() {
  elements.aircraftCount.textContent = appState.flights.length.toLocaleString();

  const altitudeValues = appState.flights
    .map((flight) => flightAltitudeFeet(flight))
    .filter((value) => Number.isFinite(value));
  const averageAltitude = altitudeValues.length
    ? altitudeValues.reduce((sum, value) => sum + value, 0) / altitudeValues.length
    : 0;
  elements.avgAltitude.textContent = formatNumber(averageAltitude, " ft");

  const fastest = appState.flights
    .map((flight) => msToKnots(flight.velocity))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => b - a)[0] ?? 0;
  elements.fastestSpeed.textContent = formatNumber(fastest, " kts");
}

function markerForFlight(flight) {
  const existing = appState.markers.get(flight.icao24);
  const latlng = [flight.latitude, flight.longitude];
  const selected = flight.icao24 === appState.selectedIcao24;
  const lift = markerLiftPixels(flight);
  const zIndex = Math.round(lift * 30 + (selected ? 6000 : 0));

  if (existing) {
    existing.setLatLng(latlng);
    existing.setIcon(planeIcon(flight, selected));
    existing.setZIndexOffset(zIndex);
    existing.flightData = flight;
    return existing;
  }

  const marker = L.marker(latlng, { icon: planeIcon(flight, selected), keyboard: false });
  marker.setZIndexOffset(zIndex);
  marker.flightData = flight;
  marker.on("click", () => selectFlight(flight.icao24));
  marker.addTo(appState.markerLayer);
  appState.markers.set(flight.icao24, marker);
  return marker;
}

function updateMarkers() {
  const seen = new Set();
  appState.filteredFlights.forEach((flight) => {
    if (!Number.isFinite(flight.latitude) || !Number.isFinite(flight.longitude)) return;
    seen.add(flight.icao24);
    markerForFlight(flight);
  });

  for (const [icao24, marker] of appState.markers.entries()) {
    if (!seen.has(icao24)) {
      appState.markerLayer.removeLayer(marker);
      appState.markers.delete(icao24);
    }
  }
}

function renderFlightList() {
  elements.flightList.innerHTML = "";
  const visibleFlights = appState.filteredFlights.slice(0, 18);
  elements.visibleCount.textContent = appState.filteredFlights.length.toLocaleString();
  elements.flightListTitle.textContent = appState.searchTerm
    ? "Filtered flights"
    : appState.totalStates > appState.flights.length
      ? "Top traffic in view"
      : "Flights in view";

  if (!visibleFlights.length) {
    elements.flightList.innerHTML = '<div class="empty-state">No flights match this filter.</div>';
    return;
  }

  visibleFlights.forEach((flight) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `flight-card ${flight.icao24 === appState.selectedIcao24 ? "active" : ""}`;
    button.innerHTML = `
      <strong>${flight.callsign || flight.icao24.toUpperCase()}</strong>
      <span>${flight.originCountry || "Unknown origin"}</span>
      <div class="flight-meta">
        <span>Alt ${formatNumber(flightAltitudeFeet(flight), " ft")}</span>
        <span>Spd ${formatNumber(msToKnots(flight.velocity), " kts")}</span>
        <span>Head ${formatNumber(flight.trueTrack, "°")}</span>
        <span>${compactAltitudeLabel(flight)}</span>
      </div>
    `;
    button.addEventListener("click", () => selectFlight(flight.icao24));
    elements.flightList.appendChild(button);
  });
}

function setTrackPath(track) {
  appState.trackLayer.clearLayers();
  if (!track?.path?.length) return;

  const points = track.path
    .map((entry) => [entry[1], entry[2]])
    .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon));

  if (!points.length) return;

  L.polyline(points, {
    color: "#ffb84d",
    weight: 3,
    opacity: 0.9,
    dashArray: "10 10",
  }).addTo(appState.trackLayer);
}

function renderInspector() {
  const flight = appState.flights.find((entry) => entry.icao24 === appState.selectedIcao24);
  if (!flight) {
    elements.selectedTitle.textContent = "Nothing selected";
    elements.selectedSubtitle.textContent =
      "Select a plane on the map or from the traffic list to inspect its telemetry.";
    elements.selectedBadge.textContent = "Stand by";
    elements.selectedStats.className = "selected-stats empty-state";
    elements.selectedStats.textContent = "Live altitude, speed, heading, and position details will appear here.";
    return;
  }

  elements.selectedTitle.textContent = flight.callsign || flight.icao24.toUpperCase();
  elements.selectedSubtitle.textContent = `${flight.originCountry || "Unknown country"} · ${
    flight.onGround ? "On ground" : "Airborne"
  }`;
  elements.selectedBadge.textContent = aircraftCategoryLabel(flight.category);
  elements.selectedStats.className = "selected-stats";
  elements.selectedStats.innerHTML = `
    <div class="selected-grid">
      <div class="stat-box">
        <span class="mini-label">ICAO24</span>
        <strong>${flight.icao24.toUpperCase()}</strong>
      </div>
      <div class="stat-box">
        <span class="mini-label">Squawk</span>
        <strong>${flight.squawk || "N/A"}</strong>
      </div>
      <div class="stat-box">
        <span class="mini-label">Altitude</span>
        <strong>${formatNumber(flightAltitudeFeet(flight), " ft")}</strong>
      </div>
      <div class="stat-box">
        <span class="mini-label">Speed</span>
        <strong>${formatNumber(msToKnots(flight.velocity), " kts")}</strong>
      </div>
      <div class="stat-box">
        <span class="mini-label">Heading</span>
        <strong>${formatNumber(flight.trueTrack, "°")}</strong>
      </div>
      <div class="stat-box">
        <span class="mini-label">Vertical rate</span>
        <strong>${formatNumber(flight.verticalRate, " m/s")}</strong>
      </div>
      <div class="stat-box">
        <span class="mini-label">Latitude</span>
        <strong>${flight.latitude?.toFixed(3) || "N/A"}</strong>
      </div>
      <div class="stat-box">
        <span class="mini-label">Longitude</span>
        <strong>${flight.longitude?.toFixed(3) || "N/A"}</strong>
      </div>
      <div class="stat-box">
        <span class="mini-label">Last contact</span>
        <strong>${formatTimestamp(flight.lastContact)}</strong>
      </div>
      <div class="stat-box">
        <span class="mini-label">Position source</span>
        <strong>${["ADS-B", "ASTERIX", "MLAT", "FLARM"][flight.positionSource] || "Unknown"}</strong>
      </div>
      <div class="stat-box">
        <span class="mini-label">Depth lift</span>
        <strong>${formatNumber(markerLiftPixels(flight), " px")}</strong>
      </div>
      <div class="stat-box">
        <span class="mini-label">Altitude band</span>
        <strong>${compactAltitudeLabel(flight)}</strong>
      </div>
    </div>
  `;
}

function renderHistoryList(items, emptyMessage) {
  if (!items?.length) {
    elements.historyList.className = "history-list empty-state";
    elements.historyList.textContent = emptyMessage;
    return;
  }

  elements.historyList.className = "history-list";
  elements.historyList.innerHTML = "";

  items.forEach((item) => {
    const entry = document.createElement("article");
    entry.className = "history-card";
    entry.innerHTML = `
      <strong>${item.callsign || item.estDepartureAirport || item.estArrivalAirport || "Flight segment"}</strong>
      <span>${item.estDepartureAirport || "Unknown dep"} → ${item.estArrivalAirport || "Unknown arr"}</span>
      <div class="history-meta">
        <span>First seen ${formatTimestamp(item.firstSeen)}</span>
        <span>Last seen ${formatTimestamp(item.lastSeen)}</span>
      </div>
    `;
    elements.historyList.appendChild(entry);
  });
}

async function fetchTrackAndHistory(flight) {
  if (!appState.config?.authConfigured) {
    elements.trackStatus.textContent =
      "Anonymous mode is live-state only. Add OpenSky credentials in .env to enable track playback and archived legs.";
    elements.historyBadge.textContent = "Live only";
    renderHistoryList([], "Archived track and historical flights need OpenSky API credentials.");
    appState.trackLayer.clearLayers();
    return;
  }

  elements.trackStatus.textContent = "Loading live track and archived flight history...";
  elements.historyBadge.textContent = "Authenticated";

  const now = Math.floor(Date.now() / 1000);
  const begin = now - 2 * 24 * 60 * 60;

  try {
    const [trackResponse, historyResponse] = await Promise.all([
      fetch(`/api/tracks?icao24=${encodeURIComponent(flight.icao24)}&time=0`),
      fetch(
        `/api/flights/aircraft?icao24=${encodeURIComponent(flight.icao24)}&begin=${begin}&end=${now}`
      ),
    ]);

    const trackData = await trackResponse.json();
    const historyData = await historyResponse.json();

    if (!trackResponse.ok) {
      throw new Error(trackData.error || "Unable to load track.");
    }

    if (!historyResponse.ok) {
      throw new Error(historyData.error || "Unable to load flight history.");
    }

    setTrackPath(trackData);
    elements.trackStatus.textContent = trackData.path?.length
      ? `Live track loaded with ${trackData.path.length} waypoints.`
      : "No live track available for this aircraft right now.";

    renderHistoryList(
      historyData.slice(0, 8),
      "OpenSky did not return archived flights for this aircraft in the selected window."
    );
  } catch (error) {
    appState.trackLayer.clearLayers();
    elements.trackStatus.textContent = error.message;
    renderHistoryList([], "Could not load archived flights for this aircraft.");
  }
}

async function selectFlight(icao24) {
  appState.selectedIcao24 = icao24;
  renderFlightList();
  renderInspector();
  updateMarkers();

  const flight = appState.flights.find((entry) => entry.icao24 === icao24);
  if (!flight) return;

  if (Number.isFinite(flight.latitude) && Number.isFinite(flight.longitude)) {
    map.flyTo([flight.latitude, flight.longitude], Math.max(map.getZoom(), 6), { duration: 0.8 });
  }

  await fetchTrackAndHistory(flight);
}

async function fetchStates() {
  if (!map) return;
  const bounds = map.getBounds();
  const viewArea = estimateViewArea(bounds);
  const maxArea = appState.config.authConfigured
    ? appState.config.maxViewAreaAuthenticated
    : appState.config.maxViewAreaAnonymous;

  if (viewArea > maxArea) {
    elements.connectionLabel.textContent = appState.config.authConfigured
      ? "Zoom in a bit for denser live data"
      : "Zoom in to keep OpenSky credit usage reasonable";
    elements.updateStamp.textContent = `Paused at ${Math.round(viewArea)} sq° window`;
    elements.refreshTimer.textContent = "Paused";
    return;
  }

  const bbox = [
    bounds.getSouth().toFixed(6),
    bounds.getWest().toFixed(6),
    bounds.getNorth().toFixed(6),
    bounds.getEast().toFixed(6),
  ].join(",");

  elements.connectionLabel.textContent = "Syncing live state vectors";

  try {
    const response = await fetch(`/api/states?bbox=${bbox}`);
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || "Unable to load state vectors.");
    }

    const nextFlights = payload.states
      .filter((flight) => Number.isFinite(flight.latitude) && Number.isFinite(flight.longitude))
      .sort((a, b) => (b.lastContact || 0) - (a.lastContact || 0));

    appState.totalStates = payload.stateCount || nextFlights.length;
    appState.flights = nextFlights.slice(0, appState.config.maxFlightsRendered);
    appState.lastFetchTime = payload.time;
    appState.config.authConfigured = payload.authConfigured;

    filterFlights();
    updateSummary();
    renderFlightList();
    renderInspector();
    updateMarkers();

    elements.connectionLabel.textContent =
      `Live feed healthy · showing ${appState.flights.length.toLocaleString()} of ` +
      `${appState.totalStates.toLocaleString()} aircraft`;
    elements.updateStamp.textContent = formatTimestamp(payload.time);
    elements.modeLabel.textContent = payload.authConfigured
      ? "Authenticated live + track mode"
      : "Anonymous live feed";

    if (appState.selectedIcao24 && !appState.flights.some((flight) => flight.icao24 === appState.selectedIcao24)) {
      appState.selectedIcao24 = null;
      appState.trackLayer.clearLayers();
      renderInspector();
    }

    resetCountdown();
  } catch (error) {
    elements.connectionLabel.textContent = "OpenSky unavailable";
    elements.updateStamp.textContent = error.message;
  }
}

function bindImmersionControls() {
  elements.tiltRange.addEventListener("input", (event) => {
    appState.tiltDegrees = Number(event.target.value);
    applyTiltScene();
    updateMarkers();
    renderInspector();
  });

  elements.tiltReset.addEventListener("click", () => {
    appState.tiltDegrees = 22;
    elements.tiltRange.value = "22";
    applyTiltScene();
    updateMarkers();
    renderInspector();
  });

  elements.mapStyleControls.addEventListener("click", (event) => {
    const button = event.target.closest(".map-style-button");
    if (!button) return;
    setBaseLayer(button.dataset.style);
  });
}

async function bootstrap() {
  renderJumpGrid();
  bindImmersionControls();
  applyTiltScene();

  const configResponse = await fetch("/api/config");
  appState.config = await configResponse.json();
  appState.refreshIntervalMs = appState.config.refreshIntervalMs;
  elements.modeLabel.textContent = appState.config.authConfigured
    ? "Authenticated live + track mode"
    : "Anonymous live feed";
  elements.historyBadge.textContent = appState.config.authConfigured ? "Authenticated" : "Live only";

  createMap();
  map.setView(appState.config.defaultCenter, appState.config.defaultZoom);
  updateBoundsLabel();

  elements.locateButton.addEventListener("click", () => {
    map.flyTo(appState.config.defaultCenter, appState.config.defaultZoom, { duration: 1.1 });
  });

  elements.flightSearch.addEventListener("input", (event) => {
    appState.searchTerm = event.target.value;
    filterFlights();
    renderFlightList();
    updateMarkers();
  });

  await fetchStates();
  appState.pollTimerId = window.setInterval(fetchStates, appState.refreshIntervalMs);
}

bootstrap().catch((error) => {
  console.error("OpenSky Radar bootstrap failed:", error);
  elements.connectionLabel.textContent = "Boot failed";
  elements.updateStamp.textContent = error.message;
});
