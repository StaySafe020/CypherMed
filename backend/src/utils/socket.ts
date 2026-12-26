import { Server as SocketIOServer } from "socket.io";
import { Server as HTTPServer } from "http";
import jwt, { JwtPayload } from "jsonwebtoken";
import prisma from "../prisma";
import { readJwtSecret, sessionStore, walletOf } from "../auth/siwx";

// Store connected clients by wallet address
const connectedClients = new Map<string, string[]>(); // wallet -> socketIds[]

export let io: SocketIOServer;

/**
 * Initialize Socket.IO server
 */
export function initializeSocketIO(
  httpServer: HTTPServer,
  allowedOrigins: string[]
) {
  io = new SocketIOServer(httpServer, {
    cors: {
      origin: allowedOrigins,
      methods: ["GET", "POST"],
    },
  });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== "string") {
      return next(new Error("Authentication required"));
    }

    try {
      const claims = jwt.verify(token, readJwtSecret(), {
        algorithms: ["HS256"],
      }) as JwtPayload;
      if (
        claims.type !== "access" ||
        typeof claims.sid !== "string" ||
        typeof claims.walletAddress !== "string"
      ) {
        return next(new Error("Invalid or expired token"));
      }

      const session = await sessionStore.get(claims.sid);
      if (
        !session ||
        walletOf(session.session.address) !== claims.walletAddress
      ) {
        return next(new Error("Session expired or revoked"));
      }
      socket.data.walletAddress = claims.walletAddress;
      next();
    } catch {
      next(new Error("Invalid or expired token"));
    }
  });

  io.on("connection", (socket) => {
    const wallet = socket.data.walletAddress as string;
    if (!connectedClients.has(wallet)) connectedClients.set(wallet, []);
    connectedClients.get(wallet)!.push(socket.id);
    socket.join(wallet);
    socket.emit("authenticated", { wallet, socketId: socket.id });
    sendUnreadCount(wallet);

    // Mark notification as read
    socket.on("mark_read", async (data: { notificationId?: unknown }) => {
      try {
        if (typeof data?.notificationId !== "string") {
          socket.emit("error", { message: "Notification ID required" });
          return;
        }
        const patient = await prisma.patient.findUnique({
          where: { wallet },
          select: { id: true },
        });
        if (!patient) {
          socket.emit("error", { message: "Patient not found" });
          return;
        }
        const result = await prisma.notification.updateMany({
          where: { id: data.notificationId, patientId: patient.id },
          data: { read: true, readAt: new Date() },
        });
        if (result.count !== 1) {
          socket.emit("error", { message: "Notification not found" });
          return;
        }
        sendUnreadCount(wallet);
      } catch {
        socket.emit("error", {
          message: "Failed to mark notification as read",
        });
      }
    });

    // Mark all as read
    socket.on("mark_all_read", async () => {
      try {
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
      } catch {
        socket.emit("error", { message: "Failed to mark all as read" });
      }
    });

    socket.on("disconnect", () => {
      // Remove socket from connected clients
      for (const [wallet, socketIds] of connectedClients.entries()) {
        const index = socketIds.indexOf(socket.id);
        if (index > -1) {
          socketIds.splice(index, 1);
          if (socketIds.length === 0) {
            connectedClients.delete(wallet);
          }
          break;
        }
      }
    });
  });

  return io;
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
  } catch {
    console.error("Failed to send unread count");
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
