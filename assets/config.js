window.MESH_MQTT_BRIDGE_URL =
  location.hostname === "localhost" || location.hostname === "127.0.0.1"
    ? location.origin
    : "";
