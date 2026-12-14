# Mesh Dispatch

A browser dashboard for sensor readings, Meshtastic MQTT traffic, and a nearby Meshtastic radio over Bluetooth LE.

## MQTT on GitHub Pages

The browser uses MQTT.js over secure WebSockets, following the client-side approach in [MQTT-MESH-APP](https://github.com/Chrisivongxay/MQTT-MESH-APP). Since the Meshtastic public broker accepts regular MQTT/TLS rather than browser WebSockets, `mqtt-worker.js` provides a Cloudflare Worker tunnel to the fixed broker `mqtt.meshtastic.org:8883`. The Worker only accepts the configured site origins and does not receive the channel key.

### Deploy the Cloudflare Worker

1. In `wrangler.toml`, set `ALLOWED_ORIGINS` to the origin of your GitHub Pages site (for this repo, typically `https://abdirizakmuse.github.io`). Add local origins if you want to test from `http://localhost:8765`.
2. Install Node.js, then from the repository root run:

   ```sh
   npx wrangler login
   npx wrangler deploy
   ```

3. Copy the deployed Worker URL and set `window.MESH_MQTT_WS_URL` in `assets/config.js` to its WebSocket URL, ending in `/mqtt`, for example `wss://mesh-dispatch-mqtt-bridge.<account>.workers.dev/mqtt`. The Worker relays MQTT protocol bytes; use only the public broker credentials shown in the UI, not private broker credentials.
4. Commit and push the config change so GitHub Pages redeploys the site.

The Worker is intentionally restricted to the Meshtastic broker and port; it is not a general-purpose TCP proxy. The Pages origin allowlist is not authentication and is not secret—do not put broker or channel keys in `wrangler.toml`.

### Connect from the dashboard

Use the **LoRa / MQTT** toggle to select a transport. LoRa mode uses the nearby Bluetooth radio and its selected channel. MQTT mode needs no radio and automatically connects to the fixed `SENG3240` channel when a Worker URL and saved key are available; the choice is remembered in this browser.

On the first MQTT setup, enter the channel's Base64 PSK once. It is saved in this browser's local storage so later visits can connect automatically. Local storage is not a secure vault; the key is not committed to the repository, but scripts running on this site can access it. The MQTT client subscribes to `msh/US/2/e/SENG3240/+`, decodes encrypted text packets in the browser, and publishes to `msh/US/2/e/SENG3240/<browser node ID>`. The public broker credentials are built into the app; do not use private broker credentials because the Worker relays the MQTT protocol bytes.

The channel must have MQTT uplink enabled on a connected Meshtastic gateway for its packets to reach the broker. The browser's node ID is generated and persisted locally, so it can publish without connecting to a physical radio.

MQTT packets contain encrypted protobufs; this client listens on the `/e/` topic and does not require the radio's JSON MQTT option. Do not use the public broker's busy default channel if it causes excessive traffic.

## Sensor dashboard

The dashboard fetches the Node-RED sensor API directly from the browser and refreshes every 30 seconds. The API currently allows cross-origin requests. Sensor polling is independent of MQTT.

## Run locally

Requirements: Python 3.10 or newer, Bluetooth LE support, and a Meshtastic radio with Bluetooth enabled.

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
py server.py
```

Open <http://127.0.0.1:8765>. Use **Scan radios**, choose a Meshtastic device, and connect. The Python companion uses the official Meshtastic client for BLE, encryption, and radio message handling. MQTT connects directly from the browser through the Cloudflare Worker.
