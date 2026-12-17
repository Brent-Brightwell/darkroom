"use strict";

const SURPRISE = "surprise";
const SEARCH_DEBOUNCE_MS = 250;
const STAMP_HOLD_MS = 1500;
const SEND_AWAY_MS = 1300;

const form = document.getElementById("develop-form");
const photoInput = document.getElementById("photo-input");
const fileCount = document.getElementById("file-count");
const stockPicker = document.getElementById("stock-picker");
const captionInput = document.getElementById("caption-input");
const stampInput = document.getElementById("stamp-input");
const developButton = document.getElementById("develop-button");
const progressList = document.getElementById("progress");
const grid = document.getElementById("grid");
const emptyWall = document.getElementById("empty-wall");
const tabBar = document.getElementById("tab-bar");
const wallBadge = document.getElementById("wall-badge");
const selectButton = document.getElementById("select-button");
const selectAllButton = document.getElementById("select-all");
const bulkBar = document.getElementById("bulk-bar");
const bulkStatus = document.getElementById("bulk-status");
const bulkPlaceButton = document.getElementById("bulk-place");
const bulkPlaceEditor = document.getElementById("bulk-place-editor");
const bulkRedevelop = document.getElementById("bulk-redevelop");
const bulkDelete = document.getElementById("bulk-delete");
const detail = document.getElementById("detail");
const detailBody = document.getElementById("detail-body");
const detailPosition = document.getElementById("detail-position");
const photoCount = document.getElementById("photo-count");
const cardButton = document.getElementById("card-button");
const printTemplate = document.getElementById("print-template");
const storageLine = document.getElementById("storage");
const statsLine = document.getElementById("stats");
const placeFilterChip = document.getElementById("place-filter");
const placeFilterText = document.getElementById("place-filter-text");
const devReceipt = document.getElementById("dev-receipt");
const devDate = document.getElementById("dev-date");
const devStamp = document.getElementById("dev-stamp");
const tearOff = document.getElementById("tear-off");
const modePicker = document.getElementById("mode-picker");
const homeName = document.getElementById("home-name");
const homeSearch = document.getElementById("home-search");
const homeResults = document.getElementById("home-results");

const TABS = ["develop", "wall"];
const SHEET_SLIDE_MS = 280;
const SWIPE_MIN_PX = 50;
const NO_PLACE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7Z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 3l16 18" stroke="currentColor" stroke-width="2.2"/></svg>`;

let stocks = [];
let cardIsFull = false;
let photos = [];
let wallPhotos = [];
let chapters = [];
let placeFilter = null;
let currentTab = "develop";
let seenIds = null;
let selecting = false;
const selected = new Set();
let detailId = null;
let bulkBusy = false;

async function api(path, options = {}) {
  const response = await fetch(path, options);
  if (!response.ok) {
    let message = `Something went wrong (${response.status}).`;
    try {
      message = (await response.json()).error || message;
    } catch {
      // Non-JSON error body: keep the generic message.
    }
    throw new Error(message);
  }
  return response.status === 204 ? null : response.json();
}

function patchPhoto(id, changes) {
  return api(`/api/photos/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(changes),
  });
}

function stockChoice(stock, checked) {
  const label = document.createElement("label");
  label.className = stock.original ? "stock stock-original" : "stock";
  label.dataset.key = stock.key;
  const radio = document.createElement("input");
  radio.type = "radio";
  radio.name = "stock";
  radio.value = stock.key;
  radio.checked = checked;
  const name = document.createElement("span");
  if (stock.original) {
    name.append(element("strong", "", "No film"), element("small", "", "Keep the photo as it is, no simulation"));
  } else {
    name.textContent = stock.name;
  }
  label.append(radio, name);
  return label;
}

function renderStockPicker() {
  const films = [{ key: SURPRISE, name: "Surprise me" }, ...stocks.filter((stock) => !stock.original)];
  const originals = stocks.filter((stock) => stock.original);
  stockPicker.replaceChildren(
    ...films.map((stock, index) => stockChoice(stock, index === 0)),
    ...originals.map((stock) => stockChoice(stock, false)),
  );
}

function selectedStock() {
  const value = form.querySelector('input[name="stock"]:checked').value;
  return value === SURPRISE ? "" : value;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function setReceiptLine(item, text, status, className = "") {
  item.className = className;
  item.replaceChildren(element("span", "item", text), element("span", "leader"), element("span", "status", status));
}

function addReceiptLine(text, status) {
  const item = element("li");
  setReceiptLine(item, text, status);
  progressList.append(item);
  return item;
}

function selectedStockName() {
  const key = selectedStock();
  const stock = stocks.find((candidate) => candidate.key === key);
  return stock ? stock.name : "Surprise";
}

function openReceipt(count) {
  const today = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  devDate.textContent = `${today} · ${count} ${count === 1 ? "print" : "prints"}`;
  progressList.replaceChildren();
  devStamp.classList.remove("pressed");
  devStamp.replaceChildren();
  devReceipt.classList.remove("torn", "away");
  devReceipt.style.removeProperty("--away-distance");
  devReceipt.hidden = false;
}

// The finished receipt gets stamped, then slides up off the screen as if fed into the TV.
async function sendReceiptToWall() {
  devReceipt.classList.add("torn");
  devStamp.innerHTML = Paper.stamp({
    shape: "rectangle",
    top: "The wall",
    middle: devDate.textContent.split(" · ")[0],
    bottom: "Sent to",
    ink: Paper.PEN_RED,
  });
  devStamp.classList.add("pressed");
  await wait(STAMP_HOLD_MS);
  devReceipt.style.setProperty("--away-distance", `${-(devReceipt.getBoundingClientRect().bottom + 60)}px`);
  devReceipt.classList.add("away");
  await wait(SEND_AWAY_MS);
  devReceipt.hidden = true;
}

async function developRoll(event) {
  event.preventDefault();
  const files = [...photoInput.files];
  if (files.length === 0) return;
  developButton.disabled = true;
  openReceipt(files.length);
  let failures = 0;

  // One at a time: developing is CPU-heavy on a Pi 3B and parallel uploads just queue anyway.
  for (const file of files) {
    const item = addReceiptLine(`1× ${selectedStockName()} · ${file.name}`, "Developing…");
    const body = new FormData();
    body.append("photo", file);
    body.append("stock", selectedStock());
    body.append("caption", captionInput.value);
    body.append("stamp", stampInput.checked ? "1" : "0");
    try {
      const photo = await api("/api/photos", { method: "POST", body });
      const place = photo.location ? photo.location.name.split(",")[0] : "no place found";
      setReceiptLine(item, `1× ${photo.stock_name} · ${place}`, "✓ On the wall", "done");
    } catch (error) {
      failures++;
      setReceiptLine(item, `1× ${file.name}`, `✗ ${error.message}`, "failed");
    }
  }

  photoInput.value = "";
  captionInput.value = "";
  updateFileCount();
  await loadState();
  // Leave a receipt with errors on screen so they can be read; tear-off dismisses it.
  if (failures === 0) await sendReceiptToWall();
}

function updateFileCount() {
  const count = photoInput.files.length;
  fileCount.textContent = count === 0 ? "Nothing selected" : `${count} ${count === 1 ? "photo" : "photos"} ready`;
  developButton.disabled = count === 0 || cardIsFull;
}

function formatGigabytes(bytes) {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

async function loadStorage() {
  const storage = await api("/api/storage");
  cardIsFull = storage.full;
  storageLine.classList.toggle("full", storage.full);
  storageLine.textContent = storage.full
    ? "The memory card is full. Delete some photos to make room for new ones."
    : `${formatGigabytes(storage.free_bytes)} free · room for about ${storage.room_for.toLocaleString()} more photos`;
  updateFileCount();
}

function stockOptions(currentKey, label = "Re-develop as…") {
  const placeholder = new Option(label, "");
  return [
    placeholder,
    ...stocks.filter((stock) => stock.key !== currentKey).map((stock) => new Option(stock.name, stock.key)),
  ];
}

function renderPrint(photo) {
  const print = printTemplate.content.firstElementChild.cloneNode(true);
  const find = (selector) => print.querySelector(selector);

  find("img").src = photo.image;
  find(".print-stock").textContent = photo.stock_name;
  find(".place-name").textContent = photo.location ? photo.location.name : "";
  find(".place-edit").textContent = photo.location ? "Change place" : "Add place";
  find(".place-remove").hidden = !photo.location;

  const caption = find(".print-caption");
  caption.value = photo.caption;
  caption.addEventListener("change", () => runOnPrint(print, () => patchPhoto(photo.id, { caption: caption.value })));

  const redevelop = find(".print-redevelop");
  redevelop.replaceChildren(...stockOptions(photo.stock));
  redevelop.addEventListener("change", () => {
    if (redevelop.value) runOnPrint(print, () => patchPhoto(photo.id, { stock: redevelop.value }));
  });

  find(".print-delete").addEventListener("click", () => {
    if (confirm("Delete this photo from the frame? This can't be undone.")) {
      runOnPrint(print, () => api(`/api/photos/${photo.id}`, { method: "DELETE" }));
    }
  });

  const editor = find(".place-editor");
  find(".place-edit").addEventListener("click", () => {
    editor.hidden = !editor.hidden;
    if (!editor.hidden) find(".place-search").focus();
  });
  find(".place-remove").addEventListener("click", () =>
    runOnPrint(print, () => patchPhoto(photo.id, { location: null })),
  );
  wirePlaceSearch(find(".place-search"), find(".place-results"), (location) =>
    runOnPrint(print, () => patchPhoto(photo.id, { location })),
  );

  return print;
}

function wirePlaceSearch(input, results, onPick) {
  let timer;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const query = input.value.trim();
      if (query.length < 2) {
        results.replaceChildren();
        return;
      }
      const places = await api(`/api/places?q=${encodeURIComponent(query)}`);
      if (input.value.trim() !== query) return;
      if (places.length === 0) {
        results.replaceChildren(element("li", "no-matches", "No matches. Try just the city name, or type lat, lon."));
        return;
      }
      results.replaceChildren(
        ...places.map(({ detail, ...place }) => {
          const item = element("li");
          const button = element("button", "", detail || place.name);
          button.type = "button";
          button.addEventListener("click", () => onPick(place));
          item.append(button);
          return item;
        }),
      );
    }, SEARCH_DEBOUNCE_MS);
  });
}

async function runOnPrint(print, action) {
  if (print.classList.contains("busy")) return;
  print.classList.add("busy");
  for (const control of print.querySelectorAll("input, select, button")) control.disabled = true;
  try {
    await action();
  } catch (error) {
    alert(error.message);
  }
  await loadState();
}

async function loadState() {
  loadStorage();
  const state = await api("/api/state");
  photos = [...state.photos].reverse();
  if (seenIds === null) seenIds = new Set(photos.map((photo) => photo.id));
  photoCount.textContent = photos.length ? `(${photos.length})` : "";
  cardButton.hidden = !state.card;
  chapters = state.chapters;
  renderStats(state.stats);
  if (state.stats) Passport.render({ chapters, stats: state.stats, home: state.settings.home, ...passportPhoto(state.settings) });
  renderSettings(state.settings);
  if (placeFilter && !filteredChapter()) placeFilter = null;
  refreshWallPhotos();
  for (const id of [...selected]) if (!photoIndex(id)) selected.delete(id);
  renderGrid();
  renderWallBadge();
  if (detailId !== null) renderDetail();
}

function filteredChapter() {
  return chapters.find((chapter) => chapter.id === placeFilter) || null;
}

function refreshWallPhotos() {
  const chapter = filteredChapter();
  if (!chapter) {
    wallPhotos = photos;
    placeFilterChip.hidden = true;
    return;
  }
  const ids = new Set(chapter.photo_ids);
  wallPhotos = photos.filter((photo) => ids.has(photo.id));
  const count = `${wallPhotos.length} ${wallPhotos.length === 1 ? "photo" : "photos"}`;
  const city = chapter.name.split(",")[0];
  placeFilterText.textContent = `${city} · ${count}`;
  placeFilterChip.setAttribute("aria-label", `Showing ${count} from ${city}. Show every photo.`);
  placeFilterChip.hidden = false;
}

function setPlaceFilter(chapterId) {
  placeFilter = chapterId;
  history.replaceState({ placeFilter: chapterId }, "", "#wall");
  setSelecting(false);
  refreshWallPhotos();
  showTab("wall", { remember: false });
}

function clearPlaceFilter() {
  if (placeFilter === null) return;
  placeFilter = null;
  if (history.state && history.state.placeFilter) history.replaceState(null, "", location.hash);
  setSelecting(false);
  refreshWallPhotos();
  renderGrid();
}

placeFilterChip.addEventListener("click", clearPlaceFilter);
Passport.onStamp(setPlaceFilter);

function passportPhoto(settings) {
  if (settings.passport_photo) return { photo: `/media/passport/photo.jpg?v=${settings.passport_photo}`, customPhoto: true };
  return { photo: photos[0] ? photos[0].thumb : null, customPhoto: false };
}

Passport.onPhoto(async (file) => {
  let settings;
  if (file) {
    const body = new FormData();
    body.append("photo", file);
    settings = await api("/api/passport-photo", { method: "POST", body });
  } else {
    settings = await api("/api/passport-photo", { method: "DELETE" });
  }
  loadState();
  const { photo, customPhoto } = passportPhoto(settings);
  return { photo, custom: customPhoto };
});

function photoIndex(id) {
  const index = wallPhotos.findIndex((photo) => photo.id === id);
  return index === -1 ? null : index + 1;
}

// --- Tabs ----------------------------------------------------------------------------------

function showTab(name, { remember = true } = {}) {
  currentTab = TABS.includes(name) ? name : "develop";
  for (const tab of TABS) document.getElementById(`${tab}-tab`).hidden = tab !== currentTab;
  for (const button of tabBar.querySelectorAll("button")) {
    button.classList.toggle("active", button.dataset.tab === currentTab);
  }
  if (remember) history.replaceState(history.state, "", `#${currentTab}`);
  if (currentTab === "wall") {
    loadState();
  } else {
    setSelecting(false);
  }
  window.scrollTo(0, 0);
}

function renderWallBadge() {
  if (currentTab === "wall") photos.forEach((photo) => seenIds.add(photo.id));
  const fresh = photos.filter((photo) => !seenIds.has(photo.id)).length;
  wallBadge.hidden = fresh === 0;
  wallBadge.textContent = fresh;
}

tabBar.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-tab]");
  if (!button) return;
  clearPlaceFilter();
  showTab(button.dataset.tab);
});

// --- Grid and selection --------------------------------------------------------------------

function renderGrid() {
  emptyWall.hidden = photos.length > 0;
  selectButton.hidden = wallPhotos.length === 0;
  grid.classList.toggle("selecting", selecting);
  grid.replaceChildren(
    ...wallPhotos.map((photo) => {
      const cell = element("button", "cell");
      cell.type = "button";
      cell.dataset.id = photo.id;
      cell.classList.toggle("selected", selected.has(photo.id));
      cell.setAttribute("aria-label", photo.location ? photo.location.name : "Photo with no place");
      const image = element("img");
      image.src = photo.thumb;
      image.alt = "";
      image.loading = "lazy";
      cell.append(image);
      const badges = element("span", "badges");
      if (!photo.location) badges.insertAdjacentHTML("beforeend", `<span class="badge no-place" title="No place">${NO_PLACE_ICON}</span>`);
      if (photo.instant) badges.append(element("span", "badge instant"));
      if (badges.childElementCount) cell.append(badges);
      cell.append(element("span", "check"));
      return cell;
    }),
  );
  renderBulkBar();
}

grid.addEventListener("click", (event) => {
  const cell = event.target.closest(".cell");
  if (!cell) return;
  if (selecting) {
    if (selected.has(cell.dataset.id)) selected.delete(cell.dataset.id);
    else selected.add(cell.dataset.id);
    cell.classList.toggle("selected", selected.has(cell.dataset.id));
    renderBulkBar();
  } else {
    openDetail(cell.dataset.id);
  }
});

function setSelecting(on) {
  if (bulkBusy) return;
  selecting = on;
  selected.clear();
  bulkPlaceEditor.hidden = true;
  selectButton.textContent = on ? "Cancel" : "Select";
  selectAllButton.hidden = !on;
  tabBar.hidden = on;
  bulkBar.hidden = !on;
  document.body.classList.toggle("selecting", on);
  renderGrid();
}

function renderBulkBar() {
  if (!selecting || bulkBusy) return;
  const count = selected.size;
  bulkStatus.textContent = count === 0 ? "Tap photos to select them" : `${count} selected`;
  for (const control of [bulkPlaceButton, bulkRedevelop, bulkDelete]) control.disabled = count === 0;
  selectAllButton.textContent = count === wallPhotos.length && count > 0 ? "Deselect all" : "Select all";
}

selectButton.addEventListener("click", () => setSelecting(!selecting));

selectAllButton.addEventListener("click", () => {
  const everything = selected.size === wallPhotos.length;
  selected.clear();
  if (!everything) wallPhotos.forEach((photo) => selected.add(photo.id));
  renderGrid();
});

// Bulk actions reuse the single-photo requests one at a time; the Pi develops one photo at a time anyway.
async function runBulk(verb, request) {
  const ids = wallPhotos.filter((photo) => selected.has(photo.id)).map((photo) => photo.id);
  if (ids.length === 0) return;
  bulkBusy = true;
  for (const control of bulkBar.querySelectorAll("button, select, input")) control.disabled = true;
  const failures = [];
  for (const [index, id] of ids.entries()) {
    bulkStatus.textContent = `${verb} ${index + 1} of ${ids.length}…`;
    try {
      await request(id);
    } catch (error) {
      failures.push(error.message);
    }
  }
  bulkBusy = false;
  for (const control of bulkBar.querySelectorAll("button, select, input")) control.disabled = false;
  if (failures.length) alert(`${failures.length} of ${ids.length} didn't work: ${failures[0]}`);
  setSelecting(false);
  await loadState();
}

bulkDelete.addEventListener("click", () => {
  const count = selected.size;
  const noun = count === 1 ? "photo" : `${count} photos`;
  if (confirm(`Delete ${noun} from the frame? This can't be undone.`)) {
    runBulk("Deleting", (id) => api(`/api/photos/${id}`, { method: "DELETE" }));
  }
});

bulkRedevelop.addEventListener("change", () => {
  const stock = bulkRedevelop.value;
  bulkRedevelop.value = "";
  if (stock) runBulk("Re-developing", (id) => patchPhoto(id, { stock }));
});

bulkPlaceButton.addEventListener("click", () => {
  bulkPlaceEditor.hidden = !bulkPlaceEditor.hidden;
  if (!bulkPlaceEditor.hidden) document.getElementById("bulk-place-search").focus();
});

document.getElementById("bulk-place-remove").addEventListener("click", () =>
  runBulk("Removing place from", (id) => patchPhoto(id, { location: null })),
);

wirePlaceSearch(
  document.getElementById("bulk-place-search"),
  document.getElementById("bulk-place-results"),
  (location) => runBulk("Setting place on", (id) => patchPhoto(id, { location })),
);

// --- Detail view ---------------------------------------------------------------------------

function openDetail(id) {
  detailId = id;
  renderDetail();
  if (!history.state || !history.state.detail) history.pushState({ ...history.state, detail: true }, "", location.hash);
  detail.hidden = false;
  document.body.classList.add("sheet-open");
  requestAnimationFrame(() => detail.classList.add("open"));
}

function closeDetail({ fromHistory = false } = {}) {
  if (detailId === null) return;
  detailId = null;
  detail.classList.remove("open");
  document.body.classList.remove("sheet-open");
  setTimeout(() => {
    if (detailId === null) detail.hidden = true;
  }, SHEET_SLIDE_MS);
  if (!fromHistory && history.state && history.state.detail) history.back();
}

function renderDetail() {
  const position = photoIndex(detailId);
  if (position === null) {
    // The photo was deleted: show the one that took its place, or close when the wall is empty.
    if (wallPhotos.length === 0) {
      closeDetail();
      return;
    }
    detailId = wallPhotos[Math.min(detailPosition.dataset.position || 1, wallPhotos.length) - 1].id;
    renderDetail();
    return;
  }
  detailPosition.dataset.position = position;
  detailPosition.textContent = `${position} of ${wallPhotos.length}`;
  document.getElementById("detail-prev").disabled = position === 1;
  document.getElementById("detail-next").disabled = position === wallPhotos.length;
  detailBody.replaceChildren(renderPrint(wallPhotos[position - 1]));
}

function stepDetail(offset) {
  const position = photoIndex(detailId);
  const next = wallPhotos[position - 1 + offset];
  if (next) {
    detailId = next.id;
    renderDetail();
  }
}

document.getElementById("detail-prev").addEventListener("click", () => stepDetail(-1));
document.getElementById("detail-next").addEventListener("click", () => stepDetail(1));
document.getElementById("detail-close").addEventListener("click", () => closeDetail());

window.addEventListener("popstate", (event) => {
  const state = event.state || {};
  if (!state.detail) closeDetail({ fromHistory: true });
  if (!state.passport) Passport.close({ fromHistory: true });
  if (!state.placeFilter) clearPlaceFilter();
  const tab = location.hash.slice(1);
  if (TABS.includes(tab) && tab !== currentTab) showTab(tab, { remember: false });
});

document.addEventListener("keydown", (event) => {
  if (detailId === null || event.target.matches("input, select")) return;
  if (event.key === "Escape") closeDetail();
  if (event.key === "ArrowLeft") stepDetail(-1);
  if (event.key === "ArrowRight") stepDetail(1);
});

let swipeStart = null;
detailBody.addEventListener("touchstart", (event) => {
  if (event.target.closest(".print-image")) swipeStart = event.touches[0];
}, { passive: true });
detailBody.addEventListener("touchend", (event) => {
  if (!swipeStart) return;
  const dx = event.changedTouches[0].clientX - swipeStart.clientX;
  const dy = event.changedTouches[0].clientY - swipeStart.clientY;
  swipeStart = null;
  if (Math.abs(dx) >= SWIPE_MIN_PX && Math.abs(dx) > Math.abs(dy)) stepDetail(dx < 0 ? 1 : -1);
});

cardButton.addEventListener("click", async () => {
  await api("/api/card/show", { method: "POST" });
  cardButton.textContent = "Card is on its way to the TV ✓";
  setTimeout(() => (cardButton.textContent = "Show the Christmas card"), 4000);
});

photoInput.addEventListener("change", updateFileCount);
tearOff.addEventListener("click", () => (devReceipt.hidden = true));
form.addEventListener("submit", developRoll);

function statElement(count, singular, plural) {
  const stat = element("span");
  stat.append(element("b", "", count.toLocaleString()), count === 1 ? singular : plural);
  return stat;
}

function renderStats(stats) {
  if (!stats || stats.photos === 0) {
    statsLine.replaceChildren();
    return;
  }
  const counts = element("span", "stats-counts");
  counts.append(
    statElement(stats.photos, "photo", "photos"),
    statElement(stats.places, "place", "places"),
    statElement(stats.countries, "country", "countries"),
  );
  const parts = [counts];
  if (stats.furthest) {
    const furthest = element("span", "circled", `Furthest: ${stats.furthest.name.split(",")[0]}, ${stats.furthest.km.toLocaleString()} km`);
    furthest.insertAdjacentHTML("beforeend", Paper.penCircle());
    parts.push(furthest);
  }
  parts.push(Passport.mini);
  statsLine.replaceChildren(...parts);
}

function renderSettings(settings) {
  const radio = modePicker.querySelector(`input[value="${settings.mode}"]`);
  if (radio) radio.checked = true;
  homeName.textContent = settings.home ? settings.home.name : "(not set)";
}

async function renderWifi() {
  try {
    const status = await api("/api/wifi");
    document.getElementById("wifi-name").textContent = status.ssid || "";
    document.getElementById("wifi-field").hidden = status.mode !== "online";
  } catch {
    // Wi-Fi status is optional: without it the row stays hidden.
  }
}

function saveSettings(changes) {
  return api("/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(changes),
  });
}

modePicker.addEventListener("change", (event) => saveSettings({ mode: event.target.value }));

wirePlaceSearch(homeSearch, homeResults, async (place) => {
  await saveSettings({ home: place });
  homeSearch.value = "";
  homeResults.replaceChildren();
  await loadState();
});

(async () => {
  // A reload while a photo was open leaves its history entry behind; closing would then leave the page.
  if (history.state) history.replaceState(null, "", location.hash);
  stocks = await api("/api/stocks");
  renderStockPicker();
  bulkRedevelop.replaceChildren(...stockOptions(null, "Re-develop as…"));
  await loadState();
  showTab(location.hash.slice(1), { remember: false });
  renderWifi();
})();
