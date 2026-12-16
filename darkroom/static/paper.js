"use strict";

// Stationery shared by the TV and the phone: passport stamps, barcodes, pen marks and receipt notes.
// Everything is plain SVG built once per render, so the Pi only ever composites finished layers.
const Paper = (() => {
  const INKS = ["#2f7f7a", "#b5532f", "#b8862b", "#2b3f73"];
  const PEN_RED = "#c62f22";
  const SHAPES = ["circle", "octagon", "rectangle"];
  const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  const DISPLAY_FONT = `font-family="Darkroom Gothic, Arial Narrow, sans-serif"`;
  // League Gothic glyphs average a little under half an em wide.
  const GLYPH_WIDTH_EM = 0.46;
  const NOTES = {
    home: ["home sweet home", "local legend", "no passport needed"],
    nearby: ["day trip!", "close to home", "good weekend"],
    far: ["worth it", "again soon", "would go back", "long way from home"],
  };

  let nextId = 0;

  function hash(text) {
    let value = 2166136261;
    for (const char of String(text)) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
    return value >>> 0;
  }

  function random(seed) {
    let state = hash(seed) || 1;
    return () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 4294967296;
    };
  }

  function escape(text) {
    return String(text).replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
  }

  function fitSize(text, baseSize, maxWidth) {
    return Math.min(baseSize, maxWidth / (Math.max(1, text.length) * GLYPH_WIDTH_EM));
  }

  function monthYear(isoDate) {
    if (!isoDate) return "";
    const [year, month] = isoDate.split("-");
    return `${MONTHS[Number(month) - 1]} ${year}`;
  }

  function monthRange(first, last) {
    const start = monthYear(first);
    const end = monthYear(last);
    return start === end ? start : `${start} – ${end}`;
  }

  function inkFor(seed) {
    return INKS[hash(seed) % INKS.length];
  }

  function shapeFor(seed) {
    return SHAPES[hash(`${seed}:shape`) % SHAPES.length];
  }

  function tiltFor(seed, range) {
    return (hash(`${seed}:tilt`) % (range * 2 + 1)) - range;
  }

  function wornMask(id, rng, width, height) {
    const holes = Array.from({ length: 70 }, () => {
      const x = (rng() - 0.5) * width;
      const y = (rng() - 0.5) * height;
      const r = 0.3 + rng() * 1.2;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="#000"/>`;
    }).join("");
    return `<mask id="${id}"><rect x="${-width / 2}" y="${-height / 2}" width="${width}" height="${height}" fill="#fff"/>${holes}</mask>`;
  }

  function text(content, x, y, size, extra = "") {
    return `<text x="${x}" y="${y}" font-size="${size.toFixed(1)}" text-anchor="middle" ${DISPLAY_FONT} fill="currentColor" ${extra}>${escape(content)}</text>`;
  }

  function circleBody(id, top, middle, bottom) {
    const topSize = fitSize(top, 15, 100);
    const bottomSize = fitSize(bottom, 11, 90);
    return `
      <circle r="55" fill="none" stroke="currentColor" stroke-width="3.5"/>
      <circle r="50" fill="none" stroke="currentColor" stroke-width="1.2"/>
      <path id="${id}-top" d="M-35,0 A35,35 0 0 1 35,0" fill="none"/>
      <path id="${id}-bottom" d="M-46,0 A46,46 0 0 0 46,0" fill="none"/>
      <text font-size="${topSize.toFixed(1)}" ${DISPLAY_FONT} fill="currentColor" letter-spacing="1"><textPath href="#${id}-top" startOffset="50%" text-anchor="middle">${escape(top)}</textPath></text>
      <text font-size="${bottomSize.toFixed(1)}" ${DISPLAY_FONT} fill="currentColor" letter-spacing="1"><textPath href="#${id}-bottom" startOffset="50%" text-anchor="middle">${escape(bottom)}</textPath></text>
      <path d="M-27,-13 H27 M-27,17 H27" stroke="currentColor" stroke-width="1.2"/>
      ${text(middle, 0, 9, fitSize(middle, 17, 54))}`;
  }

  function octagonBody(top, middle, bottom) {
    const points = (radius) =>
      Array.from({ length: 8 }, (_, i) => {
        const angle = Math.PI / 8 + (i * Math.PI) / 4;
        return `${(radius * Math.cos(angle)).toFixed(1)},${(radius * Math.sin(angle)).toFixed(1)}`;
      }).join(" ");
    return `
      <polygon points="${points(57)}" fill="none" stroke="currentColor" stroke-width="3.5"/>
      <polygon points="${points(49)}" fill="none" stroke="currentColor" stroke-width="1.2"/>
      ${text(bottom, 0, -20, fitSize(bottom, 11, 70), 'letter-spacing="1"')}
      ${text(top, 0, 10, fitSize(top, 26, 78))}
      <path d="M-34,18 H34" stroke="currentColor" stroke-width="1.2"/>
      ${text(middle, 0, 34, fitSize(middle, 12, 60), 'letter-spacing="1"')}`;
  }

  function rectangleBody(top, middle, bottom) {
    return `
      <rect x="-68" y="-42" width="136" height="84" rx="5" fill="none" stroke="currentColor" stroke-width="3.5"/>
      <rect x="-61" y="-35" width="122" height="70" rx="2" fill="none" stroke="currentColor" stroke-width="1.2"/>
      ${text(bottom, 0, -18, fitSize(bottom, 11, 100), 'letter-spacing="2"')}
      ${text(top, 0, 10, fitSize(top, 28, 110))}
      ${text(middle, 0, 28, fitSize(middle, 12, 90), 'letter-spacing="2"')}`;
  }

  // top is the big word (a city), middle a date, bottom a small line (a country).
  function stamp({ top, middle = "", bottom = "", seed = top, shape = shapeFor(seed), ink = inkFor(seed) }) {
    const id = `stamp-${nextId++}`;
    const rng = random(seed);
    const wide = shape === "rectangle";
    const width = wide ? 144 : 120;
    const height = wide ? 92 : 120;
    const body =
      shape === "circle"
        ? circleBody(id, top.toUpperCase(), middle.toUpperCase(), bottom.toUpperCase())
        : shape === "octagon"
          ? octagonBody(top.toUpperCase(), middle.toUpperCase(), bottom.toUpperCase())
          : rectangleBody(top.toUpperCase(), middle.toUpperCase(), bottom.toUpperCase());
    return `<svg class="stamp-art" viewBox="${-width / 2} ${-height / 2} ${width} ${height}" style="color:${ink}" aria-hidden="true">
      <defs>${wornMask(`${id}-worn`, rng, width, height)}</defs>
      <g mask="url(#${id}-worn)">${body}</g>
    </svg>`;
  }

  function placeStamp(chapter) {
    const [city] = chapter.name.split(",");
    return stamp({ top: city, middle: monthYear(chapter.last_date), bottom: chapter.state || chapter.country || "", seed: chapter.id });
  }

  function barcode(seed) {
    const rng = random(`${seed}:barcode`);
    let x = 0;
    let bars = "";
    while (x < 180) {
      const width = 1 + Math.floor(rng() * 3.5);
      if (rng() > 0.35) bars += `<rect x="${x}" y="0" width="${width}" height="40"/>`;
      x += width + 1 + Math.floor(rng() * 2.5);
    }
    return `<svg class="barcode" viewBox="0 0 ${x} 40" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>`;
  }

  // A loose hand-drawn loop that overshoots its start, like a pen circling something on paper.
  function penCircle() {
    return `<svg class="pen-circle" viewBox="0 0 100 50" preserveAspectRatio="none" aria-hidden="true">
      <path d="M12,40 C2,26 18,6 52,5 C84,4 99,16 96,28 C93,42 66,48 42,47 C18,46 4,36 8,22 C11,14 22,9 34,8"
        fill="none" stroke="${PEN_RED}" stroke-width="2.4" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    </svg>`;
  }

  function noteFor(distance) {
    const notes = NOTES[distance] || NOTES.far;
    return notes[Math.floor(Math.random() * notes.length)];
  }

  return { stamp, placeStamp, barcode, penCircle, noteFor, monthYear, monthRange, tiltFor, PEN_RED };
})();
