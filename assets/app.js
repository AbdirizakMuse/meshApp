import {
  connectMeshtasticMqtt,
  disconnectMeshtasticMqtt,
  publishMeshtasticText,
  validateChannelKey,
} from "./mqtt.js";
import { MeshDevice, Types } from "https://esm.sh/@meshtastic/core@2.6.7?bundle";
import { TransportWebBluetooth } from "https://esm.sh/@meshtastic/transport-web-bluetooth@0.1.5?bundle";

const MAX_MESSAGE_BYTES = 233;
const MESHTASTIC_SERVICE_UUID = "6ba1b218-15a8-461f-9fa8-5dcae273eafd";
const RADIO_CONFIG_TIMEOUT = 15_000;
const SENSOR_API_URL = "https://nodered.nicktorstenson.com/sensor-api";
const SENSOR_POLL_INTERVAL = 30_000;
const MQTT_ROOT_TOPIC = "msh/US";
const MQTT_CHANNEL = "SENG3240";
const MQTT_KEY_STORAGE = "mesh-dispatch-mqtt-channel-key";
const MQTT_MODE_STORAGE = "mesh-dispatch-transport-mode";
const MQTT_USERNAME = "meshdev";
const MQTT_PASSWORD = "large4cats";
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
  radioMessage: document.querySelector("#radio-message"),
  radioMessageBytes: document.querySelector("#radio-message-bytes"),
  soilHumidity: document.querySelector("#soil-humidity"),
  soilHumiditySend: document.querySelector("#soil-humidity-send"),
  clear: document.querySelector("#clear-button"),
  footerNode: document.querySelector("#footer-node"),
  footerTransport: document.querySelector("#footer-transport"),
  toast: document.querySelector("#toast"),
  sensorGrid: document.querySelector("#sensor-grid"),
  sensorApiStatus: document.querySelector("#sensor-api-status"),
  sensorRefresh: document.querySelector("#sensor-refresh"),
  sensorUpdated: document.querySelector("#sensor-updated"),
  modeRadio: document.querySelector("#mode-radio"),
  modeMqtt: document.querySelector("#mode-mqtt"),
  radioView: document.querySelector("#lora-mode-view"),
  mqttView: document.querySelector("#mqtt-mode-view"),
  mqttStatus: document.querySelector("#mqtt-status"),
  mqttLog: document.querySelector("#mqtt-log"),
  mqttMessage: document.querySelector("#mqtt-message"),
  mqttSend: document.querySelector("#mqtt-send"),
  mqttChangeKey: document.querySelector("#mqtt-change-key"),
  mqttKeyDialog: document.querySelector("#mqtt-key-dialog"),
  mqttKeyForm: document.querySelector("#mqtt-key-form"),
  mqttKeyInput: document.querySelector("#mqtt-key-input"),
  mqttKeyError: document.querySelector("#mqtt-key-error"),
  mqttKeyCancel: document.querySelector("#mqtt-key-cancel"),
};

let channels = [];
let selectedChannel = null;
let radio = null;
let bluetoothDevice = null;
let radioNodeNum = "";
let knownNodes = new Map();
let radioConfigTimer;
let receivedCount = 0;
let toastTimer;
let sensorRequestActive = false;
let mqttController = null;
let mqttStatus = "Not configured";
let transportMode = "radio";
let mqttKeyDialogHasSavedKey = false;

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
  mqttStatus = status;
  elements.mqttStatus.textContent = status;
  elements.mqttStatus.classList.toggle("connected", status === "Connected");
  updateConnectionIndicator();
  updateSendButton();
}

function addMqttLogEntry({ topic, sender, text, receivedAt }) {
  document.querySelector("#mqtt-empty")?.remove();
  const entry = document.createElement("article");
  entry.className = "mqtt-entry";
  const heading = document.createElement("div");
  heading.className = "mqtt-entry-heading";
  const topicLabel = document.createElement("code");
  topicLabel.textContent = topic;
  const time = document.createElement("time");
  time.textContent = new Date(receivedAt).toLocaleTimeString();
  heading.append(topicLabel, time);

  const payload = document.createElement("pre");
  payload.textContent = sender ? `${sender}: ${text}` : text;
  entry.append(heading, payload);
  elements.mqttLog.prepend(entry);
  while (elements.mqttLog.children.length > 20) {
    elements.mqttLog.lastElementChild.remove();
  }
}

function connectMqtt() {
  if (mqttController) return;
  let key;
  try {
    key = localStorage.getItem(MQTT_KEY_STORAGE);
  } catch (error) {
    renderMqttStatus("Browser storage unavailable");
    showToast(`Could not read the saved channel key: ${error.message}`);
    return;
  }
  if (!key) {
    renderMqttStatus("Channel key required");
    openMqttKeyDialog(false);
    return;
  }
  if (!window.MESH_MQTT_WS_URL) {
    renderMqttStatus("Worker not configured");
    showToast("Deploy this app's Cloudflare Worker and set its WSS URL in assets/config.js.");
    return;
  }

  try {
    mqttController = connectMeshtasticMqtt({
      url: window.MESH_MQTT_WS_URL,
      root: MQTT_ROOT_TOPIC,
      channel: MQTT_CHANNEL,
      key,
      username: MQTT_USERNAME,
      password: MQTT_PASSWORD,
    }, {
      onStatus: renderMqttStatus,
      onError: (message) => {
        addMqttLogEntry({ topic: "MQTT", text: message, receivedAt: new Date().toISOString() });
        showToast(message);
      },
      onInfo: (message) => {
        addMqttLogEntry({ topic: "MQTT", text: message, receivedAt: new Date().toISOString() });
      },
      onMessage: addMqttLogEntry,
    });
    elements.footerNode.textContent = `MQTT / ${mqttController.nodeId}`;
  } catch (error) {
    renderMqttStatus("Connection error");
    showToast(error.message);
  }
}

function disconnectMqtt() {
  disconnectMeshtasticMqtt(mqttController);
  mqttController = null;
  if (transportMode === "mqtt") elements.footerNode.textContent = "MQTT NODE --";
  renderMqttStatus(window.MESH_MQTT_WS_URL ? "Disconnected" : "Worker not configured");
}

function openMqttKeyDialog(hasSavedKey) {
  mqttKeyDialogHasSavedKey = hasSavedKey;
  elements.mqttKeyInput.value = "";
  elements.mqttKeyError.textContent = "";
  elements.mqttKeyDialog.showModal();
}

function setTransportMode(mode, persist = true) {
  if (mode !== "radio" && mode !== "mqtt") return;
  if (transportMode !== mode && mode === "radio" && mqttController) {
    disconnectMqtt();
  }

  transportMode = mode;
  elements.modeRadio.classList.toggle("selected", mode === "radio");
  elements.modeRadio.setAttribute("aria-pressed", String(mode === "radio"));
  elements.modeMqtt.classList.toggle("selected", mode === "mqtt");
  elements.modeMqtt.setAttribute("aria-pressed", String(mode === "mqtt"));
  elements.radioView.hidden = mode !== "radio";
  elements.mqttView.hidden = mode !== "mqtt";
  elements.footerTransport.textContent = mode === "mqtt" ? "MQTT" : "LoRa";
  elements.footerNode.textContent = mode === "radio"
    ? radioNodeNum ? `NODE / ${radioNodeNum}` : "RADIO ID --"
    : mqttController ? `MQTT / ${mqttController.nodeId}` : "MQTT NODE --";

  if (persist) {
    try {
      localStorage.setItem(MQTT_MODE_STORAGE, mode);
    } catch (error) {
      showToast(`Could not remember the messaging mode: ${error.message}`);
    }
  }

  updateConnectionIndicator();
  updateSendButton();
  if (mode === "mqtt" && !mqttController) connectMqtt();
}

function updateConnectionIndicator() {
  if (transportMode === "mqtt") {
    elements.status.textContent = `MQTT · ${mqttStatus}`;
    elements.statusDot.classList.toggle("connected", mqttStatus === "Connected");
    return;
  }
  const connected = Boolean(radio);
  elements.status.textContent = connected ? "LoRa · Connected" : "LoRa · Not connected";
  elements.statusDot.classList.toggle("connected", connected);
}

function updateSendButton() {
  const radioReady = Boolean(radio && selectedChannel !== null);
  const mqttReady = Boolean(mqttController?.client.connected);
  const radioText = elements.radioMessage.value;
  const radioMessageBytes = new TextEncoder().encode(radioText).length;
  const soilHumidityText = elements.soilHumidity.value;
  const soilHumidityValue = Number(soilHumidityText);
  const soilHumidityPayload = soilHumidityText !== "" && Number.isFinite(soilHumidityValue)
    ? buildSoilHumidityMessage(soilHumidityValue)
    : "";
  elements.radioMessageBytes.textContent = `${radioMessageBytes} / ${MAX_MESSAGE_BYTES} bytes`;
  elements.radioMessageBytes.classList.toggle("over-limit", radioMessageBytes > MAX_MESSAGE_BYTES);
  elements.send.disabled = transportMode !== "radio"
    || !radioReady
    || !radioText.trim()
    || radioMessageBytes > MAX_MESSAGE_BYTES;
  elements.soilHumiditySend.disabled = transportMode !== "radio"
    || !radioReady
    || !soilHumidityPayload
    || new TextEncoder().encode(soilHumidityPayload).length > MAX_MESSAGE_BYTES;
  elements.mqttSend.disabled = transportMode !== "mqtt"
    || !mqttReady
    || !elements.mqttMessage.value.trim();
}

function buildSoilHumidityMessage(value) {
  return JSON.stringify({
    node_id: "Ahmed",
    timestamp: new Date().toISOString(),
    data_packs: [{ variable: "Soil humidity", value }],
  });
}

function setConnected(connected) {
  elements.scan.disabled = connected;
  elements.deviceSelect.disabled = connected;
  elements.connect.hidden = connected;
  elements.disconnect.hidden = !connected;
  elements.selectionLight.classList.toggle("active", selectedChannel !== null);
  updateConnectionIndicator();
  updateSendButton();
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
  updateSendButton();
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

async function scanRadios() {
  elements.scan.disabled = true;
  elements.scan.innerHTML = '<span class="scan-icon" aria-hidden="true">↻</span> Choose radio…';
  try {
    if (!window.isSecureContext || !navigator.bluetooth) {
      throw new Error("Bluetooth access requires Chrome or Edge on HTTPS (or localhost).");
    }

    bluetoothDevice = await navigator.bluetooth.requestDevice({
      filters: [{ services: [MESHTASTIC_SERVICE_UUID] }],
    });
    elements.deviceSelect.replaceChildren();
    elements.deviceSelect.add(new Option(bluetoothDevice.name || "Meshtastic radio", bluetoothDevice.id));
    elements.deviceSelect.disabled = false;
    elements.connect.disabled = false;
    showToast("Radio selected. Connect when ready.");
  } catch (error) {
    showToast(error.message);
  } finally {
    elements.scan.disabled = false;
    elements.scan.innerHTML = '<span class="scan-icon" aria-hidden="true">↻</span> Find radio';
  }
}

async function connectRadio() {
  if (!bluetoothDevice) return showToast("Choose a radio first.");
  elements.connect.disabled = true;
  elements.connect.textContent = "Connecting…";
  try {
    const transport = await TransportWebBluetooth.createFromDevice(bluetoothDevice);
    const device = new MeshDevice(transport);
    // Avoid tslog's Node-only error inspection breaking browser packet decoding.
    device.log.settings.minLevel = 5;
    radio = device;
    channels = [];
    selectedChannel = null;
    knownNodes = new Map();
    radioNodeNum = "";
    let receivedRadioData = false;
    let receivedChannelPackets = 0;
    let channelFallbackRequested = false;
    elements.radioName.textContent = bluetoothDevice.name || "Meshtastic radio";
    elements.radioMeta.textContent = "Connected · loading channels";
    elements.footerNode.textContent = "RADIO CONNECTED";
    elements.selectionCopy.textContent = "Loading channels…";
    elements.logChannel.textContent = "Loading channels…";

    device.events.onFromRadio.subscribe(() => {
      receivedRadioData = true;
    });
    device.events.onChannelPacket.subscribe((channel) => {
      receivedChannelPackets += 1;
      if (receivedChannelPackets === 1 && channelFallbackRequested) {
        showToast("Radio channels loaded.");
      }
      clearTimeout(radioConfigTimer);
      radioConfigTimer = null;
      const activeChannels = channels.filter((item) => item.index !== channel.index);
      if (channel.role !== 0) {
        activeChannels.push({
          index: channel.index,
          name: channel.settings?.name || (channel.index === 0 ? "Primary" : `Channel ${channel.index}`),
        });
      }
      channels = activeChannels.sort((left, right) => left.index - right.index);
      if (!channels.some((item) => item.index === selectedChannel)) {
        selectedChannel = channels[0]?.index ?? null;
      }
      if (selectedChannel === null) {
        elements.selectionCopy.textContent = "No channel selected";
        elements.logChannel.textContent = "No channel";
      } else {
        const selected = channels.find((item) => item.index === selectedChannel);
        elements.selectionCopy.textContent = `Selected: ${selected.name}`;
        elements.logChannel.textContent = selected.name;
      }
      elements.radioMeta.textContent = channels.length
        ? `${channels.length} enabled channel${channels.length === 1 ? "" : "s"} · Bluetooth LE`
        : "No enabled channels · Bluetooth LE";
      renderChannels();
      updateSendButton();
    });
    device.events.onMyNodeInfo.subscribe((info) => {
      radioNodeNum = info.myNodeNum != null ? Number(info.myNodeNum).toString(16) : "";
      elements.footerNode.textContent = radioNodeNum ? `NODE / ${radioNodeNum}` : "RADIO CONNECTED";
    });
    device.events.onDeviceStatus.subscribe((status) => {
      if (status === Types.DeviceStatusEnum.DeviceConfigured) {
        if (receivedChannelPackets === 0 && !channelFallbackRequested) {
          channelFallbackRequested = true;
          elements.radioMeta.textContent = "Radio configured · requesting channels";
          Promise.all(Array.from({ length: 8 }, (_, index) => device.getChannel(index))).catch((error) => {
            showToast(`Could not request radio channels: ${error.message}`);
          });
          return;
        }
        if (receivedChannelPackets > 0) {
          clearTimeout(radioConfigTimer);
          radioConfigTimer = null;
          showToast(channels.length ? "Radio connected. Listening for messages." : "Connected, but the radio has no enabled channels.");
        }
      }
    });
    device.events.onNodeInfoPacket.subscribe((info) => {
      const user = info.user;
      if (user?.longName || user?.shortName) {
        knownNodes.set(Number(info.num), user.longName || user.shortName);
      }
    });
    device.events.onMessagePacket.subscribe((packet) => {
      const sender = knownNodes.get(Number(packet.from)) || `!${Number(packet.from).toString(16)}`;
      addMessage({
        channel_index: packet.channel,
        text: packet.data,
        sender,
        received_at: packet.rxTime instanceof Date ? packet.rxTime.toISOString() : new Date().toISOString(),
      });
    });

    bluetoothDevice.addEventListener("gattserverdisconnected", handleRadioDisconnected, { once: true });
    setConnected(true);
    renderChannels();
    showToast("Connected to radio. Loading channels…");
    radioConfigTimer = setTimeout(() => {
      radioConfigTimer = null;
      if (radio !== device || receivedChannelPackets > 0) return;
      elements.radioMeta.textContent = "Connected · no channel data";
      elements.selectionCopy.textContent = "Channel data unavailable";
      elements.logChannel.textContent = "No channel";
      showToast(receivedRadioData
        ? "The radio responded but sent no channel data. Disconnect and reconnect to retry."
        : "Bluetooth connected, but the radio did not respond. Check its BLE connection and reconnect.");
    }, RADIO_CONFIG_TIMEOUT);
    device.configure().catch((error) => {
      showToast(`Could not load radio configuration: ${error.message}`);
    });
  } catch (error) {
    clearTimeout(radioConfigTimer);
    radioConfigTimer = null;
    radio = null;
    showToast(error.message);
  } finally {
    elements.connect.disabled = !bluetoothDevice;
    elements.connect.innerHTML = '<span class="button-dot" aria-hidden="true"></span> Connect';
  }
}

async function disconnectRadio() {
  const connectedRadio = radio;
  radio = null;
  if (bluetoothDevice) {
    bluetoothDevice.removeEventListener("gattserverdisconnected", handleRadioDisconnected);
  }
  try {
    await connectedRadio?.disconnect();
  } catch (error) {
    showToast(error.message);
  }
  resetRadioState();
  showToast("Radio disconnected.");
}

function handleRadioDisconnected() {
  radio = null;
  resetRadioState();
  showToast("Radio disconnected.");
}

function resetRadioState() {
  clearTimeout(radioConfigTimer);
  radioConfigTimer = null;
  channels = [];
  selectedChannel = null;
  radioNodeNum = "";
  knownNodes = new Map();
  elements.radioName.textContent = "No radio selected";
  elements.radioMeta.textContent = "Choose a Meshtastic radio over Bluetooth";
  elements.footerNode.textContent = "RADIO ID --";
  elements.selectionCopy.textContent = "No channel selected";
  elements.logChannel.textContent = "No channel";
  elements.connect.disabled = !elements.deviceSelect.value;
  renderChannels();
  setConnected(false);
}

async function sendMessage() {
  const text = elements.radioMessage.value;
  if (transportMode !== "radio" || !radio || selectedChannel === null) return;
  if (!text.trim()) {
    showToast("Enter a message first.");
    return;
  }
  if (new TextEncoder().encode(text).length > MAX_MESSAGE_BYTES) {
    showToast(`Meshtastic messages are limited to ${MAX_MESSAGE_BYTES} UTF-8 bytes.`);
    return;
  }
  elements.send.disabled = true;
  elements.send.innerHTML = "<span>Sending…</span>";
  try {
    await radio.sendText(text, "broadcast", true, selectedChannel);
    elements.radioMessage.value = "";
    showToast("Sent via LoRa.");
  } catch (error) {
    showToast(error.message);
  } finally {
    elements.send.innerHTML = '<span>Send via LoRa</span><span class="send-arrow" aria-hidden="true">↗</span>';
    updateSendButton();
  }
}

async function sendSoilHumidity() {
  const inputValue = elements.soilHumidity.value;
  const value = Number(inputValue);
  if (transportMode !== "radio" || !radio || selectedChannel === null) return;
  if (!inputValue || !Number.isFinite(value)) {
    showToast("Enter a valid soil humidity number.");
    return;
  }

  const message = buildSoilHumidityMessage(value);
  if (new TextEncoder().encode(message).length > MAX_MESSAGE_BYTES) {
    showToast(`Meshtastic messages are limited to ${MAX_MESSAGE_BYTES} UTF-8 bytes.`);
    return;
  }

  elements.soilHumiditySend.disabled = true;
  elements.soilHumiditySend.innerHTML = "<span>Sending…</span>";
  try {
    await radio.sendText(message, "broadcast", true, selectedChannel);
    elements.soilHumidity.value = "";
    showToast("Soil humidity sent via LoRa.");
  } catch (error) {
    showToast(error.message);
  } finally {
    elements.soilHumiditySend.innerHTML = '<span>Send reading via LoRa</span><span class="send-arrow" aria-hidden="true">↗</span>';
    updateSendButton();
  }
}

async function sendMqttMessage() {
  const text = elements.mqttMessage.value.trim();
  if (transportMode !== "mqtt" || !text || !mqttController?.client.connected) return;
  if (new TextEncoder().encode(text).length > MAX_MESSAGE_BYTES) {
    showToast(`Meshtastic messages are limited to ${MAX_MESSAGE_BYTES} UTF-8 bytes.`);
    return;
  }

  elements.mqttSend.disabled = true;
  try {
    await publishMeshtasticText(mqttController, text);
    const topic = `${mqttController.config.root}/2/e/${mqttController.config.channel}/${mqttController.nodeId}`;
    addMqttLogEntry({
      topic,
      sender: mqttController.nodeId,
      text,
      receivedAt: new Date().toISOString(),
    });
    elements.mqttMessage.value = "";
    showToast("Sent via MQTT.");
  } catch (error) {
    showToast(error.message);
  } finally {
    updateSendButton();
  }
}
elements.deviceSelect.addEventListener("change", () => {
  elements.connect.disabled = !bluetoothDevice;
});
elements.scan.addEventListener("click", scanRadios);
elements.connect.addEventListener("click", connectRadio);
elements.disconnect.addEventListener("click", disconnectRadio);
elements.send.addEventListener("click", sendMessage);
elements.radioMessage.addEventListener("input", updateSendButton);
elements.radioMessage.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing) sendMessage();
});
elements.soilHumidity.addEventListener("input", updateSendButton);
elements.soilHumidity.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing) sendSoilHumidity();
});
elements.soilHumiditySend.addEventListener("click", sendSoilHumidity);
elements.modeRadio.addEventListener("click", () => setTransportMode("radio"));
elements.modeMqtt.addEventListener("click", () => setTransportMode("mqtt"));
elements.mqttSend.addEventListener("click", sendMqttMessage);
elements.mqttMessage.addEventListener("input", updateSendButton);
elements.mqttMessage.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing) sendMqttMessage();
});
elements.mqttChangeKey.addEventListener("click", () => {
  let hasSavedKey;
  try {
    hasSavedKey = Boolean(localStorage.getItem(MQTT_KEY_STORAGE));
  } catch (error) {
    showToast(`Could not read the saved channel key: ${error.message}`);
    return;
  }
  if (mqttController) disconnectMqtt();
  openMqttKeyDialog(hasSavedKey);
});
elements.mqttKeyForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const key = elements.mqttKeyInput.value.trim();
  try {
    validateChannelKey(key);
  } catch (error) {
    elements.mqttKeyError.textContent = error.message;
    return;
  }
  try {
    localStorage.setItem(MQTT_KEY_STORAGE, key);
  } catch (error) {
    elements.mqttKeyError.textContent = `Could not save the key in this browser: ${error.message}`;
    return;
  }
  elements.mqttKeyDialog.close();
  elements.mqttKeyInput.value = "";
  if (transportMode === "mqtt") connectMqtt();
});
elements.mqttKeyCancel.addEventListener("click", () => {
  elements.mqttKeyDialog.close();
  elements.mqttKeyInput.value = "";
  if (transportMode === "mqtt") {
    if (mqttKeyDialogHasSavedKey) connectMqtt();
    else setTransportMode("radio");
  }
});
elements.mqttKeyDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  elements.mqttKeyCancel.click();
});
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
renderMqttStatus(window.MESH_MQTT_WS_URL ? "Disconnected" : "Worker not configured");
let savedMode = "radio";
try {
  savedMode = localStorage.getItem(MQTT_MODE_STORAGE) === "mqtt" ? "mqtt" : "radio";
} catch (error) {
  console.warn("Could not read the saved messaging mode:", error);
}
setTransportMode(savedMode, false);