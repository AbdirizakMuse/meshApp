# Mesh Dispatch

A browser dashboard for sensor readings, Meshtastic MQTT traffic, and a nearby Meshtastic radio over Bluetooth LE.

## MQTT on GitHub Pages

The browser uses MQTT.js over secure WebSockets and the existing class bridge at `wss://jolly-star-7fed.chrisivongxay.workers.dev/mqtt`. No Worker needs to be created or deployed. The bridge health check is `https://jolly-star-7fed.chrisivongxay.workers.dev/mqtt` and should display `MQTT relay OK`. The bridge relays MQTT protocol bytes to the Meshtastic broker; it does not receive the channel PSK. Use only the public broker credentials shown below.

### Connect from the dashboard

Use the **LoRa / MQTT** toggle to select a transport. LoRa mode uses the nearby Bluetooth radio and its selected channel. MQTT mode needs no radio and automatically connects to the fixed `SENG3240` channel when its saved key is available; the choice is remembered in this browser.

On the first MQTT setup, enter the channel's Base64 PSK once. It is saved in this browser's local storage so later visits can connect automatically. Local storage is not a secure vault; the key is not committed to the repository, but scripts running on this site can access it. The MQTT client uses username `meshdev`, password `large4cats`, and root topic `msh/US`; it subscribes to `msh/US/2/e/SENG3240/+`, decodes encrypted text packets in the browser, and publishes to `msh/US/2/e/SENG3240/<browser node ID>`. The bridge relays MQTT bytes, so do not use private broker credentials.

The channel must have MQTT uplink enabled on a connected Meshtastic gateway for its packets to reach the broker. The browser's node ID is generated and persisted locally, so it can publish without connecting to a physical radio.

MQTT packets contain encrypted protobufs; this client listens on the `/e/` topic and does not require the radio's JSON MQTT option. If the bridge health check does not show `MQTT relay OK`, try a phone hotspot. If the bridge works but MQTT does not connect, open the app in a normal Chrome or Edge tab instead of an embedded preview pane.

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

Open <http://127.0.0.1:8765>. Use **Scan radios**, choose a Meshtastic device, and connect. The Python companion uses the official Meshtastic client for BLE, encryption, and radio message handling. MQTT connects directly from the browser through the existing WebSocket bridge.
