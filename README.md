# Mesh Dispatch

A browser dashboard for sensor readings, Meshtastic MQTT traffic, and direct Bluetooth LE connections to nearby Meshtastic radios.

## MQTT on GitHub Pages

The browser uses MQTT.js over secure WebSockets and the existing class bridge at `wss://jolly-star-7fed.chrisivongxay.workers.dev/mqtt`. No Worker needs to be created or deployed. The bridge health check is `https://jolly-star-7fed.chrisivongxay.workers.dev/mqtt` and should display `MQTT relay OK`. The bridge relays MQTT protocol bytes to the Meshtastic broker; it does not receive the channel PSK. Use only the public broker credentials shown below.

### Connect from the dashboard

Use the **LoRa / MQTT** toggle to select a transport. In LoRa mode, **Find radio** opens the browser's Bluetooth device picker; select a Meshtastic radio, then choose **Connect**. The browser communicates directly with the radio, loads its enabled channels, and can send and receive messages without a companion server. Enter a message in the composer to send it on the selected channel; messages are limited to 233 UTF-8 bytes. The Soil humidity composer sends a JSON message with node ID `Ahmed`, the current ISO timestamp, and the numeric humidity value in `data_packs`. MQTT mode needs no radio and automatically connects to the fixed `SENG3240` channel when its saved key is available; the choice is remembered in this browser.

Direct LoRa access uses the official Meshtastic JavaScript client packages [`@meshtastic/core`](https://www.npmjs.com/package/@meshtastic/core) and [`@meshtastic/transport-web-bluetooth`](https://www.npmjs.com/package/@meshtastic/transport-web-bluetooth), loaded from esm.sh. Both are GPL-3.0-only. Bluetooth access requires a secure context (HTTPS or localhost) and a browser with Web Bluetooth support; Chrome or Edge desktop is recommended. The browser prompts for a radio on every new selection.

On the first MQTT setup, enter the channel's Base64 PSK once. It is saved in this browser's local storage so later visits can connect automatically. Local storage is not a secure vault; the key is not committed to the repository, but scripts running on this site can access it. The MQTT client uses username `meshdev`, password `large4cats`, and root topic `msh/US`; it subscribes to `msh/US/2/e/SENG3240/+`, decodes encrypted text packets in the browser, and publishes to `msh/US/2/e/SENG3240/<browser node ID>`. The bridge relays MQTT bytes, so do not use private broker credentials.

The channel must have MQTT uplink enabled on a connected Meshtastic gateway for its packets to reach the broker. The browser's node ID is generated and persisted locally, so it can publish without connecting to a physical radio.

MQTT packets contain encrypted protobufs; this client listens on the `/e/` topic and does not require the radio's JSON MQTT option. If the bridge health check does not show `MQTT relay OK`, try a phone hotspot. If the bridge works but MQTT does not connect, open the app in a normal Chrome or Edge tab instead of an embedded preview pane.

## Sensor dashboard

The dashboard fetches the Node-RED sensor API directly from the browser and refreshes every 30 seconds. The API currently allows cross-origin requests. Sensor polling is independent of MQTT.

## Run locally

This is a static web app; there is no Python companion server. Deploy the files to HTTPS hosting (including GitHub Pages), or serve them from a local static web server on `localhost`. Open the site in a supported browser and use **Find radio** to select a nearby Meshtastic device. MQTT connects directly from the browser through the existing WebSocket bridge.
