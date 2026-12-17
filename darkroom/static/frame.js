"use strict";

const PHOTO_MS = 12000;
const PHOTOS_PER_CHAPTER = 8;
const CORKBOARD_MS = 3500;
const FLIGHT_MS = 6000;
const ZOOM_MS = 8500;
const RECEIPT_DELAY_MS = 700;
const STAMP_DELAY_MS = 4200;
const TITLE_CARD_MS = 6000;
const OVERVIEW_MS = 9000;
const SHUFFLE_PHOTOS_BETWEEN_OVERVIEWS = 10;
const CARD_MS = 40000;
const EMPTY_POLL_MS = 5000;
const MAP_ZOOM = 3.2;
const MAX_THUMBNAIL_PINS = 40;
const MIN_FLIGHT_KM = 300;
const MIN_GLOBE_FPS = 15;
const SLOW_FLIGHTS_BEFORE_FLAT_MAP = 2;
const SOMEWHERE_ID = "somewhere";
// Chromium on a Pi slowly leaks memory over days of slideshow; a periodic reload keeps it fresh.
const RELOAD_AFTER_MS = 6 * 60 * 60 * 1000;
// No one will be around to fix a frozen TV: a slideshow that stops moving reloads itself, and the
// heartbeat lets deploy/kiosk.sh restart Chromium when the page itself has crashed.
const HEARTBEAT_MS = 30 * 1000;
const STALLED_AFTER_MS = 5 * 60 * 1000;
const ERROR_PAUSE_MS = 5000;
const ERRORS_BEFORE_RELOAD = 3;
// v2: earlier builds could save "off" after a flight in a background tab, where animation is paused.
const GLOBE_PREFERENCE_KEY = "darkroom.globe.v2";

// Must match the bounds used by tools/build_map.py.
const MAP_BOUNDS = { west: -180, east: 180, north: 84, south: -58 };
const MAP_UNITS_PER_DEGREE = 10;

// Where the zoomed map puts the place: the globe's centre, so a landing flight lines up with it.
const ZOOM_FOCUS_X = 0.5;
const ZOOM_FOCUS_Y = 0.6;

const COMPASS_SVG = `<svg viewBox="-12 -12 24 24" aria-hidden="true">
  <circle r="10" fill="#f3e9d2" stroke="currentColor" stroke-width="1.6"/>
  <path d="M0 -9 L2.4 0 L0 9 L-2.4 0Z" fill="currentColor"/>
  <path d="M-9 0 L0 2.4 L9 0 L0 -2.4Z" fill="currentColor" opacity=".55"/>
</svg>`;
const HOUSE_SVG = `<svg viewBox="-12 -12 24 24" aria-hidden="true">
  <circle r="11" fill="#f3e9d2" stroke="currentColor" stroke-width="1.6"/>
  <path d="M-6 1 L0 -6 L6 1 V7 H-6Z" fill="currentColor"/>
  <rect x="-1.5" y="2.5" width="3" height="4.5" fill="#f3e9d2"/>
</svg>`;

const scenes = {
  a: document.getElementById("slide-a"),
  b: document.getElementById("slide-b"),
  map: document.getElementById("map-scene"),
  globe: document.getElementById("globe-scene"),
  title: document.getElementById("title-scene"),
  card: document.getElementById("card-scene"),
  empty: document.getElementById("empty-scene"),
};
const mapCanvas = scenes.map.querySelector(".map-canvas");
const mapLabel = scenes.map.querySelector(".map-label");
const mapStamp = scenes.map.querySelector(".map-stamp");
const receipt = scenes.map.querySelector(".receipt");
const pinLayer = scenes.map.querySelector(".pins");
const routePath = scenes.map.querySelector(".route");
const globeCanvas = scenes.globe.querySelector("canvas");
const addressTag = document.getElementById("address-tag");
const SCENES_WITH_ADDRESS = ["map", "globe", "title"];

const params = new URLSearchParams(location.search);
const SPEED = Number(params.get("speed")) || 1;
let lastProgress = Date.now();
const sleep = (ms) => {
  lastProgress = Date.now();
  return new Promise((resolve) => setTimeout(resolve, ms / SPEED));
};

const startedAt = Date.now();
const knownIds = new Set();
const freshIds = new Set();
let state = { revision: null, photos: [], chapters: [], stats: null, settings: { mode: "places" }, address: {} };
let photoQueue = [];
let chapterQueue = [];
const chapterCursors = new Map();
let currentSlide = "a";
let previousPlace = null;
let photosSinceOverview = 0;
let globeEnabled = params.get("globe") === "on" || localStorage.getItem(GLOBE_PREFERENCE_KEY) !== "off";
let slowFlights = 0;
let hiddenDuringFlight = false;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) hiddenDuringFlight = true;
});

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function show(name) {
  for (const [key, element] of Object.entries(scenes)) {
    element.classList.toggle("active", key === name);
  }
  updateAddressTag(name);
}

// The upload address stays discoverable after the empty screen is gone; being offline is shown everywhere.
function updateAddressTag(sceneName) {
  const { url, ip, port, wifi, setup_ssid: setupSsid } = state.address || {};
  const offline = !ip || ["hotspot", "offline", "connecting"].includes(wifi);
  addressTag.classList.toggle("offline", offline);
  if (wifi === "hotspot") {
    addressTag.replaceChildren("To connect the frame, join the Wi-Fi ", element("b", "", setupSsid), " on your phone");
  } else if (wifi === "connecting") {
    addressTag.textContent = "Joining Wi-Fi…";
  } else if (offline) {
    addressTag.textContent = "Not connected to Wi-Fi · photos can't be added";
  } else {
    // Android and some routers can't open .local names, so the IP is always shown too.
    const ipAddress = port && port !== 80 ? `${ip}:${port}` : ip;
    addressTag.replaceChildren(
      "Add photos at ",
      element("b", "", url.replace(/^https?:\/\//, "")),
      " or ",
      element("b", "", ipAddress),
    );
  }
  addressTag.hidden = offline ? sceneName === "card" : !SCENES_WITH_ADDRESS.includes(sceneName);
}

function formatKm(km) {
  return `${km.toLocaleString("en-US")} km`;
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count.toLocaleString("en-US")} ${count === 1 ? singular : pluralForm}`;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function stopNumber(chapter) {
  return `Stop ${String(chapter.stop).padStart(2, "0")}`;
}

// tabs: [{ text, highlight }]; chips: [text]
function fillLabel(label, { tabs = [], title = "", chips = [] }) {
  label.querySelector(".tabs").replaceChildren(
    ...tabs.map((tab) => element("span", tab.highlight ? "tab highlight" : "tab", tab.text)),
  );
  label.querySelector(".knockout").textContent = title;
  const chipRow = label.querySelector(".chips");
  if (chipRow) chipRow.replaceChildren(...chips.map((chip) => element("span", "chip", chip)));
  label.hidden = !title;
}

function restartAnimation(node, className) {
  node.classList.remove(className);
  void node.offsetWidth;
  node.classList.add(className);
}

function photoById(id) {
  return state.photos.find((photo) => photo.id === id);
}

function chapterById(id) {
  return state.chapters.find((chapter) => chapter.id === id);
}

function chapterOfPhoto(photoId) {
  return state.chapters.find((chapter) => chapter.photo_ids.includes(photoId));
}

function locatedChapters() {
  return state.chapters.filter((chapter) => chapter.id !== SOMEWHERE_ID);
}

// --- State ---------------------------------------------------------------------------------

async function refresh() {
  let next;
  try {
    const response = await fetch(`/api/state?revision=${state.revision || ""}`, { cache: "no-store" });
    if (!response.ok) return;
    next = await response.json();
  } catch {
    return;
  }
  if (next.unchanged) {
    state.address = next.address;
    return;
  }

  const isFirstLoad = knownIds.size === 0;
  const arrivals = next.photos
    .filter((photo) => !knownIds.has(photo.id))
    .sort((a, b) => a.added.localeCompare(b.added));
  arrivals.forEach((photo) => knownIds.add(photo.id));
  state = next;
  if (isFirstLoad || arrivals.length === 0) return;

  arrivals.forEach((photo) => freshIds.add(photo.id));
  photoQueue.unshift(...arrivals.map((photo) => photo.id));
  // New uploads jump the queue: their place plays next, starting at its first new photo.
  const firstArrivalByChapter = new Map();
  for (const photo of arrivals) {
    const chapter = chapterOfPhoto(photo.id);
    if (chapter && !firstArrivalByChapter.has(chapter)) firstArrivalByChapter.set(chapter, photo.id);
  }
  for (const [chapter, photoId] of firstArrivalByChapter) {
    chapterQueue = [chapter.id, ...chapterQueue.filter((id) => id !== chapter.id)];
    chapterCursors.set(chapter.id, chapter.photo_ids.indexOf(photoId));
  }
}

function nextPhoto() {
  for (;;) {
    if (photoQueue.length === 0) photoQueue = shuffle(state.photos.map((photo) => photo.id));
    const photo = photoById(photoQueue.shift());
    if (photo) return photo;
  }
}

function nextChapter(previousId) {
  for (;;) {
    if (chapterQueue.length === 0) {
      chapterQueue = shuffle(state.chapters.map((chapter) => chapter.id));
      if (chapterQueue.length > 1 && chapterQueue[0] === previousId) chapterQueue.push(chapterQueue.shift());
    }
    const chapter = chapterById(chapterQueue.shift());
    if (chapter) return chapter;
  }
}

function photosForVisit(chapter) {
  const ids = chapter.photo_ids;
  const start = (chapterCursors.get(chapter.id) || 0) % ids.length;
  const count = Math.min(PHOTOS_PER_CHAPTER, ids.length);
  chapterCursors.set(chapter.id, (start + count) % ids.length);
  return Array.from({ length: count }, (_, i) => photoById(ids[(start + i) % ids.length])).filter(Boolean);
}

// --- Photos --------------------------------------------------------------------------------

async function showPhoto(photo) {
  const key = currentSlide === "a" ? "b" : "a";
  const slide = scenes[key];
  const image = slide.querySelector("img");
  image.src = photo.image;
  try {
    await image.decode();
  } catch {
    return false;
  }
  slide.classList.toggle("instant", photo.instant);
  slide.querySelector(".text").textContent = photo.instant ? "" : photo.caption;
  const chips = [photo.location && photo.location.name, Paper.monthYear(photo.taken || photo.added), !photo.original && photo.stock_name];
  slide.querySelector(".chips").replaceChildren(...chips.filter(Boolean).map((chip) => element("span", "chip", chip)));
  if (freshIds.delete(photo.id)) {
    restartAnimation(slide, "printing");
  } else {
    slide.classList.remove("printing");
  }
  currentSlide = key;
  show(key);
  await sleep(PHOTO_MS);
  return true;
}

// --- Flat map ------------------------------------------------------------------------------

function mapPercent(lat, lon) {
  const { west, east, north, south } = MAP_BOUNDS;
  return [((lon - west) / (east - west)) * 100, ((north - lat) / (north - south)) * 100];
}

function mapLayout() {
  const { west, east, north, south } = MAP_BOUNDS;
  const width = window.innerWidth * 0.94;
  const height = width * ((north - south) / (east - west));
  mapCanvas.style.width = `${width}px`;
  mapCanvas.style.height = `${height}px`;
  return {
    width,
    height,
    worldX: (window.innerWidth - width) / 2,
    worldY: (window.innerHeight - height) / 2 + window.innerHeight * 0.04,
  };
}

function setMapView(zoom, x, y, animate) {
  mapCanvas.classList.toggle("no-transition", !animate);
  mapCanvas.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  mapCanvas.style.setProperty("--zoom", zoom);
  if (!animate) void mapCanvas.offsetWidth;
}

function placePin(element, lat, lon) {
  const [left, top] = mapPercent(lat, lon);
  element.style.left = `${left}%`;
  element.style.top = `${top}%`;
  return element;
}

function renderPins(focusId) {
  const chapters = locatedChapters();
  const withThumbnails = new Set(chapters.slice(0, MAX_THUMBNAIL_PINS).map((chapter) => chapter.id));
  const pins = chapters.map((chapter) => {
    const pin = document.createElement("div");
    pin.className = "pin";
    pin.classList.toggle("current", chapter.id === focusId);
    const cover = photoById(chapter.cover);
    if (withThumbnails.has(chapter.id) && cover) {
      pin.classList.add("thumb-pin");
      pin.style.setProperty("--tilt", `${Paper.tiltFor(chapter.id, 6)}deg`);
      pin.style.setProperty("--tape-tilt", `${Paper.tiltFor(`${chapter.id}:tape`, 5)}deg`);
      const image = element("img");
      image.src = cover.thumb;
      image.alt = "";
      pin.append(image, element("span", "stop-tag", stopNumber(chapter)));
    } else {
      pin.innerHTML = COMPASS_SVG;
    }
    return placePin(pin, chapter.lat, chapter.lon);
  });
  const home = state.settings.home;
  if (home) {
    const pin = document.createElement("div");
    pin.className = "pin home-pin";
    pin.innerHTML = HOUSE_SVG;
    pins.push(placePin(pin, home.lat, home.lon));
  }
  pinLayer.replaceChildren(...pins);
}

function renderRoute(from, to) {
  if (!from || !to) {
    routePath.setAttribute("d", "");
    return;
  }
  const { west, north } = MAP_BOUNDS;
  let d = "";
  let previousLon = null;
  for (const { lat, lon } of Globe.greatCircle(from, to)) {
    const x = (lon - west) * MAP_UNITS_PER_DEGREE;
    const y = (north - lat) * MAP_UNITS_PER_DEGREE;
    // Start a new segment where the route crosses the date line instead of streaking across the map.
    const jump = previousLon === null || Math.abs(lon - previousLon) > 180;
    d += `${jump ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    previousLon = lon;
  }
  routePath.setAttribute("d", d);
}

function statElement(count, singular, pluralForm = `${singular}s`) {
  const stat = element("span");
  stat.append(element("b", "", count.toLocaleString("en-US")), count === 1 ? singular : pluralForm);
  return stat;
}

function renderStats() {
  const stats = state.stats;
  if (!stats) return;
  const parts = [statElement(stats.photos, "photo"), statElement(stats.places, "place"), statElement(stats.countries, "country", "countries")];
  if (stats.furthest) {
    const furthest = element("span", "circled", `Furthest: ${stats.furthest.name.split(",")[0]}, ${formatKm(stats.furthest.km)}`);
    furthest.insertAdjacentHTML("beforeend", Paper.penCircle());
    parts.push(furthest);
  }
  scenes.map.querySelector(".map-count").replaceChildren(...parts);
}

function chapterChips(chapter) {
  const chips = [plural(chapter.photo_ids.length, "photo")];
  if (chapter.distance === "home") chips.push("Home base");
  else if (chapter.km_from_home !== null) chips.push(`${formatKm(chapter.km_from_home)} from home`);
  return chips;
}

function filmCounts(chapter) {
  const counts = new Map();
  for (const id of chapter.photo_ids) {
    const photo = photoById(id);
    if (photo && !photo.original) counts.set(photo.stock_name, (counts.get(photo.stock_name) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]);
}

function fillReceipt(chapter) {
  const atHome = chapter.distance === "home";
  receipt.querySelector(".receipt-head").textContent = atHome ? "Home base" : "Darkroom Travel Co.";
  receipt.querySelector(".receipt-sub").textContent = `${stopNumber(chapter)}  ·  No. ${chapter.id.slice(0, 6)}`;
  const rows = [
    ["Place", chapter.name],
    ["Visited", Paper.monthRange(chapter.first_date, chapter.last_date)],
    ["Photos", chapter.photo_ids.length.toLocaleString("en-US")],
    ...filmCounts(chapter).map(([stock, count], i) => [i === 0 ? "Film" : "", `${stock} ×${count}`]),
  ];
  if (atHome) rows.push(["From home", "0 km, right here"]);
  else if (chapter.km_from_home !== null) rows.push(["From home", formatKm(chapter.km_from_home)]);
  receipt.querySelector(".receipt-lines").replaceChildren(
    ...rows.flatMap(([label, value]) => [element("dt", "", label), element("dd", "", value)]),
  );
  const total = receipt.querySelector(".receipt-total .circled");
  if (!total.querySelector(".pen-circle")) total.insertAdjacentHTML("beforeend", Paper.penCircle());
  receipt.querySelector(".receipt-barcode").innerHTML = Paper.barcode(chapter.id);
  receipt.querySelector(".receipt-note").textContent = Paper.noteFor(chapter.distance);
}

function resetZoomExtras() {
  scenes.map.classList.remove("zoomed");
  mapStamp.classList.remove("pressed");
  receipt.style.transition = "none";
  receipt.classList.remove("shown");
  void receipt.offsetWidth;
  receipt.style.transition = "";
}

async function showCorkboard(focus, from, { reveal = true } = {}) {
  const layout = mapLayout();
  setMapView(1, layout.worldX, layout.worldY, false);
  resetZoomExtras();
  renderPins(focus && focus.id);
  renderRoute(from, focus);
  renderStats();
  if (!reveal) {
    mapLabel.hidden = true;
    return;
  }
  if (focus) {
    fillLabel(mapLabel, {
      tabs: [{ text: stopNumber(focus), highlight: true }, { text: "Next stop" }],
      title: focus.name,
      chips: chapterChips(focus),
    });
  } else {
    fillLabel(mapLabel, { tabs: [{ text: "The whole map" }], title: "Everywhere so far" });
  }
  show("map");
}

// landed: arriving from the globe, so appear already zoomed instead of zooming in again.
async function zoomTo(chapter, { landed = false } = {}) {
  const layout = mapLayout();
  const [leftPercent, topPercent] = mapPercent(chapter.lat, chapter.lon);
  const x = (leftPercent / 100) * layout.width;
  const y = (topPercent / 100) * layout.height;
  fillReceipt(chapter);
  mapStamp.innerHTML = Paper.placeStamp(chapter);
  mapStamp.style.setProperty("--stamp-tilt", `${Paper.tiltFor(chapter.id, 12)}deg`);
  mapLabel.hidden = true;
  scenes.map.classList.add("zoomed");
  if (landed) {
    setMapView(MAP_ZOOM, window.innerWidth * ZOOM_FOCUS_X - x * MAP_ZOOM, window.innerHeight * ZOOM_FOCUS_Y - y * MAP_ZOOM, false);
    show("map");
  } else {
    await sleep(300);
    setMapView(MAP_ZOOM, window.innerWidth * ZOOM_FOCUS_X - x * MAP_ZOOM, window.innerHeight * ZOOM_FOCUS_Y - y * MAP_ZOOM, true);
  }
  await sleep(RECEIPT_DELAY_MS);
  receipt.classList.add("shown");
  await sleep(STAMP_DELAY_MS);
  mapStamp.classList.add("pressed");
}

// --- Globe ---------------------------------------------------------------------------------

// The globe radius whose scale at its centre matches the zoomed flat map, in canvas pixels.
function landingRadius() {
  const pixelsPerDegree = (mapLayout().width * MAP_ZOOM) / 360;
  return pixelsPerDegree * (180 / Math.PI) * (globeCanvas.width / window.innerWidth);
}

async function flyOnGlobe(from, to) {
  fillLabel(scenes.globe.querySelector(".map-label"), {
    tabs: [{ text: stopNumber(to), highlight: true }, { text: "Next stop" }],
    title: to.name,
  });
  const places = locatedChapters().map(({ lat, lon }) => ({ lat, lon }));
  Globe.still(globeCanvas, { center: from, home: state.settings.home, places, to });
  show("globe");
  await sleep(1200);
  hiddenDuringFlight = document.hidden;
  const fps = await Globe.fly(globeCanvas, {
    from,
    to,
    home: state.settings.home,
    places,
    durationMs: FLIGHT_MS / SPEED,
    landingRadius: landingRadius(),
  });
  // A hidden tab pauses animation frames, which would read as a slow Pi.
  if (hiddenDuringFlight || params.get("globe") === "on") return;
  slowFlights = fps < MIN_GLOBE_FPS ? slowFlights + 1 : 0;
  if (slowFlights >= SLOW_FLIGHTS_BEFORE_FLAT_MAP) {
    globeEnabled = false;
    localStorage.setItem(GLOBE_PREFERENCE_KEY, "off");
    console.warn(`Globe ran at ${fps.toFixed(1)} fps; using the flat map only from now on.`);
  }
}

function distanceKm(a, b) {
  const toRad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * toRad) / 2) ** 2 +
    Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(((b.lon - a.lon) * toRad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

// --- Chapters ------------------------------------------------------------------------------

async function introduceChapter(chapter) {
  if (chapter.id === SOMEWHERE_ID) {
    fillLabel(scenes.title.querySelector(".map-label"), {
      tabs: [{ text: "Next roll" }],
      title: chapter.name,
      chips: [plural(chapter.photo_ids.length, "photo")],
    });
    show("title");
    await sleep(TITLE_CARD_MS);
    return;
  }
  // Two beats: the journey (globe flight, or the route on the flat map), then the place itself.
  const from = previousPlace || state.settings.home;
  if (globeEnabled && Globe.isReady() && from && distanceKm(from, chapter) >= MIN_FLIGHT_KM) {
    await flyOnGlobe(from, chapter);
    await showCorkboard(chapter, from, { reveal: false });
    await zoomTo(chapter, { landed: true });
  } else {
    await showCorkboard(chapter, from);
    await sleep(CORKBOARD_MS);
    await zoomTo(chapter);
  }
  await sleep(ZOOM_MS - RECEIPT_DELAY_MS - STAMP_DELAY_MS);
}

async function playChapter() {
  const chapter = nextChapter(previousPlace && previousPlace.id);
  await introduceChapter(chapter);
  if (chapter.lat !== null) previousPlace = { id: chapter.id, name: chapter.name, lat: chapter.lat, lon: chapter.lon };
  for (const photo of photosForVisit(chapter)) {
    await showPhoto(photo);
    await refresh();
    if (state.settings.mode !== "places" || state.show_card) return;
  }
}

async function playShuffle() {
  if (photosSinceOverview >= SHUFFLE_PHOTOS_BETWEEN_OVERVIEWS && locatedChapters().length > 0) {
    photosSinceOverview = 0;
    await showCorkboard(null, null);
    await sleep(OVERVIEW_MS);
    return;
  }
  if (await showPhoto(nextPhoto())) {
    photosSinceOverview++;
  } else {
    await sleep(500);
  }
}

// --- Card and empty state ------------------------------------------------------------------

async function showCard() {
  const { title, message, from } = state.card;
  scenes.card.querySelector(".card-title").textContent = title || "Merry Christmas";
  scenes.card.querySelector(".card-message").textContent = message || "";
  scenes.card.querySelector(".card-from").textContent = from ? `— ${from}` : "";
  scenes.card.querySelector(".postmark").innerHTML = Paper.stamp({
    shape: "circle",
    top: "Merry Christmas",
    middle: "25 Dec",
    bottom: "Darkroom post",
    ink: Paper.PEN_RED,
  });
  show("card");
  await sleep(CARD_MS);
  try {
    await fetch("/api/card/seen", { method: "POST" });
  } catch {
    // Offline server: the card will simply show again on the next loop.
  }
  state.show_card = false;
}

function showEmpty() {
  const { url, ip, port } = state.address || {};
  scenes.empty.querySelector(".empty-url").textContent = url || "darkroom.local";
  const portSuffix = port && port !== 80 ? `:${port}` : "";
  scenes.empty.querySelector(".empty-ip").textContent = ip ? `or http://${ip}${portSuffix}` : "";
  show("empty");
}

// Reloading while the server is down would strand the kiosk on Chromium's error page.
async function reloadIfServerUp() {
  try {
    const response = await fetch("/api/state?revision=", { cache: "no-store" });
    if (!response.ok) return false;
  } catch {
    return false;
  }
  location.reload();
  return true;
}

async function playOnce() {
  await refresh();
  if (state.show_card && state.card) {
    await showCard();
  } else if (state.photos.length === 0) {
    showEmpty();
    await sleep(EMPTY_POLL_MS);
  } else if (state.settings.mode === "shuffle") {
    await playShuffle();
  } else {
    await playChapter();
  }
}

async function run() {
  await Globe.load(MAP_BOUNDS).catch(() => {});
  let errors = 0;
  for (;;) {
    if (Date.now() - startedAt > RELOAD_AFTER_MS && (await reloadIfServerUp())) return;
    try {
      await playOnce();
      errors = 0;
    } catch (error) {
      console.error(error);
      errors++;
      if (errors >= ERRORS_BEFORE_RELOAD && (await reloadIfServerUp())) return;
      await sleep(ERROR_PAUSE_MS);
    }
  }
}

setInterval(async () => {
  if (Date.now() - lastProgress > STALLED_AFTER_MS) {
    await reloadIfServerUp();
    return;
  }
  fetch("/api/frame/alive", { method: "POST" }).catch(() => {});
}, HEARTBEAT_MS);

run();
