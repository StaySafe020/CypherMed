import { Server as SocketIOServer } from "socket.io";
import { Server as HTTPServer } from "http";
import prisma from "../prisma";
import { sessionStore } from "../auth/siwx";
import { checkAccessToken } from "../auth/tokens";

// Store connected clients by wallet address
const connectedClients = new Map<string, string[]>(); // wallet -> socketIds[]

export let io: SocketIOServer;

// Longest delay setTimeout accepts; sessions are shorter, the cap only guards against overflow
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Initialize Socket.IO server.
 *
 * A client connects with the access token of its sign-in (`io(url, { auth: { token } })`). The handshake is refused
 * without a valid token of an active session, and the socket only ever joins the room of the token's wallet: the
 * wallet is never taken from the client. The socket is closed when the token expires or the session logs out.
 */
export function initializeSocketIO(httpServer: HTTPServer) {
  io = new SocketIOServer(httpServer, {
    cors: {
      origin: "*", // The token in the handshake authenticates the client, not its origin
      methods: ["GET", "POST"],
    },
  });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== "string" || !token) {
      return next(new Error("Authentication required"));
    }
    try {
      const check = await checkAccessToken(token);
      if ("error" in check) {
        return next(new Error(check.error));
      }
      socket.data.wallet = check.claims.walletAddress;
      socket.data.sid = check.claims.sid;
      socket.data.expiresAt = (check.claims.exp ?? 0) * 1000;
      next();
    } catch (err) {
      next(new Error("Authentication failed"));
    }
  });

  io.on("connection", (socket) => {
    const wallet: string = socket.data.wallet;
    const sid: string = socket.data.sid;
    console.log(`Client connected: ${socket.id}`);

    if (!connectedClients.has(wallet)) {
      connectedClients.set(wallet, []);
    }
    connectedClients.get(wallet)!.push(socket.id);
    socket.join(wallet);

    // The socket lives no longer than its access token; the client reconnects with a fresh one
    const expiry = setTimeout(
      () => socket.disconnect(true),
      Math.min(Math.max(socket.data.expiresAt - Date.now(), 0), MAX_TIMER_MS)
    );

    socket.emit("authenticated", { wallet, socketId: socket.id });
    sendUnreadCount(wallet);

    // Kept for clients of the old handshake: the wallet comes from the token, the argument is ignored
    socket.on("authenticate", () => {
      socket.emit("authenticated", { wallet, socketId: socket.id });
    });

    /** Whether the session of the socket is still active; closes the socket when it is not. */
    async function sessionActive(): Promise<boolean> {
      if (await sessionStore.get(sid)) return true;
      socket.disconnect(true);
      return false;
    }

    // Mark one notification of the signed-in wallet as read
    socket.on("mark_read", async (data: { notificationId?: unknown }) => {
      try {
        if (!(await sessionActive())) return;
        const patient = await prisma.patient.findUnique({
          where: { wallet },
        });
        const notificationId = data?.notificationId;
        const updated =
          patient && typeof notificationId === "string"
            ? await prisma.notification.updateMany({
                where: { id: notificationId, patientId: patient.id },
                data: { read: true, readAt: new Date() },
              })
            : { count: 0 };
        if (updated.count === 0) {
          socket.emit("error", { message: "Notification not found" });
          return;
        }

        // Send updated count
        sendUnreadCount(wallet);
      } catch (error) {
        socket.emit("error", {
          message: "Failed to mark notification as read",
        });
      }
    });

    // Mark all notifications of the signed-in wallet as read
    socket.on("mark_all_read", async () => {
      try {
        if (!(await sessionActive())) return;
        const patient = await prisma.patient.findUnique({
          where: { wallet },
        });

        if (patient) {
          await prisma.notification.updateMany({
            where: {
              patientId: patient.id,
              read: false,
            },
            data: {
              read: true,
              readAt: new Date(),
            },
          });

          // Send updated count
          sendUnreadCount(wallet);
        }
      } catch (error) {
        socket.emit("error", { message: "Failed to mark all as read" });
      }
    });

    socket.on("disconnect", () => {
      console.log(`Client disconnected: ${socket.id}`);
      clearTimeout(expiry);

      // Remove socket from connected clients
      const socketIds = connectedClients.get(wallet);
      if (socketIds) {
        const index = socketIds.indexOf(socket.id);
        if (index > -1) socketIds.splice(index, 1);
        if (socketIds.length === 0) connectedClients.delete(wallet);
      }
    });
  });

  return io;
}

/**
 * Close the sockets of a session, after logout revoked it
 */
export async function disconnectSession(sid: string) {
  if (!io) return;
  const sockets = await io.fetchSockets();
  for (const socket of sockets) {
    if (socket.data.sid === sid) socket.disconnect(true);
  }
}

/**
 * Send notification to a specific wallet
 */
export async function sendNotificationToWallet(
  wallet: string,
  notification: {
    type: string;
    title: string;
    message: string;
    priority?: string;
    metadata?: any;
  }
) {
  if (!io) {
    console.error("Socket.IO not initialized");
    return;
  }

  // Emit to all sockets connected to this wallet
  io.to(wallet).emit("notification", notification);
}

/**
 * Send unread notification count to a wallet
 */
export async function sendUnreadCount(wallet: string) {
  if (!io) return;

  try {
    const patient = await prisma.patient.findUnique({
      where: { wallet },
    });

    if (patient) {
      const unreadCount = await prisma.notification.count({
        where: {
          patientId: patient.id,
          read: false,
        },
      });

      io.to(wallet).emit("unread_count", { count: unreadCount });
    }
  } catch (error) {
    console.error("Failed to send unread count:", error);
  }
}

/**
 * Get connected clients for a wallet
 */
export function getConnectedClients(wallet: string): string[] {
  return connectedClients.get(wallet) || [];
}

/**
 * Check if a wallet is connected
 */
export function isWalletConnected(wallet: string): boolean {
  const socketIds = connectedClients.get(wallet);
  return socketIds !== undefined && socketIds.length > 0;
}
