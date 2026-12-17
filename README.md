# Darkroom

A Raspberry Pi 3B photo frame for a TV. Photos uploaded from a phone get "developed" in a vintage
film stock (Kodachrome 64, Portra 400, Tri-X 400, Polaroid, CineStill 800T), or kept as they are
with no film, and join a slideshow.
Photos are grouped into places: the frame flies a globe to each place, shows a trip receipt and a
passport stamp, then plays that place's photos. Everything runs offline on the Pi.

- `http://darkroom.local/`: upload page (phone)
- `http://darkroom.local/frame`: slideshow (TV, opened by the kiosk at boot)

## Develop on the Mac

```bash
uv sync
uv run darkroom serve --port 8000
```

Open `http://localhost:8000` to upload and `http://localhost:8000/frame?speed=4` to watch the
slideshow at 4x speed. Photos are stored in `var/` (git-ignored).

## Preload photos and the Christmas card

Copy `startup/startup.example.json` to `startup/startup.json`, put the photos next to it, then:

```bash
uv run darkroom startup startup/startup.json --reset
```

Per photo: `file` (required), `stock` (one of `kodachrome64`, `portra400`, `trix400`, `polaroid`,
`cinestill800t`, or `original` for no film; a random film if omitted), `caption`, `date` (`YYYY-MM-DD`, overrides EXIF), `stamp`
(date stamp, default `true`), and a location: `place` (a city search like `"Lisbon, Portugal"`)
or `lat`/`lon`. Without a location the photo's GPS data is used, if any. Places can be typed as
`"Portland, Oregon"`, `"Austin, TX"`, `"Calgary, AB"` or `"London, UK"`.

At the top level, `home` (a city, e.g. `"Calgary, Canada"`) sets home for distances, and `card`
(`title`, `message`, `from`) is the Christmas card shown when the frame first plays.

The whole file is checked before anything changes, so a typo never leaves a half-loaded frame.

Everything in `startup/` except the example is git-ignored, so personal photos and the card message
never reach GitHub.

## The Christmas card

Showing the card marks it seen. After testing the Pi, re-arm it right before gifting:

```bash
uv run darkroom card on      # or: off, status
```

## Set up the Pi

1. Flash **Raspberry Pi OS (64-bit)** (the standard desktop image, not "Full", which adds ~3 GB of
   office apps) using Raspberry Pi Imager. In its settings, set
   hostname `darkroom`, a username and password, your Wi-Fi, and enable SSH.
2. From the Mac: `./deploy/push.sh <user>@darkroom.local`
3. On the Pi (`ssh <user>@darkroom.local`): `cd ~/darkroom && ./deploy/install.sh`. It installs
   [uv](https://docs.astral.sh/uv/) if missing and builds `.venv` from `uv.lock`.
4. Load the startup photos with the command `install.sh` prints, then `sudo reboot`.
5. After testing, re-arm the card with the `card on` command `install.sh` prints.

`install.sh` creates `~/.config/labwc/autostart`, which replaces the system labwc autostart: no
taskbar or desktop is started, only the full-screen frame.

Print `docs/setup-card.html` (6x4in) and fill in the username and password for the gift box.

## Wi-Fi setup

`install.sh` also installs `darkroom-wifi.service`. When the frame can't reach any known network for
about 2.5 minutes, it puts up an open Wi-Fi called **Darkroom Setup** and the TV says to join it.
Phones that join are sent to `http://10.42.0.1/setup`, which lists the networks the frame saw and
asks for the password. A wrong password brings the hotspot back with an error. With nobody on the
hotspot, the frame retries its known networks every 10 minutes, in case the router was only
rebooting. The phone page's settings show the current Wi-Fi with a **Change Wi-Fi** link to the
same page, for moving the frame to a new network on purpose.

## Rebuilding the bundled map and city data

```bash
uv run python tools/build_map.py vendor/ne_110m_admin_0_countries.geojson
uv run python tools/build_places.py vendor/cities15000.txt vendor/countryInfo.txt vendor/admin1CodesASCII.txt
```

## Credits

- Map: [Natural Earth](https://www.naturalearthdata.com/), public domain.
- City data: [GeoNames](https://www.geonames.org/), CC BY 4.0.
- Fonts in `darkroom/static/fonts/`: Special Elite (Apache 2.0), Caveat and League Gothic (SIL OFL 1.1).
