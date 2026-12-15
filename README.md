# SkyWatch: live flights + ATC audio

A phone-first web app (PWA) in the style of Flightradar24. It shows live aircraft anywhere in the world. Tap a plane to see its callsign, registration, type, photo, altitude, speed, heading, squawk and route, plus a guess at which controller it's talking to. Tap an airport to see its tower, ground, approach and ATIS frequencies and play an ATC audio feed.

## What's in it

| Feature | How |
|---|---|
| Live aircraft worldwide | [airplanes.live](https://airplanes.live/api-guide/) or [adsb.lol](https://api.adsb.lol) (free ADS-B APIs), polled every 3–10 s. Planes move smoothly between updates. |
| Plane details, route line | [adsbdb](https://www.adsbdb.com): route by callsign, aircraft by ICAO hex. Route drawn as a great-circle line, flown track drawn in cyan. |
| Aircraft photos | [Planespotters.net public photo API](https://www.planespotters.net/photo/api), looked up by ICAO hex and then by registration, with adsbdb as a backup. Shows the photographer credit and a link back, as Planespotters requires, plus links to the plane's full galleries on Planespotters and JetPhotos. |
| Squawk codes | Shown on every plane. 7500 / 7600 / 7700 and emergencies turn red and are explained. |
| Airports + frequencies | 4,726 airports and 4,227 frequency lists from [OurAirports](https://ourairports.com/data/) (public domain), bundled in `airports.json`. |
| "Who is this plane talking to?" | Picks Ground / Tower / Approach / Center from position, height above the field, speed and climb or descent. If you saved a feed that matches, there's a Listen button. |
| ATC audio | Each airport lists its LiveATC feeds through your personal relay (see setup). Persistent player with lock-screen controls. You can also paste your own feeds. |
| Map styles | Dark, Streets (OpenStreetMap/CARTO) and Satellite (Esri World Imagery). Tap the layers button. |
| Search | Airports (ICAO, IATA, name, city) and flights in view (callsign, registration, hex). |
| Offline shell | Service worker caches the app and airport data. |
| Demo mode | Settings → Demo traffic. Fake planes, so the app works with no network. |

## Run it locally

```bash
cd skywatch
python3 -m http.server 8000      # then open http://localhost:8000
```

## One-time setup (about 10 minutes, free)

### 1. Put the app on GitHub Pages
1. Push this folder to a GitHub repository (e.g. `skywatch`).
2. Repository → **Settings → Pages** → Source: **Deploy from a branch** → `main` / `(root)` → Save.
3. After about a minute the app is at `https://<your-username>.github.io/skywatch/`.
4. Open it on your phone. iPhone: Safari → Share → **Add to Home Screen**. Android: Chrome → ⋮ → **Install app**.

That alone gives you real live planes, real maps (dark / streets / satellite), routes and photos.

### 2. Turn on ATC audio: your personal relay (Cloudflare Worker)
Phones won't play LiveATC's plain-HTTP streams inside a secure (HTTPS) app, and a browser can't read LiveATC's feed list directly. A tiny free worker that only you can use fixes both.

1. Sign up free at **dash.cloudflare.com**.
2. On a computer with Node.js installed:
   ```bash
   cd skywatch/worker
   npx wrangler login                 # opens a browser to approve
   npx wrangler deploy                # prints https://skywatch-relay.<you>.workers.dev
   npx wrangler secret put KEY        # type any long password you make up
   ```
   No computer? In the Cloudflare dashboard: **Workers & Pages → Create → Worker**, paste `worker/proxy.js` into the editor, Deploy, then **Settings → Variables and secrets → add secret `KEY`**.
3. In SkyWatch → **Settings**, paste the worker URL and your key → Save.

Now every airport lists its LiveATC feeds with play buttons, and tapping a plane offers **Listen** on the feed that matches what it's probably talking to (Ground, Tower, Approach or Center).

## ATC audio: how it works and the rules

- Feeds come from **LiveATC.net**, whose terms allow **personal, non-commercial** listening. Your relay is locked with your key so nobody else can use it. Keep it that way: don't share the key or the app with feeds built in. To offer this to other people, you'd need LiveATC's permission.
- If a stream won't play in the app, the player shows **Open on LiveATC**.
- You can also paste any LiveATC link, or your own receiver's stream (RTL-SDR + [RTLSDR-Airband](https://github.com/rtl-airband/RTLSDR-Airband)), with **+ Add a feed**.
- The "likely talking to" guess comes from position and altitude. The real assigned frequency isn't broadcast in ADS-B.
- In some countries (for example the UK) listening to ATC without a licence is technically an offence. Check your local rules.

## Roadmap

- **Native app:** wrap with Capacitor for App Store / Play Store, reliable background audio and push alerts (e.g. squawk 7700 nearby).
- **Feed directory:** a shared database mapping airports and frequencies to licensed stream URLs, so the Listen button works out of the box.
- **Better "talking to":** use airspace and sector boundaries (e.g. openAIP) instead of distance thresholds.
- **Live transcription:** speech-to-text on the audio stream, with callsign highlighting so you can tap a plane and read what was said.
- Flight history and playback, airline logos, filters (altitude, type, airline), 3D view.

## Files

```
index.html             app shell
style.css              dark, mobile-first UI
app.js                 map, data polling, plane/airport sheets, guessing logic, player
airports.json          airports + frequencies (built from OurAirports)
sw.js                  offline cache
manifest.webmanifest   install-to-home-screen metadata
worker/proxy.js        personal relay: LiveATC feed list + audio, CORS for flight data
worker/wrangler.toml   worker deploy config
```
