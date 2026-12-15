"use strict";

// The passport on the phone page: a closed book in the stats line that opens into stamp pages, one per place.
const Passport = (() => {
  const STAMPS_PER_PAGE = 5;
  const SLOTS = [[30, 17], [69, 31], [31, 50], [68, 67], [33, 84]];
  const SEEN_KEY = "darkroom.passport.seen";
  const LIFT_MS = 420;
  const COVER_MS = 620;
  const TURN_STAGGER_MS = 70;
  const INK_MS = 180;
  const SWIPE_MIN_PX = 50;
  const EDGE_TAP = 0.28;
  const MRZ_LENGTH = 44;
  const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  const mini = button("pp-mini", "Open the passport");
  mini.innerHTML = `
    <span class="pp-mini-book">${crest()}<span class="pp-dot" hidden></span></span>
    <span class="pp-mini-label"><b>Passport</b><small>Tap to open</small></span>`;
  const miniBook = mini.querySelector(".pp-mini-book");
  const dot = mini.querySelector(".pp-dot");

  const overlay = document.createElement("div");
  overlay.className = "pp-overlay";
  overlay.hidden = true;
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-label", "Passport");
  overlay.innerHTML = `
    <div class="pp-backdrop"></div>
    <button type="button" class="pp-close" aria-label="Close the passport">✕</button>
    <div class="pp-stage">
      <div class="pp-book">
        <div class="pp-pages"></div>
        <div class="pp-cover" aria-hidden="true">
          <div class="pp-cover-front">
            <span class="pp-foil pp-foil-top">Darkroom</span>
            ${crest()}
            <span class="pp-foil pp-foil-bottom">Passport</span>
          </div>
          <div class="pp-cover-inside"></div>
        </div>
        <button type="button" class="pp-ribbon"></button>
      </div>
    </div>
    <input type="file" class="pp-photo-input" accept="image/*" hidden>`;
  document.body.append(overlay);

  const book = overlay.querySelector(".pp-book");
  const pagesBox = overlay.querySelector(".pp-pages");
  const ribbon = overlay.querySelector(".pp-ribbon");
  const photoInput = overlay.querySelector(".pp-photo-input");

  let pages = [];
  let current = 0;
  let newestPage = 0;
  let isOpen = false;
  let pending = null;
  let unseen = [];
  let places = [];
  let onStamp = () => {};
  let onPhoto = async () => null;
  let motion = Promise.resolve();

  function button(className, label) {
    const node = document.createElement("button");
    node.type = "button";
    node.className = className;
    node.setAttribute("aria-label", label);
    return node;
  }

  function esc(text) {
    return String(text).replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, reducedMotion.matches ? 0 : ms));

  function crest() {
    const blades = Array.from({ length: 6 }, (_, i) => {
      const a = (i * Math.PI) / 3;
      const b = a + 0.75;
      const inner = [14 * Math.cos(a), 14 * Math.sin(a)];
      const outer = [27 * Math.cos(b), 27 * Math.sin(b)];
      return `M${inner[0].toFixed(1)},${inner[1].toFixed(1)} L${outer[0].toFixed(1)},${outer[1].toFixed(1)}`;
    }).join(" ");
    const hexagon = Array.from({ length: 6 }, (_, i) => {
      const a = (i * Math.PI) / 3;
      return `${(14 * Math.cos(a)).toFixed(1)},${(14 * Math.sin(a)).toFixed(1)}`;
    }).join(" ");
    return `<svg class="pp-crest" viewBox="-36 -36 72 72" aria-hidden="true">
      <circle r="33" fill="none" stroke="currentColor" stroke-width="2.2"/>
      <circle r="27" fill="none" stroke="currentColor" stroke-width="1"/>
      <polygon points="${hexagon}" fill="none" stroke="currentColor" stroke-width="1.6"/>
      <path d="${blades}" stroke="currentColor" stroke-width="1.6" fill="none"/>
    </svg>`;
  }

  function readSeen() {
    try {
      const stored = JSON.parse(localStorage.getItem(SEEN_KEY));
      return Array.isArray(stored) ? new Set(stored) : null;
    } catch {
      return null;
    }
  }

  function writeSeen(ids) {
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify([...ids]));
    } catch {
      // Private browsing can refuse storage; the dot just comes back next visit.
    }
  }

  function day(isoDate) {
    if (!isoDate) return "—";
    const [year, month, dayOfMonth] = isoDate.split("-");
    return `${Number(dayOfMonth)} ${MONTHS[Number(month) - 1]} ${year}`;
  }

  function city(name) {
    return name ? name.split(",")[0] : "";
  }

  function mrzText(text) {
    return String(text)
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "<");
  }

  function mrzLine(text) {
    return text.slice(0, MRZ_LENGTH).padEnd(MRZ_LENGTH, "<");
  }

  function portraitHtml(photo, custom) {
    const image = photo ? `<img src="${esc(photo)}" alt="">` : "";
    const reset = custom ? `<button type="button" class="pp-photo-reset">Use newest</button>` : "";
    return `
      <button type="button" class="pp-portrait" aria-label="Choose a passport photo from your camera roll">${image}<span class="pp-portrait-busy">Developing…</span></button>
      <p class="pp-photo-actions"><span>Tap to change</span>${reset}</p>`;
  }

  function identityPage({ chapters, stats, home, photo, customPhoto }) {
    const dated = chapters.filter((chapter) => chapter.first_date);
    const issued = dated.length ? dated.map((chapter) => chapter.first_date).sort()[0] : null;
    const away = places.filter((chapter) => chapter.distance !== "home");
    const latest = [...(away.length ? away : places)].sort((a, b) => b.last_date.localeCompare(a.last_date))[0];
    const furthestKm = stats.furthest ? stats.furthest.km : 0;
    const homeCity = home ? city(home.name) : "";
    const fields = [
      ["Home / Domicile", homeCity || "Not set"],
      ["Issued / Délivré", day(issued)],
      ["Latest trip", latest ? `${city(latest.name)}, ${Paper.monthYear(latest.last_date)}` : "—"],
      ["Places", stats.places.toLocaleString()],
      ["Countries", stats.countries.toLocaleString()],
      ["Furthest", stats.furthest ? `${city(stats.furthest.name)}, ${furthestKm.toLocaleString()} km` : "—"],
    ];
    const issuedCode = issued ? issued.slice(2).replaceAll("-", "") : "000000";
    const line1 = mrzLine(`P<DRK${mrzText("Darkroom")}<<${mrzText(homeCity || "Nowhere")}`);
    const line2 = mrzLine(
      `${String(stats.places).padStart(3, "0")}PLC<${String(stats.countries).padStart(2, "0")}CTY<${issuedCode}<${String(furthestKm).padStart(5, "0")}KM`,
    );
    return `
      <section class="pp-page pp-identity">
        <header class="pp-id-head">
          <span>Darkroom</span>
          <span>Passport · Passeport</span>
        </header>
        <div class="pp-id-body">
          <div class="pp-photo">${portraitHtml(photo, customPhoto)}</div>
          <dl class="pp-fields">
            ${fields.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join("")}
          </dl>
        </div>
        <p class="pp-sign">${esc(homeCity ? `from ${homeCity}` : "the darkroom")}</p>
        <div class="pp-mrz">
          <p>${esc(line1)}</p>
          <p>${esc(line2)}</p>
          ${Paper.barcode(`${line1}${line2}`)}
        </div>
      </section>`;
  }

  function stampButton(chapter, slot) {
    const [x, y] = SLOTS[slot];
    const jitterX = Paper.tiltFor(`${chapter.id}:x`, 6);
    const jitterY = Paper.tiltFor(`${chapter.id}:y`, 4);
    const photosText = `${chapter.photo_ids.length} ${chapter.photo_ids.length === 1 ? "photo" : "photos"}`;
    const label = `${chapter.name}, ${photosText}. Show them on the wall.`;
    return `<button type="button" class="pp-stamp${unseen.includes(chapter.id) ? " unseen" : ""}" data-chapter="${esc(chapter.id)}"
      aria-label="${esc(label)}"
      style="left:${x + jitterX}%;top:${y + jitterY}%;--tilt:${Paper.tiltFor(chapter.id, 14)}deg">${Paper.placeStamp(chapter)}</button>`;
  }

  function visaPage(stamps, number) {
    const footer = stamps.length
      ? Paper.monthRange(
          stamps.map((chapter) => chapter.first_date).sort()[0],
          stamps.map((chapter) => chapter.last_date).sort().at(-1),
        )
      : "";
    const body = stamps.length
      ? stamps.map((chapter, slot) => stampButton(chapter, slot)).join("")
      : `<p class="pp-empty">No stamps yet</p>`;
    return `
      <section class="pp-page pp-visa">
        <header class="pp-visa-head">Visas</header>
        <div class="pp-visa-body">${body}</div>
        <footer class="pp-foot"><span>${esc(footer)}</span><span>${number}</span></footer>
      </section>`;
  }

  function render(data) {
    if (isOpen) {
      pending = data;
      return;
    }
    places = data.chapters.filter((chapter) => chapter.stop !== null).sort((a, b) => a.stop - b.stop);
    const ids = places.map((chapter) => chapter.id);
    let seen = readSeen();
    if (seen === null) {
      seen = new Set(ids);
      writeSeen(seen);
    }
    unseen = ids.filter((id) => !seen.has(id));
    dot.hidden = unseen.length === 0;
    mini.setAttribute("aria-label", unseen.length ? "Open the passport, new stamps inside" : "Open the passport");

    const visas = [];
    for (let start = 0; start < Math.max(places.length, 1); start += STAMPS_PER_PAGE) {
      visas.push(places.slice(start, start + STAMPS_PER_PAGE));
    }
    pagesBox.innerHTML = identityPage(data) + visas.map((stamps, index) => visaPage(stamps, index + 2)).join("");
    pages = [...pagesBox.querySelectorAll(".pp-page")];
    pages.forEach((page, index) => (page.style.zIndex = pages.length - index));
    newestPage = pages.length - 1;
    current = Math.min(current, newestPage);
  }

  function goTo(index, { instant = false } = {}) {
    const target = Math.max(0, Math.min(index, pages.length - 1));
    const step = target > current ? 1 : -1;
    const distance = Math.abs(target - current);
    pages.forEach((page, i) => {
      const order = step > 0 ? i - current : current - 1 - i;
      const moving = order >= 0 && order < distance;
      page.style.transition = instant ? "none" : "";
      page.style.transitionDelay = !instant && moving ? `${order * TURN_STAGGER_MS}ms` : "";
      page.classList.toggle("turned", i < target);
      page.setAttribute("aria-hidden", i === target ? "false" : "true");
    });
    current = target;
    if (instant) pagesBox.offsetWidth;
    updateRibbon();
  }

  function updateRibbon() {
    const atFront = current === 0;
    ribbon.setAttribute("aria-label", atFront ? "Jump to the newest stamps" : "Jump to the front");
    ribbon.classList.toggle("at-front", atFront);
  }

  function miniTransform() {
    book.style.transform = "";
    const from = miniBook.getBoundingClientRect();
    const to = book.getBoundingClientRect();
    const scale = from.height / to.height;
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    return `translate(${dx}px, ${dy}px) scale(${scale}) rotate(-4deg)`;
  }

  function queue(step) {
    motion = motion.then(step, step);
    return motion;
  }

  function open() {
    return queue(async () => {
      if (isOpen) return;
      isOpen = true;
      history.pushState({ ...history.state, passport: true }, "", location.hash);
      const firstUnseen = pages.findIndex((page) => page.querySelector(".pp-stamp.unseen"));
      overlay.hidden = false;
      document.body.classList.add("passport-open");
      goTo(firstUnseen === -1 ? newestPage : firstUnseen, { instant: true });
      book.classList.remove("open");
      book.style.transition = "none";
      book.style.transform = miniTransform();
      mini.classList.add("lifted");
      book.offsetWidth;
      book.style.transition = "";
      overlay.classList.add("shown");
      book.style.transform = "";
      await wait(LIFT_MS);
      book.classList.add("open");
      await wait(COVER_MS);
      pressUnseen();
      overlay.querySelector(".pp-close").focus({ preventScroll: true });
    });
  }

  function pressUnseen() {
    if (unseen.length === 0) return;
    for (const stamp of pagesBox.querySelectorAll(".pp-stamp.unseen")) stamp.classList.add("pressed");
    writeSeen(new Set(places.map((chapter) => chapter.id)));
    unseen = [];
    dot.hidden = true;
  }

  function close({ fromHistory = false } = {}) {
    return queue(async () => {
      if (!isOpen) return;
      if (!fromHistory && history.state && history.state.passport) history.back();
      book.classList.remove("open");
      await wait(COVER_MS);
      book.style.transform = miniTransform();
      overlay.classList.remove("shown");
      await wait(LIFT_MS);
      overlay.hidden = true;
      book.style.transform = "";
      mini.classList.remove("lifted");
      document.body.classList.remove("passport-open");
      isOpen = false;
      for (const stamp of pagesBox.querySelectorAll(".pp-stamp")) stamp.classList.remove("unseen", "pressed", "inked");
      if (pending) {
        const data = pending;
        pending = null;
        render(data);
      }
    });
  }

  async function changePhoto(file) {
    const slot = pagesBox.querySelector(".pp-photo");
    slot.classList.add("busy");
    try {
      const result = await onPhoto(file);
      if (result) slot.innerHTML = portraitHtml(result.photo, result.custom);
    } catch (error) {
      alert(error.message);
    }
    slot.classList.remove("busy");
  }

  photoInput.addEventListener("change", () => {
    const [file] = photoInput.files;
    photoInput.value = "";
    if (file) changePhoto(file);
  });

  async function pickStamp(stamp) {
    stamp.classList.add("inked");
    await wait(INK_MS);
    await close({ fromHistory: true });
    onStamp(stamp.dataset.chapter);
  }

  mini.addEventListener("click", () => open());
  overlay.querySelector(".pp-backdrop").addEventListener("click", () => close());
  overlay.querySelector(".pp-close").addEventListener("click", () => close());
  ribbon.addEventListener("click", () => goTo(current === 0 ? newestPage : 0));

  pagesBox.addEventListener("click", (event) => {
    const stamp = event.target.closest(".pp-stamp");
    if (stamp) {
      pickStamp(stamp);
      return;
    }
    if (event.target.closest(".pp-photo.busy")) return;
    if (event.target.closest(".pp-portrait")) {
      photoInput.click();
      return;
    }
    if (event.target.closest(".pp-photo-reset")) {
      changePhoto(null);
      return;
    }
    const box = pagesBox.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width;
    if (x > 1 - EDGE_TAP) goTo(current + 1);
    else if (x < EDGE_TAP) goTo(current - 1);
  });

  let swipeStart = null;
  pagesBox.addEventListener("touchstart", (event) => (swipeStart = event.touches[0]), { passive: true });
  pagesBox.addEventListener("touchend", (event) => {
    if (!swipeStart) return;
    const dx = event.changedTouches[0].clientX - swipeStart.clientX;
    const dy = event.changedTouches[0].clientY - swipeStart.clientY;
    swipeStart = null;
    if (Math.abs(dx) >= SWIPE_MIN_PX && Math.abs(dx) > Math.abs(dy)) {
      event.preventDefault();
      goTo(current + (dx < 0 ? 1 : -1));
    }
  });

  document.addEventListener("keydown", (event) => {
    if (!isOpen) return;
    if (event.key === "Escape") close();
    if (event.key === "ArrowRight") goTo(current + 1);
    if (event.key === "ArrowLeft") goTo(current - 1);
  });

  return {
    mini,
    render,
    close,
    get isOpen() {
      return isOpen;
    },
    onStamp(handler) {
      onStamp = handler;
    },
    onPhoto(handler) {
      onPhoto = handler;
    },
  };
})();
