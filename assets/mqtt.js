const TEXT_MESSAGE_APP = 1;
const BROADCAST_NODE = 0xffffffff;
const MAX_PACKET_BYTES = 32_768;
const DEFAULT_PSK = Uint8Array.from([
  0xd4, 0xf1, 0xbb, 0x3a, 0x20, 0x29, 0x07, 0x59,
  0xf0, 0xbc, 0xff, 0xab, 0xcf, 0x4e, 0x69, 0x01,
]);

function randomUint32() {
  const value = new Uint32Array(1);
  crypto.getRandomValues(value);
  return value[0] && value[0] !== BROADCAST_NODE ? value[0] : 1;
}

function localNodeNumber() {
  try {
    const saved = Number(localStorage.getItem("mesh-dispatch-mqtt-node"));
    if (Number.isInteger(saved) && saved > 0 && saved <= BROADCAST_NODE) {
      return saved >>> 0;
    }
  } catch {
    // Continue with an in-memory node number when storage is unavailable.
  }

  const nodeNumber = randomUint32();
  try {
    localStorage.setItem("mesh-dispatch-mqtt-node", String(nodeNumber));
  } catch {
    // The MQTT connection can still work without persistent browser storage.
  }
  return nodeNumber;
}

function expandChannelKey(encodedKey) {
  const binary = atob(encodedKey.trim());
  const raw = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (raw.length === 1) {
    if (raw[0] === 0) return null;
    if (raw[0] === 1) return DEFAULT_PSK.slice();
    const key = DEFAULT_PSK.slice();
    key[15] = (key[15] + raw[0] - 1) & 0xff;
    return key;
  }
  if (raw.length !== 16 && raw.length !== 32) {
    throw new Error("Channel key must decode to 1, 16, or 32 bytes.");
  }
  return raw;
}

export function validateChannelKey(encodedKey) {
  if (!expandChannelKey(encodedKey)) {
    throw new Error("This channel requires an encryption key.");
  }
}

function readVarint(bytes, offset) {
  let value = 0;
  let multiplier = 1;
  for (let index = 0; index < 5; index += 1) {
    if (offset >= bytes.length) throw new Error("Incomplete protobuf varint.");
    const byte = bytes[offset];
    offset += 1;
    value += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) {
      if (value > 0xffffffff) throw new Error("Protobuf varint is too large.");
      return [value, offset];
    }
    multiplier *= 128;
  }
  throw new Error("Invalid protobuf varint.");
}

function decodeProto(bytes) {
  const fields = new Map();
  let offset = 0;
  while (offset < bytes.length) {
    let tag;
    [tag, offset] = readVarint(bytes, offset);
    const fieldNumber = Math.floor(tag / 8);
    const wireType = tag & 7;
    let value;

    if (fieldNumber === 0) throw new Error("Invalid protobuf field number.");
    if (wireType === 0) {
      [value, offset] = readVarint(bytes, offset);
    } else if (wireType === 1) {
      if (offset + 8 > bytes.length) throw new Error("Incomplete protobuf field.");
      offset += 8;
      continue;
    } else if (wireType === 2) {
      let length;
      [length, offset] = readVarint(bytes, offset);
      if (offset + length > bytes.length) throw new Error("Incomplete protobuf field.");
      value = bytes.subarray(offset, offset + length);
      offset += length;
    } else if (wireType === 5) {
      if (offset + 4 > bytes.length) throw new Error("Incomplete protobuf field.");
      value = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, true);
      offset += 4;
    } else {
      throw new Error("Unsupported protobuf wire type.");
    }

    const values = fields.get(fieldNumber) || [];
    values.push(value);
    fields.set(fieldNumber, values);
  }
  return fields;
}

function first(fields, fieldNumber) {
  return fields.get(fieldNumber)?.[0];
}

function channelHash(channel, key) {
  let hash = 0;
  for (const byte of new TextEncoder().encode(channel)) hash ^= byte;
  for (const byte of key || []) hash ^= byte;
  return hash;
}

async function crypt(key, packetId, fromNode, bytes) {
  if (!key) return bytes;
  if (!crypto.subtle) throw new Error("MQTT channel encryption requires HTTPS.");
  const counter = new Uint8Array(16);
  const view = new DataView(counter.buffer);
  view.setUint32(0, packetId >>> 0, true);
  view.setUint32(8, fromNode >>> 0, true);
  const cryptoKey = await crypto.subtle.importKey("raw", key, "AES-CTR", false, ["encrypt", "decrypt"]);
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-CTR", counter, length: 64 },
    cryptoKey,
    bytes,
  ));
}

async function decodeTextPacket(payload, key) {
  if (payload.byteLength > MAX_PACKET_BYTES) return null;
  const envelope = decodeProto(payload);
  const packetBytes = first(envelope, 1);
  if (!(packetBytes instanceof Uint8Array)) return null;

  const packet = decodeProto(packetBytes);
  const fromNode = first(packet, 1);
  const packetId = first(packet, 6);
  if (typeof fromNode !== "number" || !fromNode || typeof packetId !== "number") return null;

  let dataBytes = first(packet, 4);
  if (!(dataBytes instanceof Uint8Array)) {
    const encrypted = first(packet, 5);
    if (!(encrypted instanceof Uint8Array)) return null;
    dataBytes = await crypt(key, packetId, fromNode, encrypted);
  }

  const data = decodeProto(dataBytes);
  if (first(data, 1) !== TEXT_MESSAGE_APP) return null;
  const textBytes = first(data, 2);
  if (!(textBytes instanceof Uint8Array)) return null;

  return {
    sender: `!${fromNode.toString(16).padStart(8, "0")}`,
    text: new TextDecoder().decode(textBytes),
    receivedAt: new Date().toISOString(),
  };
}

function varint(value) {
  let remaining = value >>> 0;
  const bytes = [];
  while (remaining > 0x7f) {
    bytes.push((remaining & 0x7f) | 0x80);
    remaining = Math.floor(remaining / 128);
  }
  bytes.push(remaining);
  return bytes;
}

function tag(fieldNumber, wireType) {
  return varint(fieldNumber * 8 + wireType);
}

function fixed32(value) {
  const unsigned = value >>> 0;
  return [
    unsigned & 0xff,
    (unsigned >>> 8) & 0xff,
    (unsigned >>> 16) & 0xff,
    (unsigned >>> 24) & 0xff,
  ];
}

function lengthField(fieldNumber, bytes) {
  return [...tag(fieldNumber, 2), ...varint(bytes.length), ...bytes];
}

function bytesOf(...chunks) {
  return Uint8Array.from(chunks.flat());
}

async function buildTextEnvelope(text, controller) {
  const { config, key, nodeNumber } = controller;
  const packetId = randomUint32();
  const textBytes = new TextEncoder().encode(text);
  if (textBytes.length > 233) throw new Error("Message exceeds the 233-byte Meshtastic limit.");

  const data = bytesOf(
    tag(1, 0), varint(TEXT_MESSAGE_APP),
    lengthField(2, textBytes),
  );
  const encrypted = await crypt(key, packetId, nodeNumber, data);
  const packet = bytesOf(
    tag(1, 5), fixed32(nodeNumber),
    tag(2, 5), fixed32(BROADCAST_NODE),
    tag(3, 0), varint(channelHash(config.channel, key)),
    lengthField(5, encrypted),
    tag(6, 5), fixed32(packetId),
    tag(9, 0), varint(3),
    tag(15, 0), varint(3),
  );
  return bytesOf(
    lengthField(1, packet),
    lengthField(2, new TextEncoder().encode(config.channel)),
    lengthField(3, new TextEncoder().encode(controller.nodeId)),
  );
}

export function connectMeshtasticMqtt(rawConfig, handlers) {
  if (!globalThis.mqtt?.connect) {
    throw new Error("MQTT.js did not load. Check the browser's internet connection.");
  }

  const config = {
    url: rawConfig.url.trim(),
    root: rawConfig.root.trim().replace(/\/+$/, ""),
    channel: rawConfig.channel.trim(),
    username: rawConfig.username.trim(),
    password: rawConfig.password,
  };
  let endpoint;
  try {
    endpoint = new URL(config.url);
  } catch {
    throw new Error("Enter a valid MQTT WebSocket URL.");
  }
  const isLocal = ["localhost", "127.0.0.1"].includes(endpoint.hostname);
  if (endpoint.protocol !== "wss:" && !(isLocal && endpoint.protocol === "ws:")) {
    throw new Error("Use a secure wss:// URL (ws:// is allowed only on localhost).");
  }
  if (!config.root || /[+#]/.test(config.root) || !config.channel || /[+#/]/.test(config.channel)) {
    throw new Error("Enter a root topic and one exact channel name (no wildcards).");
  }

  const key = expandChannelKey(rawConfig.key);
  const nodeNumber = localNodeNumber();
  const nodeId = `!${nodeNumber.toString(16).padStart(8, "0")}`;
  const client = globalThis.mqtt.connect(config.url, {
    clientId: `web-${nodeId.slice(1)}-${randomUint32().toString(16)}`,
    username: config.username || undefined,
    password: config.password || undefined,
    protocolVersion: 4,
    connectTimeout: 10_000,
    reconnectPeriod: 5_000,
    keepalive: 30,
  });
  const controller = { client, config, key, nodeId, nodeNumber, handlers, stopping: false };
  let decodeWarningReported = false;

  client.on("connect", () => {
    const topic = `${config.root}/2/e/${config.channel}/+`;
    client.subscribe(topic, { qos: 0 }, (error) => {
      if (error) {
        handlers.onError(`MQTT subscription failed: ${error.message}`);
        handlers.onStatus("Connection error");
        return;
      }
      handlers.onStatus("Connected");
      handlers.onInfo(`Listening on ${topic} as ${nodeId}`);
    });
  });
  client.on("message", (topic, message) => {
    void decodeTextPacket(new Uint8Array(message), key)
      .then((decoded) => {
        if (decoded && decoded.sender !== nodeId) {
          handlers.onMessage({ ...decoded, topic });
        }
      })
      .catch((error) => {
        console.warn("Could not decode Meshtastic MQTT packet:", error);
        if (!decodeWarningReported) {
          decodeWarningReported = true;
          handlers.onError("Could not decode an MQTT packet. Check the channel name and Base64 key.");
        }
      });
  });
  client.on("reconnect", () => handlers.onStatus("Reconnecting…"));
  client.on("offline", () => handlers.onStatus("Reconnecting…"));
  client.on("close", () => {
    handlers.onStatus(controller.stopping ? "Disconnected" : "Reconnecting…");
  });
  client.on("error", (error) => handlers.onError(`MQTT error: ${error.message}`));
  handlers.onStatus("Connecting…");
  return controller;
}

export function disconnectMeshtasticMqtt(controller) {
  if (controller) controller.stopping = true;
  controller?.client.end(true);
  controller?.handlers.onStatus("Disconnected");
}

export async function publishMeshtasticText(controller, text) {
  if (!controller?.client.connected) throw new Error("Connect to MQTT before sending.");
  const packet = await buildTextEnvelope(text, controller);
  const topic = `${controller.config.root}/2/e/${controller.config.channel}/${controller.nodeId}`;
  await new Promise((resolve, reject) => {
    controller.client.publish(topic, packet, { qos: 0 }, (error) => {
      if (error) reject(new Error(`MQTT send failed: ${error.message}`));
      else resolve();
    });
  });
}
