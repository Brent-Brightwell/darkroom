"use strict";

const POLL_MS = 5000;
const panel = document.getElementById("panel");
const hotspotTemplate = document.getElementById("hotspot-template");

let shownMode = null;
let joining = false;

function note(...lines) {
  return lines.map((html) => {
    const paragraph = document.createElement("p");
    paragraph.className = "note";
    paragraph.innerHTML = html;
    return paragraph;
  });
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
}

function signalLabel(signal) {
  return signal >= 70 ? "Strong" : signal >= 40 ? "Good" : "Weak";
}

function renderHotspot(status) {
  const view = hotspotTemplate.content.cloneNode(true);
  const error = view.querySelector(".error");
  const list = view.querySelector(".networks");
  const form = view.querySelector(".join");
  const ssidField = view.querySelector(".ssid-field");
  const ssidInput = view.querySelector(".ssid");
  const passwordField = view.querySelector(".password-field");
  const passwordInput = view.querySelector(".password");
  let chosen = null;

  error.hidden = !status.error;
  error.textContent = status.error || "";

  function choose(button, network) {
    for (const other of list.querySelectorAll("button")) other.classList.toggle("chosen", other === button);
    chosen = network;
    form.hidden = false;
    ssidField.hidden = network !== null;
    passwordField.hidden = network !== null && !network.secured;
    passwordInput.value = "";
    (network === null ? ssidInput : passwordInput).focus();
  }

  const options = [
    ...status.networks.map((network) => [network, escapeHtml(network.ssid), `${network.secured ? "🔒 " : ""}${signalLabel(network.signal)}`]),
    [null, "Other network…", ""],
  ];
  for (const [network, name, detail] of options) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.innerHTML = `<span>${name}</span><small>${detail}</small>`;
    button.addEventListener("click", () => choose(button, network));
    item.append(button);
    list.append(item);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const ssid = chosen ? chosen.ssid : ssidInput.value.trim();
    if (!ssid) return;
    joining = true;
    form.querySelector("button").disabled = true;
    const response = await fetch("/api/wifi/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ssid, password: passwordInput.value }),
    }).catch(() => null);
    if (response && !response.ok) {
      joining = false;
      form.querySelector("button").disabled = false;
      const body = await response.json().catch(() => ({}));
      error.hidden = false;
      error.textContent = body.error || "That didn't work. Try again.";
      return;
    }
    panel.replaceChildren(
      ...note(
        `Joining <b>${escapeHtml(ssid)}</b>…`,
        `The <b>${escapeHtml(status.setup_ssid)}</b> Wi-Fi will switch off now. Put your phone back on <b>${escapeHtml(ssid)}</b>, then open the address shown on the TV to add photos.`,
        `If <b>${escapeHtml(status.setup_ssid)}</b> comes back in a minute, the password was wrong: join it again to retry.`,
      ),
    );
  });

  panel.replaceChildren(view);
}

function renderOnline(status) {
  panel.replaceChildren(
    ...note(`The frame is on <b>${escapeHtml(status.ssid || "Wi-Fi")}</b>.`, "Moving it, or changed your Wi-Fi? Switch it to setup mode and pick the new network."),
  );
  const button = document.createElement("button");
  button.className = "primary";
  button.type = "button";
  button.textContent = "Change Wi-Fi";
  button.addEventListener("click", async () => {
    if (!confirm(`The frame will leave this Wi-Fi and put up its own "${status.setup_ssid}" network. Continue?`)) return;
    joining = true;
    await fetch("/api/wifi/hotspot", { method: "POST" }).catch(() => null);
    panel.replaceChildren(
      ...note(
        `On your phone, open Wi-Fi settings and join <b>${escapeHtml(status.setup_ssid)}</b>.`,
        "This page opens by itself once you're on it. If it doesn't, go to <b>http://10.42.0.1/setup</b>.",
      ),
    );
  });
  panel.append(button);
}

function render(status) {
  if (joining || status.mode === shownMode) return;
  shownMode = status.mode;
  if (status.mode === "hotspot") renderHotspot(status);
  else if (status.mode === "online") renderOnline(status);
  else if (status.mode === "connecting") panel.replaceChildren(...note("The frame is joining a network…"));
  else if (status.mode === "offline") {
    panel.replaceChildren(...note(`The frame isn't on Wi-Fi. Within a few minutes it puts up its own <b>${escapeHtml(status.setup_ssid)}</b> network: join it from your phone to pick a network.`));
  } else {
    panel.replaceChildren(...note("This computer's Wi-Fi isn't managed by Darkroom."));
  }
}

async function poll() {
  try {
    const response = await fetch("/api/wifi", { cache: "no-store" });
    if (response.ok) render(await response.json());
  } catch {
    // The frame is switching networks; keep the last screen.
  }
  setTimeout(poll, POLL_MS);
}

poll();
