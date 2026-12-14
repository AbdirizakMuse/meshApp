const HARDCODED_MESSAGE = "Checking in from Mesh Dispatch.";
const SENSOR_API_URL = "https://nodered.nicktorstenson.com/sensor-api";
const SENSOR_POLL_INTERVAL = 30_000;
const SENSOR_FIELDS = [
  ["verification_key", "Verification key", "Christian"],
  ["ambient_temperature", "Ambient temperature", "Brandon"],
  ["ambient_humidity", "Ambient humidity", "Brandon"],
  ["barometric_pressure", "Barometric pressure", "Brandon"],
  ["soil_humidity", "Soil humidity 1", "John"],
  ["soil_humidity_2", "Soil humidity 2", "Ahmed"],
  ["door_open", "Door", "Jose"],
  ["light_level", "Light level", "Ed"],
  ["temperature", "Temperature", "Ed"],
  ["is_at_school", "At school", "Vincent"],
  ["air_quality", "Air quality", "Nick"],
  ["grade", "Grade", "Jenni"],
];

const elements = {
  statusDot: document.querySelector("#status-dot"),
  status: document.querySelector("#connection-status"),
  deviceSelect: document.querySelector("#device-select"),
  scan: document.querySelector("#scan-button"),
  connect: document.querySelector("#connect-button"),
  disconnect: document.querySelector("#disconnect-button"),
  radioName: document.querySelector("#radio-name"),
  radioMeta: document.querySelector("#radio-meta"),
  channelCount: document.querySelector("#channel-count"),
  channelList: document.querySelector("#channel-list"),
  selectionCopy: document.querySelector("#selection-copy"),
  selectionLight: document.querySelector(".selection-light"),
  logChannel: document.querySelector("#log-channel"),
  log: document.querySelector("#message-log"),
  messageCount: document.querySelector("#message-count"),
  send: document.querySelector("#send-button"),
  clear: document.querySelector("#clear-button"),
  footerNode: document.querySelector("#footer-node"),
  toast: document.querySelector("#toast"),
  sensorGrid: document.querySelector("#sensor-grid"),
  sensorApiStatus: document.querySelector("#sensor-api-status"),
  sensorRefresh: document.querySelector("#sensor-refresh"),
  sensorUpdated: document.querySelector("#sensor-updated"),
  mqttStatus: document.querySelector("#mqtt-status"),
  mqttLog: document.querySelector("#mqtt-log"),
};

let channels = [];
let selectedChannel = null;
let radio = null;
let socket = null;
let receivedCount = 0;
let toastTimer;
let sensorRequestActive = false;
let mqttSocket = null;
let mqttReconnectTimer;

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `Request failed (${response.status})`);
  return data;
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 3400);
}

function formatSensorValue(key, value) {
  if (value === null || value === undefined || value === "") return "—";
  if (key === "door_open") {
    if (value === true || value === 1 || value === "1") return "Open";
    if (value === false || value === 0 || value === "0") return "Closed";
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

function renderSensors(values, metadata = {}) {
  elements.sensorGrid.replaceChildren();
  for (const [key, label, owner] of SENSOR_FIELDS) {
    const card = document.createElement("article");
    card.className = "sensor-card";

    const title = document.createElement("div");
    title.className = "sensor-card-heading";
    const name = document.createElement("h3");
    name.textContent = label;
    const source = document.createElement("span");
    source.textContent = owner;
    title.append(name, source);

    const value = document.createElement("strong");
    value.className = "sensor-value";
    value.textContent = formatSensorValue(key, values[key]);

    const details = document.createElement("div");
    details.className = "sensor-card-meta";
    const itemMeta = metadata[key];
    if (itemMeta?.node_id) {
      const node = document.createElement("span");
      node.textContent = itemMeta.node_id;
      details.append(node);
    }
    if (itemMeta?.timestamp) {
      const updated = new Date(itemMeta.timestamp);
      const time = document.createElement("time");
      time.textContent = Number.isNaN(updated.getTime())
        ? itemMeta.timestamp
        : updated.toLocaleString();
      time.dateTime = itemMeta.timestamp;
      details.append(time);
    }

    card.append(title, value, details);
    elements.sensorGrid.append(card);
  }
}

function setSensorStatus(status, state) {
  elements.sensorApiStatus.textContent = status;
  elements.sensorApiStatus.classList.toggle("connected", state === "connected");
  elements.sensorApiStatus.classList.toggle("error", state === "error");
}

async function refreshSensors() {
  if (sensorRequestActive) return;
  sensorRequestActive = true;
  elements.sensorRefresh.disabled = true;
  setSensorStatus("Updating…", "");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(SENSOR_API_URL, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Sensor API returned ${response.status}`);
    const result = await response.json();
    if (!result?.values || typeof result.values !== "object") {
      throw new Error("Sensor API response is missing its values object.");
    }
    renderSensors(result.values, result.meta || {});
    setSensorStatus("Connected", "connected");
    elements.sensorUpdated.textContent = `Last checked ${new Date().toLocaleTimeString()}`;
  } catch (error) {
    setSensorStatus("Unavailable", "error");
    elements.sensorUpdated.textContent = error.name === "AbortError"
      ? "Sensor API request timed out. Retrying shortly."
      : `${error.message}. Retrying shortly.`;
  } finally {
    clearTimeout(timeout);
    sensorRequestActive = false;
    elements.sensorRefresh.disabled = false;
  }
}

function renderMqttStatus(status) {
  elements.mqttStatus.textContent = status;
  elements.mqttStatus.classList.toggle("connected", status === "Connected");
}

function addMqttEvent(event) {
  if (event.type === "status") {
    renderMqttStatus(event.connected ? "Connected" : event.status || "Disconnected");
    return;
  }
  if (event.type !== "mqtt") return;

  document.querySelector("#mqtt-empty")?.remove();
  const entry = document.createElement("article");
  entry.className = "mqtt-entry";
  const heading = document.createElement("div");
  heading.className = "mqtt-entry-heading";
  const topic = document.createElement("code");
  topic.textContent = event.topic;
  const time = document.createElement("time");
  time.textContent = new Date(event.received_at).toLocaleTimeString();
  heading.append(topic, time);

  const payload = document.createElement("pre");
  payload.textContent = typeof event.payload === "string"
    ? event.payload
    : JSON.stringify(event.payload, null, 2);
  entry.append(heading, payload);
  elements.mqttLog.prepend(entry);
  while (elements.mqttLog.children.length > 20) {
    elements.mqttLog.lastElementChild.remove();
  }
}

function openMqttEventStream() {
  const bridgeUrl = window.MESH_MQTT_BRIDGE_URL;
  if (!bridgeUrl) {
    renderMqttStatus("Bridge not configured");
    return;
  }

  let base;
  try {
    base = new URL(bridgeUrl);
  } catch {
    renderMqttStatus("Invalid bridge URL");
    return;
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    renderMqttStatus("Invalid bridge URL");
    return;
  }
  const scheme = base.protocol === "https:" ? "wss:" : "ws:";
  try {
    mqttSocket = new WebSocket(`${scheme}//${base.host}/api/mqtt/events`);
  } catch (error) {
    renderMqttStatus("Connection error");
    console.error("Could not connect to MQTT bridge:", error);
    return;
  }
  renderMqttStatus("Connecting…");
  mqttSocket.addEventListener("message", (event) => {
    try {
      addMqttEvent(JSON.parse(event.data));
    } catch (error) {
      console.error("Invalid MQTT bridge event:", error);
    }
  });
  mqttSocket.addEventListener("close", () => {
    renderMqttStatus("Disconnected");
    clearTimeout(mqttReconnectTimer);
    mqttReconnectTimer = setTimeout(openMqttEventStream, 3000);
  });
  mqttSocket.addEventListener("error", () => {
    renderMqttStatus("Connection error");
    mqttSocket.close();
  });
}

function setConnected(connected) {
  elements.statusDot.classList.toggle("connected", connected);
  elements.status.textContent = connected ? "Connected" : "Not connected";
  elements.scan.disabled = connected;
  elements.deviceSelect.disabled = connected;
  elements.connect.hidden = connected;
  elements.disconnect.hidden = !connected;
  elements.send.disabled = !connected || selectedChannel === null;
  elements.selectionLight.classList.toggle("active", selectedChannel !== null);
}

function renderChannels() {
  elements.channelCount.textContent = `${channels.length} CHANNEL${channels.length === 1 ? "" : "S"}`;
  elements.channelList.replaceChildren();
  if (!channels.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state compact-empty";
    empty.innerHTML = '<span class="empty-mark">—</span><p>Connect to a radio<br />to load its channels.</p>';
    elements.channelList.append(empty);
    return;
  }

  for (const channel of channels) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `channel-option${selectedChannel === channel.index ? " selected" : ""}`;
    button.setAttribute("aria-pressed", String(selectedChannel === channel.index));
    button.innerHTML = `<span class="channel-number">${String(channel.index).padStart(2, "0")}</span><span class="channel-name"></span><span class="channel-role">${channel.index === 0 ? "PRIMARY" : "ACTIVE"}</span><span class="channel-check" aria-hidden="true">✓</span>`;
    button.querySelector(".channel-name").textContent = channel.name;
    button.addEventListener("click", () => selectChannel(channel.index));
    elements.channelList.append(button);
  }
}

function selectChannel(index) {
  selectedChannel = index;
  const channel = channels.find((item) => item.index === index);
  const name = channel?.name || `Channel ${index}`;
  elements.selectionCopy.textContent = `Selected: ${name}`;
  elements.logChannel.textContent = name;
  elements.send.disabled = !radio;
  renderChannels();
  filterLog();
}

function filterLog() {
  for (const entry of elements.log.querySelectorAll(".log-entry")) {
    entry.hidden = Number(entry.dataset.channel) !== selectedChannel;
  }
  const visible = elements.log.querySelectorAll(".log-entry:not([hidden])").length;
  elements.messageCount.textContent = `${visible} RECEIVED`;
  if (visible === 0 && !elements.log.querySelector(".empty-state")) {
    const empty = document.createElement("div");
    empty.className = "empty-state log-empty";
    empty.innerHTML = '<span class="empty-orbit" aria-hidden="true"><i></i></span><p>No messages on this channel yet</p><span>Incoming channel traffic will appear here.</span>';
    elements.log.append(empty);
  }
}

function addMessage(message) {
  receivedCount += 1;
  elements.log.querySelector(".empty-state")?.remove();
  const entry = document.createElement("article");
  entry.className = "log-entry";
  entry.dataset.channel = String(message.channel_index);
  const timestamp = new Date(message.received_at);
  const time = Number.isNaN(timestamp.getTime())
    ? "--:--"
    : timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const content = document.createElement("div");
  const sender = document.createElement("div");
  sender.className = "log-sender";
  sender.textContent = message.sender || "Unknown node";
  const text = document.createElement("div");
  text.className = "log-text";
  text.textContent = message.text;
  content.append(sender, text);
  const timeLabel = document.createElement("time");
  timeLabel.className = "log-time";
  timeLabel.textContent = time;
  timeLabel.dateTime = message.received_at;
  entry.append(timeLabel, content);
  elements.log.append(entry);
  filterLog();
  if (Number(message.channel_index) === selectedChannel) {
    elements.log.scrollTop = elements.log.scrollHeight;
  }
}

function openEventStream() {
  socket?.close();
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(`${scheme}//${location.host}/api/events`);
  socket.addEventListener("message", (event) => {
    const payload = JSON.parse(event.data);
    if (payload.type === "message") addMessage(payload);
  });
  socket.addEventListener("close", () => {
    if (radio) setTimeout(openEventStream, 1500);
  });
}

async function scanRadios() {
  elements.scan.disabled = true;
  elements.scan.innerHTML = '<span class="scan-icon" aria-hidden="true">↻</span> Scanning…';
  try {
    const devices = await request("/api/devices");
    elements.deviceSelect.replaceChildren();
    if (!devices.length) {
      elements.deviceSelect.add(new Option("No Meshtastic radios found", ""));
      showToast("No Meshtastic BLE radios found nearby.");
    } else {
      elements.deviceSelect.add(new Option("Select a radio", ""));
      for (const device of devices) {
        elements.deviceSelect.add(new Option(`${device.name}  ·  ${device.address}`, device.address));
      }
      showToast(`${devices.length} radio${devices.length === 1 ? "" : "s"} found.`);
    }
    elements.deviceSelect.disabled = false;
    elements.connect.disabled = devices.length === 0;
  } catch (error) {
    showToast(error.message);
  } finally {
    elements.scan.disabled = false;
    elements.scan.innerHTML = '<span class="scan-icon" aria-hidden="true">↻</span> Scan radios';
  }
}

async function connectRadio() {
  const address = elements.deviceSelect.value;
  if (!address) return showToast("Choose a radio first.");
  elements.connect.disabled = true;
  elements.connect.textContent = "Connecting…";
  try {
    const result = await request("/api/connect", {
      method: "POST",
      body: JSON.stringify({ address }),
    });
    radio = result;
    channels = result.channels;
    selectedChannel = channels[0]?.index ?? null;
    elements.radioName.textContent = elements.deviceSelect.selectedOptions[0]?.textContent.split("  ·")[0] || result.device_name;
    elements.radioMeta.textContent = `${channels.length} enabled channel${channels.length === 1 ? "" : "s"} · Bluetooth LE`;
    elements.footerNode.textContent = result.node_num ? `NODE / ${result.node_num}` : "RADIO CONNECTED";
    elements.selectionCopy.textContent = selectedChannel === null ? "No channel selected" : `Selected: ${channels[0].name}`;
    elements.logChannel.textContent = selectedChannel === null ? "No channel" : channels[0].name;
    renderChannels();
    setConnected(true);
    openEventStream();
    showToast("Radio connected. Listening for messages.");
  } catch (error) {
    showToast(error.message);
  } finally {
    elements.connect.disabled = !elements.deviceSelect.value;
    elements.connect.innerHTML = '<span class="button-dot" aria-hidden="true"></span> Connect';
  }
}

async function disconnectRadio() {
  socket?.close();
  socket = null;
  try {
    await request("/api/disconnect", { method: "POST" });
  } catch (error) {
    showToast(error.message);
  }
  radio = null;
  channels = [];
  selectedChannel = null;
  elements.radioName.textContent = "No radio selected";
  elements.radioMeta.textContent = "Scan nearby Meshtastic devices";
  elements.footerNode.textContent = "RADIO ID --";
  elements.selectionCopy.textContent = "No channel selected";
  elements.logChannel.textContent = "No channel";
  elements.connect.disabled = !elements.deviceSelect.value;
  renderChannels();
  setConnected(false);
  showToast("Radio disconnected.");
}

async function sendMessage() {
  if (!radio || selectedChannel === null) return;
  elements.send.disabled = true;
  elements.send.innerHTML = "<span>Sending…</span>";
  try {
    await request("/api/send", {
      method: "POST",
      body: JSON.stringify({ channel_index: selectedChannel }),
    });
    showToast(`Sent to ${channels.find((channel) => channel.index === selectedChannel)?.name}.`);
  } catch (error) {
    showToast(error.message);
  } finally {
    elements.send.innerHTML = '<span>Send message</span><span class="send-arrow" aria-hidden="true">↗</span>';
    elements.send.disabled = !radio || selectedChannel === null;
  }
}

elements.deviceSelect.addEventListener("change", () => {
  elements.connect.disabled = !elements.deviceSelect.value;
});
elements.scan.addEventListener("click", scanRadios);
elements.connect.addEventListener("click", connectRadio);
elements.disconnect.addEventListener("click", disconnectRadio);
elements.send.addEventListener("click", sendMessage);
elements.clear.addEventListener("click", () => {
  elements.log.replaceChildren();
  receivedCount = 0;
  filterLog();
});
elements.sensorRefresh.addEventListener("click", refreshSensors);

setConnected(false);
renderSensors({});
refreshSensors();
setInterval(refreshSensors, SENSOR_POLL_INTERVAL);
openMqttEventStream();