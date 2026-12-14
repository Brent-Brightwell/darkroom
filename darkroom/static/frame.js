"use strict";

const PHOTO_MS = 12000;
const MAP_MS = 15000;
const MAP_SETTLE_MS = 1800;
const CARD_MS = 40000;
const EMPTY_POLL_MS = 5000;
const PHOTOS_BETWEEN_MAPS = 6;
const MAP_ZOOM = 3.2;
// Chromium on a Pi slowly leaks memory over days of slideshow; a periodic reload keeps it fresh.
const RELOAD_AFTER_MS = 6 * 60 * 60 * 1000;

// Must match the bounds used by tools/build_map.py.
const MAP_BOUNDS = { west: -180, east: 180, north: 84, south: -58 };

const PIN_SVG = `<svg viewBox="-12 -12 24 24" aria-hidden="true">
  <circle r="10" fill="#f3e9d2" stroke="currentColor" stroke-width="1.6"/>
  <path d="M0 -9 L2.4 0 L0 9 L-2.4 0Z" fill="currentColor"/>
  <path d="M-9 0 L0 2.4 L9 0 L0 -2.4Z" fill="currentColor" opacity=".55"/>
</svg>`;

const scenes = {
  a: document.getElementById("slide-a"),
  b: document.getElementById("slide-b"),
  map: document.getElementById("map-scene"),
  card: document.getElementById("card-scene"),
  empty: document.getElementById("empty-scene"),
};
const mapCanvas = scenes.map.querySelector(".map-canvas");
const pinLayer = scenes.map.querySelector(".pins");

const startedAt = Date.now();
const knownIds = new Set();
let state = { photos: [], card: null, show_card: false, address: {} };
let queue = [];
let currentSlide = "a";
let lastLocatedPhoto = null;
let photosSinceMap = 0;

const SPEED = Number(new URLSearchParams(location.search).get("speed")) || 1;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms / SPEED));

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function formatMonth(isoDate) {
  if (!isoDate) return "";
  const [year, month] = isoDate.split("-").map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

function show(name) {
  for (const [key, element] of Object.entries(scenes)) {
    element.classList.toggle("active", key === name);
  }
}

async function refresh() {
  let next;
  try {
    const response = await fetch("/api/state", { cache: "no-store" });
    if (!response.ok) return;
    next = await response.json();
  } catch {
    return;
  }
  const isFirstLoad = knownIds.size === 0;
  const arrivals = next.photos
    .filter((photo) => !knownIds.has(photo.id))
    .sort((a, b) => a.added.localeCompare(b.added));
  arrivals.forEach((photo) => knownIds.add(photo.id));
  if (!isFirstLoad) queue.unshift(...arrivals.map((photo) => photo.id));
  state = next;
}

function photoById(id) {
  return state.photos.find((photo) => photo.id === id);
}

function nextPhoto() {
  for (;;) {
    if (queue.length === 0) queue = shuffle(state.photos.map((photo) => photo.id));
    const photo = photoById(queue.shift());
    if (photo) return photo;
  }
}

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
  if (photo.location) lastLocatedPhoto = photo;
  await sleep(PHOTO_MS);
  return true;
}

function project(lat, lon, width, height) {
  const { west, east, north, south } = MAP_BOUNDS;
  return [((lon - west) / (east - west)) * width, ((north - lat) / (north - south)) * height];
}

function setMapView(zoom, x, y) {
  mapCanvas.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  mapCanvas.style.setProperty("--zoom", zoom);
}

function uniqueLocations(photos) {
  const byKey = new Map();
  for (const photo of photos) {
    const { lat, lon } = photo.location;
    byKey.set(`${lat.toFixed(2)},${lon.toFixed(2)}`, photo.location);
  }
  return [...byKey.values()];
}

function renderPins(locations, focus) {
  pinLayer.replaceChildren(
    ...locations.map((location) => {
      const pin = document.createElement("div");
      const { west, east, north, south } = MAP_BOUNDS;
      pin.className = "pin";
      pin.classList.toggle("current", location.lat === focus.lat && location.lon === focus.lon);
      pin.style.left = `${((location.lon - west) / (east - west)) * 100}%`;
      pin.style.top = `${((north - location.lat) / (north - south)) * 100}%`;
      pin.innerHTML = PIN_SVG;
      return pin;
    }),
  );
}

async function showMap() {
  const located = state.photos.filter((photo) => photo.location);
  if (located.length === 0) return;
  const focusPhoto =
    (lastLocatedPhoto && photoById(lastLocatedPhoto.id)) || located[located.length - 1];
  const focus = focusPhoto.location;

  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const { west, east, north, south } = MAP_BOUNDS;
  const width = viewportWidth * 0.94;
  const height = width * ((north - south) / (east - west));
  mapCanvas.style.width = `${width}px`;
  mapCanvas.style.height = `${height}px`;

  mapCanvas.classList.add("no-transition");
  setMapView(1, (viewportWidth - width) / 2, (viewportHeight - height) / 2 + viewportHeight * 0.05);
  const locations = uniqueLocations(located);
  renderPins(locations, focus);
  void mapCanvas.offsetWidth;
  mapCanvas.classList.remove("no-transition");

  scenes.map.querySelector(".map-place").textContent = focus.name;
  scenes.map.querySelector(".map-date").textContent = formatMonth(focusPhoto.taken);
  scenes.map.querySelector(".map-count").textContent =
    `${locations.length} ${locations.length === 1 ? "place" : "places"} on the map`;

  show("map");
  await sleep(MAP_SETTLE_MS);
  const [x, y] = project(focus.lat, focus.lon, width, height);
  setMapView(MAP_ZOOM, viewportWidth / 2 - x * MAP_ZOOM, viewportHeight * 0.56 - y * MAP_ZOOM);
  await sleep(MAP_MS - MAP_SETTLE_MS);
}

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
    } else if (photosSinceMap >= PHOTOS_BETWEEN_MAPS && state.photos.some((p) => p.location)) {
      photosSinceMap = 0;
      await showMap();
    } else if (await showPhoto(nextPhoto())) {
      photosSinceMap++;
    } else {
      await sleep(500);
    }
  }
}

run();
