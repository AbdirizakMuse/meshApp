# Mesh Dispatch

A small browser UI for connecting to a Meshtastic radio over Bluetooth LE, selecting one of its enabled channels, sending a fixed test message, and viewing received text messages on that channel.

## Requirements

- Python 3.10 or newer
- Bluetooth LE support on the computer
- A Meshtastic radio with Bluetooth enabled
- Windows: install the radio's BLE driver/support if prompted by Windows

## Run

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
py server.py
```

Open <http://127.0.0.1:8765>. Use **Scan radios**, choose a Meshtastic device, and connect. The browser UI is served locally; the Python companion uses the official Meshtastic client for BLE, encryption, and message handling.

The fixed outgoing message is defined as `HARDCODED_MESSAGE` in `app.js`. Bluetooth scanning and connection are performed by the local service, so only one Meshtastic client should control the radio at a time.