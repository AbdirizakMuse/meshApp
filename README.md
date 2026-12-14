# Mesh Dispatch

A browser dashboard for live sensor readings, Meshtastic MQTT traffic, and a nearby Meshtastic radio over Bluetooth LE.

## GitHub Pages and MQTT

GitHub Pages hosts the static dashboard, but it cannot run a persistent MQTT client. The sensor dashboard fetches the Node-RED API directly from the browser; the API must allow cross-origin requests from your Pages URL.

To display MQTT traffic, deploy this Python service on a separate host that supports persistent processes and secure WebSockets. In `assets/config.js`, set `MESH_MQTT_BRIDGE_URL` to that service's HTTPS base URL. The bridge subscribes only when `MESHTASTIC_MQTT_TOPIC` is configured; choose a specific Meshtastic JSON topic or a suitably narrow wildcard rather than subscribing to all public traffic. For JSON topics, the sending Meshtastic node must have MQTT and JSON enabled, and its channel must have uplink enabled.

Supported bridge environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `MESHTASTIC_MQTT_TOPIC` | unset | Required topic/filter for the bridge subscription |
| `MESHTASTIC_MQTT_HOST` | `mqtt.meshtastic.org` | Meshtastic broker host |
| `MESHTASTIC_MQTT_TLS` | `true` | Use TLS for the broker connection |
| `MESHTASTIC_MQTT_PORT` | `8883` with TLS, otherwise `1883` | Broker port |
| `MESHTASTIC_MQTT_USERNAME` | `meshdev` | Broker username (Meshtastic public default) |
| `MESHTASTIC_MQTT_PASSWORD` | `large4cats` | Broker password (Meshtastic public default) |

The username and password defaults are the public broker defaults used by Meshtastic firmware. For a private broker, override them using the bridge host's environment; never put private credentials in GitHub Pages JavaScript. The service exposes MQTT events at `/api/mqtt/events` over WebSocket; use HTTPS/WSS for the deployed bridge.

## Run locally

Requirements: Python 3.10 or newer, Bluetooth LE support, and a Meshtastic radio with Bluetooth enabled.

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:MESHTASTIC_MQTT_TOPIC = "msh/US/2/json/your-channel/#"
py server.py
```

Open <http://127.0.0.1:8765>. Use **Scan radios**, choose a Meshtastic device, and connect. The browser UI is served locally; the Python companion uses the official Meshtastic client for BLE, encryption, and message handling. MQTT is optional when no topic is configured.

The fixed outgoing radio message is defined in `assets/app.js`. Bluetooth scanning and connection are performed by the local service, so only one Meshtastic client should control the radio at a time.
