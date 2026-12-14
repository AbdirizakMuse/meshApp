from __future__ import annotations

import asyncio
import queue
import threading
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from pubsub import pub

ROOT = Path(__file__).resolve().parent
SERVICE_LOCK = threading.RLock()
ACTIVE_INTERFACE: Any | None = None
EVENT_CLIENTS: set[queue.Queue[dict[str, Any]]] = set()
CHANNEL_DISABLED = 0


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


pub.subscribe(_on_text, "meshtastic.receive.text")


@asynccontextmanager
async def lifespan(_: FastAPI):
    try:
        yield
    finally:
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


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765)