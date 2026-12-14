import { connect } from "cloudflare:sockets";

const BROKER = { hostname: "mqtt.meshtastic.org", port: 8883 };
const MAX_CLIENT_FRAME_BYTES = 1_048_576;

function allowedOrigins(env) {
  return (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function response(message, status) {
  return new Response(message, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname !== "/mqtt") return response("Not found", 404);
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return response("WebSocket upgrade required", 426);
    }

    const origins = allowedOrigins(env);
    if (!origins.length) return response("ALLOWED_ORIGINS is not configured", 503);
    if (!origins.includes(request.headers.get("Origin") || "")) {
      return response("Origin is not allowed", 403);
    }

    const protocols = (request.headers.get("Sec-WebSocket-Protocol") || "")
      .split(",")
      .map((protocol) => protocol.trim());
    if (!protocols.includes("mqtt")) {
      return response("MQTT WebSocket subprotocol required", 426);
    }

    let socket;
    try {
      socket = connect(BROKER, { secureTransport: "on" });
      await socket.opened;
    } catch (error) {
      if (socket) await socket.close().catch(() => {});
      console.error("Could not connect to Meshtastic MQTT broker:", error);
      return response("Could not connect to Meshtastic MQTT broker", 502);
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept({ allowHalfOpen: true });
    server.binaryType = "arraybuffer";

    const writer = socket.writable.getWriter();
    let closing = false;
    let writeQueue = Promise.resolve();

    const closeTunnel = async (code = 1000, reason = "Tunnel closed") => {
      if (closing) return;
      closing = true;
      if (server.readyState === WebSocket.OPEN) {
        try {
          server.close(code, reason);
        } catch (error) {
          console.warn("Could not close MQTT WebSocket cleanly:", error);
        }
      }
      try {
        await socket.close();
      } catch (error) {
        console.warn("Could not close MQTT TCP socket cleanly:", error);
      }
    };

    server.addEventListener("message", (event) => {
      let bytes;
      if (event.data instanceof ArrayBuffer) {
        bytes = new Uint8Array(event.data);
      } else if (ArrayBuffer.isView(event.data)) {
        bytes = new Uint8Array(
          event.data.buffer,
          event.data.byteOffset,
          event.data.byteLength,
        );
      } else {
        void closeTunnel(1003, "Binary MQTT frames required");
        return;
      }
      if (bytes.byteLength > MAX_CLIENT_FRAME_BYTES) {
        void closeTunnel(1009, "MQTT frame is too large");
        return;
      }

      writeQueue = writeQueue
        .then(() => writer.write(bytes))
        .catch((error) => {
          console.error("Could not forward MQTT frame:", error);
          return closeTunnel(1011, "MQTT tunnel write failed");
        });
    });

    server.addEventListener("close", () => {
      void closeTunnel();
    });
    server.addEventListener("error", () => {
      void closeTunnel(1011, "WebSocket error");
    });

    const brokerToClient = (async () => {
      const reader = socket.readable.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (server.readyState !== WebSocket.OPEN) break;
          server.send(value);
        }
      } catch (error) {
        console.error("Could not forward broker data:", error);
        await closeTunnel(1011, "MQTT tunnel read failed");
        return;
      }
      await closeTunnel();
    })();

    ctx.waitUntil(brokerToClient);
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": "mqtt" },
    });
  },
};
