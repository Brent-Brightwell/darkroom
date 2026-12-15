"use strict";

const SURPRISE = "surprise";
const SEARCH_DEBOUNCE_MS = 250;
const MAX_STAMPS = 12;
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
const gallery = document.getElementById("gallery");
const photoCount = document.getElementById("photo-count");
const cardButton = document.getElementById("card-button");
const printTemplate = document.getElementById("print-template");
const storageLine = document.getElementById("storage");
const statsLine = document.getElementById("stats");
const stampRow = document.getElementById("stamps");
const devReceipt = document.getElementById("dev-receipt");
const devDate = document.getElementById("dev-date");
const devStamp = document.getElementById("dev-stamp");
const tearOff = document.getElementById("tear-off");
const modePicker = document.getElementById("mode-picker");
const homeName = document.getElementById("home-name");
const homeSearch = document.getElementById("home-search");
const homeResults = document.getElementById("home-results");

let stocks = [];
let cardIsFull = false;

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

function renderStockPicker() {
  const choices = [{ key: SURPRISE, name: "Surprise me" }, ...stocks];
  stockPicker.replaceChildren(
    ...choices.map((stock, index) => {
      const label = document.createElement("label");
      label.className = "stock";
      label.dataset.key = stock.key;
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "stock";
      radio.value = stock.key;
      radio.checked = index === 0;
      const name = document.createElement("span");
      name.textContent = stock.name;
      label.append(radio, name);
      return label;
    }),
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
  await loadGallery();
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

function stockOptions(currentKey) {
  const placeholder = new Option("Re-develop as…", "");
  return [
    placeholder,
    ...stocks.filter((stock) => stock.key !== currentKey).map((stock) => new Option(stock.name, stock.key)),
  ];
}

function renderPrint(photo) {
  const print = printTemplate.content.firstElementChild.cloneNode(true);
  const find = (selector) => print.querySelector(selector);

  find("img").src = photo.thumb;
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
  await loadGallery();
}

async function loadGallery() {
  loadStorage();
  const state = await api("/api/state");
  const photos = [...state.photos].reverse();
  photoCount.textContent = photos.length ? `(${photos.length})` : "";
  cardButton.hidden = !state.card;
  renderStats(state.stats);
  renderStamps(state.chapters);
  renderSettings(state.settings);
  if (photos.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-gallery";
    empty.textContent = "Nothing on the wall yet. Develop a roll above.";
    gallery.replaceChildren(empty);
    return;
  }
  gallery.replaceChildren(...photos.map(renderPrint));
}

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
  const parts = [
    statElement(stats.photos, "photo", "photos"),
    statElement(stats.places, "place", "places"),
    statElement(stats.countries, "country", "countries"),
  ];
  if (stats.furthest) {
    const furthest = element("span", "circled", `Furthest: ${stats.furthest.name.split(",")[0]}, ${stats.furthest.km.toLocaleString()} km`);
    furthest.insertAdjacentHTML("beforeend", Paper.penCircle());
    parts.push(furthest);
  }
  statsLine.replaceChildren(...parts);
}

function stampElement(html, seed) {
  const stamp = element("div", "stamp");
  stamp.style.setProperty("--tilt", `${Paper.tiltFor(seed, 10)}deg`);
  stamp.innerHTML = html;
  return stamp;
}

function renderStamps(chapters) {
  const places = chapters
    .filter((chapter) => chapter.stop !== null)
    .sort((a, b) => b.last_date.localeCompare(a.last_date));
  const stamps = places.slice(0, MAX_STAMPS).map((chapter) => stampElement(Paper.placeStamp(chapter), chapter.id));
  const extra = places.length - MAX_STAMPS;
  if (extra > 0) {
    const more = Paper.stamp({ shape: "circle", top: "More stamps", middle: `+${extra}`, bottom: "Darkroom", ink: "#151723" });
    stamps.push(stampElement(more, "more"));
  }
  stampRow.replaceChildren(...stamps);
}

function renderSettings(settings) {
  const radio = modePicker.querySelector(`input[value="${settings.mode}"]`);
  if (radio) radio.checked = true;
  homeName.textContent = settings.home ? settings.home.name : "(not set)";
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
  await loadGallery();
});

(async () => {
  stocks = await api("/api/stocks");
  renderStockPicker();
  await loadGallery();
})();
