"use strict";

const PHOTO_MS = 12000;
const PHOTOS_PER_CHAPTER = 8;
const CORKBOARD_MS = 3500;
const FLIGHT_MS = 5000;
const ZOOM_MS = 6500;
const TITLE_CARD_MS = 6000;
const OVERVIEW_MS = 9000;
const SHUFFLE_PHOTOS_BETWEEN_OVERVIEWS = 10;
const CARD_MS = 40000;
const EMPTY_POLL_MS = 5000;
const MAP_ZOOM = 3.2;
const MAX_THUMBNAIL_PINS = 40;
const MIN_FLIGHT_KM = 300;
const MIN_GLOBE_FPS = 15;
const SOMEWHERE_ID = "somewhere";
// Chromium on a Pi slowly leaks memory over days of slideshow; a periodic reload keeps it fresh.
const RELOAD_AFTER_MS = 6 * 60 * 60 * 1000;
const GLOBE_PREFERENCE_KEY = "darkroom.globe";

// Must match the bounds used by tools/build_map.py.
const MAP_BOUNDS = { west: -180, east: 180, north: 84, south: -58 };
const MAP_UNITS_PER_DEGREE = 10;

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
const pinLayer = scenes.map.querySelector(".pins");
const routePath = scenes.map.querySelector(".route");
const globeCanvas = scenes.globe.querySelector("canvas");

const params = new URLSearchParams(location.search);
const SPEED = Number(params.get("speed")) || 1;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms / SPEED));

const startedAt = Date.now();
const knownIds = new Set();
let state = { revision: null, photos: [], chapters: [], stats: null, settings: { mode: "places" }, address: {} };
let photoQueue = [];
let chapterQueue = [];
const chapterCursors = new Map();
let currentSlide = "a";
let previousPlace = null;
let photosSinceOverview = 0;
let globeEnabled = params.get("globe") === "on" || localStorage.getItem(GLOBE_PREFERENCE_KEY) !== "off";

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
}

function formatKm(km) {
  return `${km.toLocaleString("en-US")} km`;
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count.toLocaleString("en-US")} ${count === 1 ? singular : pluralForm}`;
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
  if (next.unchanged) return;

  const isFirstLoad = knownIds.size === 0;
  const arrivals = next.photos
    .filter((photo) => !knownIds.has(photo.id))
    .sort((a, b) => a.added.localeCompare(b.added));
  arrivals.forEach((photo) => knownIds.add(photo.id));
  state = next;
  if (isFirstLoad || arrivals.length === 0) return;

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
  slide.querySelector(".meta").textContent = [photo.location && photo.location.name, photo.stock_name]
    .filter(Boolean)
    .join("  ·  ");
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

function hashTilt(id) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return (Math.abs(hash) % 13) - 6;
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
      pin.style.setProperty("--tilt", `${hashTilt(chapter.id)}deg`);
      const image = document.createElement("img");
      image.src = cover.thumb;
      image.alt = "";
      pin.append(image);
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

function setMapLabel(kicker, place, detail) {
  scenes.map.querySelector(".map-kicker").textContent = kicker;
  scenes.map.querySelector(".map-place").textContent = place;
  scenes.map.querySelector(".map-date").textContent = detail;
  scenes.map.querySelector(".map-label").hidden = !place;
}

function renderStats() {
  const stats = state.stats;
  if (!stats) return;
  const parts = [plural(stats.photos, "photo"), plural(stats.places, "place"), plural(stats.countries, "country", "countries")];
  if (stats.furthest) parts.push(`furthest: ${stats.furthest.name.split(",")[0]}, ${formatKm(stats.furthest.km)}`);
  scenes.map.querySelector(".map-count").textContent = parts.join("  ·  ");
}

function chapterDetail(chapter) {
  const parts = [plural(chapter.photo_ids.length, "photo")];
  if (chapter.km_from_home !== null && chapter.km_from_home !== undefined) {
    parts.push(chapter.km_from_home < 50 ? "home" : `${formatKm(chapter.km_from_home)} from home`);
  }
  return parts.join("  ·  ");
}

async function showCorkboard(focus, from) {
  const layout = mapLayout();
  setMapView(1, layout.worldX, layout.worldY, false);
  renderPins(focus && focus.id);
  renderRoute(from, focus);
  renderStats();
  if (focus) {
    setMapLabel("Next stop", focus.name, chapterDetail(focus));
  } else {
    setMapLabel("The whole map", "Everywhere so far", "");
  }
  show("map");
}

async function zoomTo(chapter) {
  const layout = mapLayout();
  const [leftPercent, topPercent] = mapPercent(chapter.lat, chapter.lon);
  const x = (leftPercent / 100) * layout.width;
  const y = (topPercent / 100) * layout.height;
  setMapLabel("You are here", chapter.name, chapterDetail(chapter));
  await sleep(300);
  setMapView(MAP_ZOOM, window.innerWidth / 2 - x * MAP_ZOOM, window.innerHeight * 0.56 - y * MAP_ZOOM, true);
}

// --- Globe ---------------------------------------------------------------------------------

async function flyOnGlobe(from, to) {
  scenes.globe.querySelector(".map-place").textContent = to.name;
  const places = locatedChapters().map(({ lat, lon }) => ({ lat, lon }));
  Globe.still(globeCanvas, { center: from, home: state.settings.home, places });
  show("globe");
  await sleep(1200);
  const fps = await Globe.fly(globeCanvas, {
    from,
    to,
    home: state.settings.home,
    places,
    durationMs: FLIGHT_MS / SPEED,
  });
  if (fps < MIN_GLOBE_FPS && params.get("globe") !== "on") {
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
    scenes.title.querySelector(".title-name").textContent = chapter.name;
    scenes.title.querySelector(".title-detail").textContent = plural(chapter.photo_ids.length, "photo");
    show("title");
    await sleep(TITLE_CARD_MS);
    return;
  }
  const from = previousPlace || state.settings.home;
  await showCorkboard(chapter, from);
  await sleep(CORKBOARD_MS);
  if (globeEnabled && Globe.isReady() && from && distanceKm(from, chapter) >= MIN_FLIGHT_KM) {
    await flyOnGlobe(from, chapter);
    await showCorkboard(chapter, from);
  }
  await zoomTo(chapter);
  await sleep(ZOOM_MS);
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

async function run() {
  await Globe.load(MAP_BOUNDS).catch(() => {});
  for (;;) {
    if (Date.now() - startedAt > RELOAD_AFTER_MS) {
      location.reload();
      return;
    }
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
}

run();
