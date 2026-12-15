"use strict";

// A vintage orthographic globe drawn on a half-resolution canvas (a Pi 3B can't fill 1080p at a
// usable frame rate). Back-hemisphere points are pinned to the globe's edge instead of clipped,
// which keeps filled country shapes closed without a full clipping implementation.
const Globe = (() => {
  const DEG = Math.PI / 180;
  const UNITS_PER_DEGREE = 10; // Matches tools/build_map.py.
  const LAND_FILL = "#f3e8cd";
  const COLORS = {
    paper: "#efe4cc",
    ocean: "#d6ddda",
    land: LAND_FILL,
    coast: "#151723",
    graticule: "rgba(21, 23, 35, 0.18)",
    route: "#151723",
    pin: "#151723",
    home: "#151723",
    destination: "#fee422",
  };

  let rings = [];

  async function load(bounds) {
    const svg = await (await fetch("/static/world.svg")).text();
    const match = svg.match(new RegExp(`<path d="([^"]+)" fill="${LAND_FILL}"`));
    if (!match) return;
    rings = match[1]
      .split("Z")
      .filter(Boolean)
      .map((ring) => {
        const points = ring.replace(/^M/, "").split("L");
        const packed = new Float64Array(points.length * 3);
        points.forEach((point, i) => {
          const [x, y] = point.split(",").map(Number);
          const lat = (bounds.north - y / UNITS_PER_DEGREE) * DEG;
          packed[i * 3] = (x / UNITS_PER_DEGREE + bounds.west) * DEG;
          packed[i * 3 + 1] = Math.sin(lat);
          packed[i * 3 + 2] = Math.cos(lat);
        });
        return packed;
      });
  }

  function toVector(lat, lon) {
    const phi = lat * DEG;
    const lambda = lon * DEG;
    return [Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi)];
  }

  function toLatLon([x, y, z]) {
    return { lat: Math.asin(Math.max(-1, Math.min(1, z))) / DEG, lon: Math.atan2(y, x) / DEG };
  }

  function slerp(a, b, t) {
    const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    const omega = Math.acos(dot);
    if (omega < 1e-6) return a;
    const s = Math.sin(omega);
    const wa = Math.sin((1 - t) * omega) / s;
    const wb = Math.sin(t * omega) / s;
    return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb];
  }

  function greatCircle(from, to, steps = 64) {
    const a = toVector(from.lat, from.lon);
    const b = toVector(to.lat, to.lon);
    return Array.from({ length: steps + 1 }, (_, i) => toLatLon(slerp(a, b, i / steps)));
  }

  function makeView(center, radius, width, height) {
    const phi0 = center.lat * DEG;
    return {
      lon0: center.lon * DEG,
      sin0: Math.sin(phi0),
      cos0: Math.cos(phi0),
      radius,
      cx: width / 2,
      cy: height * 0.6,
    };
  }

  // Returns [screenX, screenY, visible]; hidden points are pushed onto the edge of the disc.
  function project(view, lon, sinLat, cosLat) {
    const dl = lon - view.lon0;
    const cosDl = Math.cos(dl);
    let x = cosLat * Math.sin(dl);
    let y = view.cos0 * sinLat - view.sin0 * cosLat * cosDl;
    const visible = view.sin0 * sinLat + view.cos0 * cosLat * cosDl >= 0;
    if (!visible) {
      const length = Math.hypot(x, y) || 1;
      x /= length;
      y /= length;
    }
    return [view.cx + view.radius * x, view.cy - view.radius * y, visible];
  }

  function projectLatLon(view, lat, lon) {
    const phi = lat * DEG;
    return project(view, lon * DEG, Math.sin(phi), Math.cos(phi));
  }

  function drawLand(ctx, view) {
    ctx.beginPath();
    for (const ring of rings) {
      let anyVisible = false;
      const count = ring.length / 3;
      const points = new Array(count);
      for (let i = 0; i < count; i++) {
        points[i] = project(view, ring[i * 3], ring[i * 3 + 1], ring[i * 3 + 2]);
        anyVisible = anyVisible || points[i][2];
      }
      // A ring entirely on the far side would collapse into a sliver along the edge.
      if (!anyVisible) continue;
      ctx.moveTo(points[0][0], points[0][1]);
      for (let i = 1; i < count; i++) ctx.lineTo(points[i][0], points[i][1]);
      ctx.closePath();
    }
    ctx.fillStyle = COLORS.land;
    ctx.fill();
    ctx.lineWidth = 0.8;
    ctx.strokeStyle = COLORS.coast;
    ctx.stroke();
  }

  function strokeVisible(ctx, view, points) {
    let drawing = false;
    for (const { lat, lon } of points) {
      const [x, y, visible] = projectLatLon(view, lat, lon);
      if (!visible) {
        drawing = false;
      } else if (drawing) {
        ctx.lineTo(x, y);
      } else {
        ctx.moveTo(x, y);
        drawing = true;
      }
    }
  }

  function drawGraticule(ctx, view) {
    ctx.beginPath();
    for (let lon = -180; lon < 180; lon += 30) {
      strokeVisible(ctx, view, Array.from({ length: 37 }, (_, i) => ({ lat: -90 + i * 5, lon })));
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      strokeVisible(ctx, view, Array.from({ length: 73 }, (_, i) => ({ lat, lon: -180 + i * 5 })));
    }
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = 0.6;
    ctx.strokeStyle = COLORS.graticule;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function drawPin(ctx, view, place, color, size) {
    const [x, y, visible] = projectLatLon(view, place.lat, place.lon);
    if (!visible) return;
    ctx.beginPath();
    ctx.arc(x, y, size, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.paper;
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, size * 0.4, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }

  function drawDestination(ctx, view, place) {
    const [x, y, visible] = projectLatLon(view, place.lat, place.lon);
    if (!visible) return;
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.destination;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = COLORS.coast;
    ctx.stroke();
  }

  function draw(ctx, view, overlay) {
    const { width, height } = ctx.canvas;
    ctx.fillStyle = COLORS.paper;
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.beginPath();
    ctx.arc(view.cx, view.cy, view.radius, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.ocean;
    ctx.fill();
    ctx.clip();
    drawGraticule(ctx, view);
    drawLand(ctx, view);

    if (overlay.route.length > 1) {
      ctx.beginPath();
      strokeVisible(ctx, view, overlay.route);
      ctx.setLineDash([7, 6]);
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = COLORS.route;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    for (const place of overlay.places) drawPin(ctx, view, place, COLORS.pin, 3.5);
    if (overlay.home) drawPin(ctx, view, overlay.home, COLORS.home, 5);
    if (overlay.from) drawPin(ctx, view, overlay.from, COLORS.route, 5);
    if (overlay.head) drawPin(ctx, view, overlay.head, COLORS.route, 6);
    if (overlay.to) drawDestination(ctx, view, overlay.to);

    const shade = ctx.createRadialGradient(
      view.cx - view.radius * 0.35, view.cy - view.radius * 0.35, view.radius * 0.1,
      view.cx, view.cy, view.radius,
    );
    shade.addColorStop(0, "rgba(255, 252, 240, 0.3)");
    shade.addColorStop(0.7, "rgba(0, 0, 0, 0)");
    shade.addColorStop(1, "rgba(21, 23, 35, 0.3)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();

    ctx.beginPath();
    ctx.arc(view.cx, view.cy, view.radius, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = COLORS.coast;
    ctx.stroke();
  }

  const LANDING_STARTS = 0.6;
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  // Spins from one place to another while drawing the route, then descends to landingRadius so the
  // last frame can crossfade into a zoomed flat map. Resolves with the measured frame rate.
  function fly(canvas, { from, to, home, places, durationMs, landingRadius }) {
    const ctx = canvas.getContext("2d");
    const route = greatCircle(from, to);
    const start = toVector(from.lat, from.lon);
    const end = toVector(to.lat, to.lon);
    const baseRadius = canvas.height * 0.37;
    const finalRadius = landingRadius || baseRadius;
    let frames = 0;

    return new Promise((resolve) => {
      const startedAt = performance.now();
      function frame(now) {
        const t = Math.min(1, (now - startedAt) / durationMs);
        const eased = easeInOut(t);
        const center = toLatLon(slerp(start, end, eased));
        // Pull back slightly mid-flight, like a plane climbing, so more of the route is in view.
        const cruising = baseRadius * (1 - 0.15 * Math.sin(Math.PI * eased));
        const landing = easeInOut(Math.max(0, (t - LANDING_STARTS) / (1 - LANDING_STARTS)));
        const radius = cruising + (finalRadius - cruising) * landing;
        const view = makeView(center, radius, canvas.width, canvas.height);
        const travelled = route.slice(0, Math.max(2, Math.round(eased * (route.length - 1)) + 1));
        draw(ctx, view, { route: travelled, places, home, from, to, head: travelled[travelled.length - 1] });
        frames++;
        if (t < 1) {
          requestAnimationFrame(frame);
        } else {
          resolve(frames / ((performance.now() - startedAt) / 1000));
        }
      }
      requestAnimationFrame(frame);
    });
  }

  function still(canvas, { center, home, places, to }) {
    const view = makeView(center, canvas.height * 0.37, canvas.width, canvas.height);
    draw(canvas.getContext("2d"), view, { route: [], places, home, from: null, to, head: null });
  }

  return { load, fly, still, greatCircle, isReady: () => rings.length > 0 };
})();
