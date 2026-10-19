// Simple WebSocket test client for CypherMed
const io = require("socket.io-client");

const url = process.env.WEBSOCKET_URL || "http://localhost:3000";
// The access token of a sign-in (accessToken of POST /api/auth/verify-signature)
const token = process.argv[2];
if (!token) {
  console.error("Usage: node backend/scripts/test-websocket.js <access_token>");
  process.exit(1);
}

const socket = io(url, {
  auth: { token },
  transports: ["websocket", "polling"],
});

socket.on("connect", () => {
  console.log("Connected to WebSocket server:", socket.id);
});

socket.on("connect_error", (err) => {
  console.error("Connection refused:", err.message);
});

socket.on("authenticated", (data) => {
  console.log("Authenticated:", data);
});

socket.on("notification", (notification) => {
  console.log("Received notification:", notification);
});

socket.on("unread_count", (data) => {
  console.log("Unread count:", data.count);
});

socket.on("error", (err) => {
  console.error("Socket error:", err);
});

process.on("SIGINT", () => {
  socket.close();
  process.exit();
});

// Usage: node backend/scripts/test-websocket.js <access_token>
