from __future__ import annotations

import asyncio
import json
import logging
import os
import queue
import threading
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import paho.mqtt.client as mqtt
from pydantic import BaseModel
from pubsub import pub

ROOT = Path(__file__).resolve().parent
SERVICE_LOCK = threading.RLock()
ACTIVE_INTERFACE: Any | None = None
EVENT_CLIENTS: set[queue.Queue[dict[str, Any]]] = set()
MQTT_EVENT_CLIENTS: set[queue.Queue[dict[str, Any]]] = set()
MQTT_CLIENT: mqtt.Client | None = None
MQTT_TOPIC = os.getenv("MESHTASTIC_MQTT_TOPIC", "").strip()
MQTT_STATUS: dict[str, Any] = {
    "connected": False,
    "status": "Topic is not configured",
    "topic": MQTT_TOPIC,
}
CHANNEL_DISABLED = 0
logger = logging.getLogger(__name__)


class ConnectRequest(BaseModel):
    address: str


class SendRequest(BaseModel):
    channel_index: int


def _channel_value(channel: Any, key: str, default: Any = None) -> Any:
    if isinstance(channel, dict):
        return channel.get(key, default)
    return getattr(channel, key, default)


def _active_channels(interface: Any) -> list[dict[str, Any]]:
    channels = getattr(interface.localNode, "channels", [])
    if isinstance(channels, dict):
        channel_items = list(channels.items())
    else:
        channel_items = list(enumerate(channels))

    result = []
    for fallback_index, channel in channel_items:
        index = int(_channel_value(channel, "index", fallback_index))
        role = int(_channel_value(channel, "role", CHANNEL_DISABLED))
        if role == CHANNEL_DISABLED:
            continue

        settings = _channel_value(channel, "settings")
        name = _channel_value(settings, "name", "") if settings else ""
        if not name:
            name = "Primary" if index == 0 else f"Channel {index}"
        result.append({"index": index, "name": name, "role": role})

    return sorted(result, key=lambda item: item["index"])


def _radio_node_num(interface: Any) -> str:
    my_info = getattr(interface, "myInfo", None)
    if my_info is None:
        return ""
    node_num = getattr(my_info, "my_node_num", None)
    if node_num is None and isinstance(my_info, dict):
        node_num = my_info.get("myNodeNum") or my_info.get("my_node_num")
    return str(node_num) if node_num is not None else ""


def _on_text(packet: dict[str, Any], interface: Any) -> None:
    with SERVICE_LOCK:
        if interface is not ACTIVE_INTERFACE:
            return
        subscribers = tuple(EVENT_CLIENTS)

    decoded = packet.get("decoded") or {}
    text = decoded.get("text")
    if not text:
        return

    event = {
        "type": "message",
        "channel_index": int(packet.get("channel", 0)),
        "text": str(text),
        "sender": packet.get("fromId") or str(packet.get("from", "Unknown node")),
        "received_at": datetime.now(timezone.utc).isoformat(),
    }
    for subscriber in subscribers:
        try:
            subscriber.put_nowait(event)
        except queue.Full:
            try:
                subscriber.get_nowait()
                subscriber.put_nowait(event)
            except queue.Empty:
                pass


def _broadcast_mqtt_event(event: dict[str, Any]) -> None:
    with SERVICE_LOCK:
        subscribers = tuple(MQTT_EVENT_CLIENTS)
    for subscriber in subscribers:
        try:
            subscriber.put_nowait(event)
        except queue.Full:
            try:
                subscriber.get_nowait()
                subscriber.put_nowait(event)
            except queue.Empty:
                pass


def _set_mqtt_status(connected: bool, status: str) -> None:
    with SERVICE_LOCK:
        MQTT_STATUS.update(connected=connected, status=status)
        event = {"type": "status", **MQTT_STATUS}
    _broadcast_mqtt_event(event)


def _on_mqtt_connect(
    client: mqtt.Client,
    _userdata: Any,
    _flags: Any,
    reason_code: Any,
    _properties: Any,
) -> None:
    _ = (_userdata, _flags, _properties)
    if reason_code != 0:
        _set_mqtt_status(False, f"Broker rejected connection: {reason_code}")
        return
    result, _ = client.subscribe(MQTT_TOPIC)
    if result != mqtt.MQTT_ERR_SUCCESS:
        _set_mqtt_status(False, f"Could not subscribe to {MQTT_TOPIC}")
        return
    _set_mqtt_status(True, "Connected")


def _on_mqtt_disconnect(
    _client: mqtt.Client,
    _userdata: Any,
    _disconnect_flags: Any,
    reason_code: Any,
    _properties: Any,
) -> None:
    _ = (_client, _userdata, _disconnect_flags, _properties)
    if reason_code == 0:
        _set_mqtt_status(False, "Disconnected")
    else:
        _set_mqtt_status(False, f"Broker connection lost: {reason_code}")


def _on_mqtt_message(
    _client: mqtt.Client, _userdata: Any, message: mqtt.MQTTMessage
) -> None:
    _ = (_client, _userdata)
    received_at = datetime.now(timezone.utc).isoformat()
    if len(message.payload) > 32_768:
        payload: Any = "[Payload omitted: larger than 32 KB]"
    else:
        text = message.payload.decode("utf-8", errors="replace")
        try:
            payload = json.loads(text)
        except json.JSONDecodeError:
            payload = text
    _broadcast_mqtt_event({
        "type": "mqtt",
        "topic": message.topic,
        "payload": payload,
        "received_at": received_at,
    })


def _start_mqtt() -> None:
    global MQTT_CLIENT
    if not MQTT_TOPIC:
        _set_mqtt_status(False, "Topic is not configured")
        return

    try:
        host = os.getenv("MESHTASTIC_MQTT_HOST", "mqtt.meshtastic.org")
        use_tls = os.getenv("MESHTASTIC_MQTT_TLS", "true").lower() in {"1", "true", "yes"}
        default_port = "8883" if use_tls else "1883"
        port = int(os.getenv("MESHTASTIC_MQTT_PORT", default_port))
        client = mqtt.Client(
            callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
            client_id=f"mesh-dispatch-{os.getpid()}",
        )
        username = os.getenv("MESHTASTIC_MQTT_USERNAME", "meshdev")
        password = os.getenv("MESHTASTIC_MQTT_PASSWORD", "large4cats")
        client.username_pw_set(username, password)
        if use_tls:
            client.tls_set()
        client.on_connect = _on_mqtt_connect
        client.on_disconnect = _on_mqtt_disconnect
        client.on_message = _on_mqtt_message
        MQTT_CLIENT = client
        MQTT_STATUS["topic"] = MQTT_TOPIC
        _set_mqtt_status(False, "Connecting…")
        client.connect_async(host, port, keepalive=60)
        client.loop_start()
    except (OSError, ValueError, RuntimeError) as exc:
        logger.exception("Could not start the Meshtastic MQTT client")
        _set_mqtt_status(False, f"MQTT setup failed: {exc}")


def _stop_mqtt() -> None:
    global MQTT_CLIENT
    client, MQTT_CLIENT = MQTT_CLIENT, None
    if client is not None:
        client.disconnect()
        client.loop_stop()
    _set_mqtt_status(False, "Disconnected")


pub.subscribe(_on_text, "meshtastic.receive.text")


@asynccontextmanager
async def lifespan(_: FastAPI):
    _start_mqtt()
    try:
        yield
    finally:
        _stop_mqtt()
        await asyncio.to_thread(_disconnect_radio)


app = FastAPI(title="Mesh Dispatch", lifespan=lifespan)
app.mount("/assets", StaticFiles(directory=ROOT / "assets"), name="assets")


def _disconnect_radio() -> None:
    global ACTIVE_INTERFACE
    with SERVICE_LOCK:
        interface, ACTIVE_INTERFACE = ACTIVE_INTERFACE, None
    if interface is not None:
        interface.close()


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(ROOT / "index.html")


@app.get("/api/devices")
async def scan_devices() -> list[dict[str, str]]:
    try:
        from meshtastic.ble_interface import BLEInterface

        devices = await asyncio.to_thread(BLEInterface.scan)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Bluetooth scan failed: {exc}") from exc

    return [
        {"address": device.address, "name": device.name or "Unnamed Meshtastic radio"}
        for device in devices
    ]


@app.post("/api/connect")
async def connect_radio(request: ConnectRequest) -> dict[str, Any]:
    global ACTIVE_INTERFACE
    await asyncio.to_thread(_disconnect_radio)
    try:
        from meshtastic.ble_interface import BLEInterface

        interface = await asyncio.to_thread(
            BLEInterface, request.address, timeout=60
        )
        channels = await asyncio.to_thread(_active_channels, interface)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not connect to radio: {exc}") from exc

    if not channels:
        interface.close()
        raise HTTPException(status_code=422, detail="The radio has no enabled channels.")

    with SERVICE_LOCK:
        ACTIVE_INTERFACE = interface
    return {
        "device_name": request.address,
        "node_num": _radio_node_num(interface),
        "channels": channels,
    }


@app.post("/api/disconnect")
async def disconnect_radio() -> dict[str, bool]:
    await asyncio.to_thread(_disconnect_radio)
    return {"connected": False}


@app.post("/api/send")
async def send_message(request: SendRequest) -> dict[str, Any]:
    with SERVICE_LOCK:
        interface = ACTIVE_INTERFACE
    if interface is None:
        raise HTTPException(status_code=409, detail="Connect to a radio first.")

    channels = await asyncio.to_thread(_active_channels, interface)
    if request.channel_index not in {channel["index"] for channel in channels}:
        raise HTTPException(status_code=400, detail="That channel is not enabled on the radio.")

    try:
        sent = await asyncio.to_thread(
            interface.sendText,
            "Checking in from Mesh Dispatch.",
            channelIndex=request.channel_index,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Message send failed: {exc}") from exc

    packet_id = getattr(sent, "id", None)
    return {"sent": True, "packet_id": packet_id}


@app.websocket("/api/events")
async def message_events(websocket: WebSocket) -> None:
    await websocket.accept()
    subscriber: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=100)
    with SERVICE_LOCK:
        EVENT_CLIENTS.add(subscriber)
    try:
        while True:
            try:
                event = await asyncio.to_thread(subscriber.get, True, 15)
            except queue.Empty:
                await websocket.send_json({"type": "heartbeat"})
                continue
            await websocket.send_json(event)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        with SERVICE_LOCK:
            EVENT_CLIENTS.discard(subscriber)


@app.get("/api/mqtt/status")
async def mqtt_status() -> dict[str, Any]:
    with SERVICE_LOCK:
        return dict(MQTT_STATUS)


@app.websocket("/api/mqtt/events")
async def mqtt_events(websocket: WebSocket) -> None:
    await websocket.accept()
    subscriber: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=100)
    with SERVICE_LOCK:
        MQTT_EVENT_CLIENTS.add(subscriber)
        initial_status = {"type": "status", **MQTT_STATUS}
    try:
        await websocket.send_json(initial_status)
        while True:
            try:
                event = await asyncio.to_thread(subscriber.get, True, 15)
            except queue.Empty:
                await websocket.send_json({"type": "heartbeat"})
                continue
            await websocket.send_json(event)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        with SERVICE_LOCK:
            MQTT_EVENT_CLIENTS.discard(subscriber)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765)