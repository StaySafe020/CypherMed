import "./env";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { getBase58Decoder } from "@solana/kit";
import { buildMessage, generateNonce } from "@tuwaio/siwx-core";
import prisma from "../src/prisma";
import authRouter, { verifyToken } from "../src/routes/auth";
import accessRequestsRouter from "../src/routes/accessRequests";
import patientsRouter from "../src/routes/patients";
import recordsRouter from "../src/routes/records";
import { frontendOrigins, readJwtSecret, siwxPolicy } from "../src/auth/siwx";
import { createRateLimiter } from "../src/auth/rateLimit";
import { initializeSocketIO } from "../src/utils/socket";
import { createNotification } from "../src/utils/notifications";
import {
  io as connectSocket,
  type Socket as ClientSocket,
} from "socket.io-client";

const DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const ALLOWED_DOMAIN = "localhost:3001";

const base58 = getBase58Decoder();
const createdWallets: string[] = [];
let server: Server;
let baseUrl: string;

/** An Ed25519 key pair that signs like a Solana wallet: base58 address and base58 signatures. */
function newWallet() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const rawPublicKey = publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32);
  const address = base58.decode(rawPublicKey);
  createdWallets.push(address);
  return {
    address,
    sign: (message: string) =>
      base58.decode(sign(null, Buffer.from(message), privateKey)),
  };
}

type Wallet = ReturnType<typeof newWallet>;

async function request(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  { body, token }: { body?: unknown; token?: string } = {}
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function issueNonce(): Promise<string> {
  const { status, body } = await request("POST", "/api/auth/nonce", {
    body: {},
  });
  assert.equal(status, 200);
  return body.nonce;
}

/** The CAIP-122 sign-in message a wallet signs, and its signature. */
async function signIn(
  wallet: Wallet,
  options: {
    domain?: string;
    chainId?: typeof DEVNET | typeof MAINNET;
    nonce?: string;
    withExpiration?: boolean;
    signer?: Wallet;
  } = {}
) {
  const domain = options.domain ?? ALLOWED_DOMAIN;
  const chainId = options.chainId ?? DEVNET;
  const issuedAt = new Date();
  const message = buildMessage({
    domain,
    address: `${chainId}:${wallet.address}` as `${string}:${string}:${string}`,
    statement: "Sign in to CypherMed.",
    uri: `http://${domain}`,
    version: "1",
    chainId,
    nonce: options.nonce ?? (await issueNonce()),
    issuedAt: issuedAt.toISOString(),
    ...(options.withExpiration === false
      ? {}
      : {
          expirationTime: new Date(
            issuedAt.getTime() + 60 * 60 * 1000
          ).toISOString(),
        }),
  });
  const payload = {
    message,
    signature: (options.signer ?? wallet).sign(message),
  };
  return { payload, ...(await verify(payload)) };
}

function verify(payload: { message: string; signature: string }) {
  return request("POST", "/api/auth/verify-signature", { body: payload });
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter);
  app.get("/api/me", verifyToken, (req, res) =>
    res.json({ user: (req as any).user })
  );
  app.use("/api/patients", verifyToken, patientsRouter);
  app.use("/api/records", verifyToken, recordsRouter);
  app.use("/api/access-requests", verifyToken, accessRequestsRouter);
  server = app.listen(0);
  initializeSocketIO(server);
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  const patients = await prisma.patient.findMany({
    where: { wallet: { in: createdWallets } },
    select: { id: true },
  });
  const patientIds = patients.map((patient) => patient.id);
  await prisma.record.deleteMany({
    where: { patientId: { in: patientIds } },
  });
  await prisma.accessGrantOffchain.deleteMany({
    where: { patientId: { in: patientIds } },
  });
  await prisma.notification.deleteMany({
    where: { patientId: { in: patientIds } },
  });
  await prisma.auditEvent.deleteMany({
    where: { patientId: { in: patientIds } },
  });
  await prisma.accessRequest.deleteMany({
    where: { patientId: { in: patientIds } },
  });
  await prisma.provider.deleteMany({
    where: { wallet: { in: createdWallets } },
  });
  await prisma.authSession.deleteMany({
    where: { wallet: { in: createdWallets } },
  });
  await prisma.patient.deleteMany({
    where: { wallet: { in: createdWallets } },
  });
  server.close();
  await prisma.$disconnect();
});

describe("domain verification", () => {
  it("rejects a message signed for another domain", async () => {
    const { status, body } = await signIn(newWallet(), {
      domain: "phishing.example.com",
    });
    assert.equal(status, 401);
    assert.match(body.error, /Domain mismatch/);
  });

  it("signs in with a message for the allowed domain", async () => {
    const wallet = newWallet();
    const { status, body } = await signIn(wallet);
    assert.equal(status, 200);
    assert.equal(typeof body.accessToken, "string");
    assert.equal(typeof body.refreshToken, "string");

    const me = await request("GET", "/api/me", { token: body.accessToken });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.walletAddress, wallet.address);
  });
});

describe("nonce reuse", () => {
  it("accepts a signed message only once", async () => {
    const first = await signIn(newWallet());
    assert.equal(first.status, 200);
    const replay = await verify(first.payload);
    assert.equal(replay.status, 401);
    assert.match(replay.body.error, /Nonce expired or already used/);
  });

  it("rejects a nonce the server did not issue", async () => {
    const { status, body } = await signIn(newWallet(), {
      nonce: generateNonce(),
    });
    assert.equal(status, 401);
    assert.match(body.error, /Nonce expired or already used/);
  });

  it("rejects an expired nonce", async () => {
    const nonce = await issueNonce();
    await prisma.authNonce.update({
      where: { nonce },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const { status, body } = await signIn(newWallet(), { nonce });
    assert.equal(status, 401);
    assert.match(body.error, /Nonce expired or already used/);
  });
});

describe("session revocation", () => {
  it("refreshes the access token while the session is active", async () => {
    const { body } = await signIn(newWallet());
    const refreshed = await request("POST", "/api/auth/refresh", {
      body: { refreshToken: body.refreshToken },
    });
    assert.equal(refreshed.status, 200);
    const me = await request("GET", "/api/me", {
      token: refreshed.body.accessToken,
    });
    assert.equal(me.status, 200);
  });

  it("rejects a refresh token used as an access token", async () => {
    const { body } = await signIn(newWallet());
    const me = await request("GET", "/api/me", { token: body.refreshToken });
    assert.equal(me.status, 401);
  });

  it("rejects the access and refresh tokens after logout", async () => {
    const { body } = await signIn(newWallet());
    assert.equal(
      (await request("GET", "/api/me", { token: body.accessToken })).status,
      200
    );

    const logout = await request("POST", "/api/auth/logout", {
      token: body.accessToken,
    });
    assert.equal(logout.status, 200);

    const me = await request("GET", "/api/me", { token: body.accessToken });
    assert.equal(me.status, 401);
    assert.match(me.body.error, /Session expired or revoked/);
    const refreshed = await request("POST", "/api/auth/refresh", {
      body: { refreshToken: body.refreshToken },
    });
    assert.equal(refreshed.status, 401);
    assert.match(refreshed.body.error, /Session expired or revoked/);
  });
});

describe("other sign-in checks", () => {
  it("rejects a message for a network the app does not use", async () => {
    const { status, body } = await signIn(newWallet(), { chainId: MAINNET });
    assert.equal(status, 401);
    assert.match(body.error, /Chain ID .* is not allowed/);
  });

  it("rejects a signature made by another key", async () => {
    const { status, body } = await signIn(newWallet(), {
      signer: newWallet(),
    });
    assert.equal(status, 401);
    assert.match(body.error, /signature/i);
  });

  it("rejects a message without an expiration time", async () => {
    const { status, body } = await signIn(newWallet(), {
      withExpiration: false,
    });
    assert.equal(status, 401);
    assert.match(body.error, /expiration/i);
  });

  it("reads the allowed frontend origins from SIWX_ALLOWED_ORIGINS", () => {
    const policy = siwxPolicy({
      SIWX_ALLOWED_ORIGINS: "https://a.example.com, https://b.example.com",
    });
    assert.deepEqual(policy.expectedDomain, ["a.example.com", "b.example.com"]);
    assert.deepEqual(policy.expectedUri, [
      "https://a.example.com",
      "https://b.example.com",
    ]);
    assert.throws(() => siwxPolicy({ SIWX_ALLOWED_ORIGINS: "not a url" }));
  });

  it("uses the configured frontend origins for CORS and requires production configuration", () => {
    assert.deepEqual(
      frontendOrigins({
        NODE_ENV: "production",
        SIWX_ALLOWED_ORIGINS:
          "https://app.example.com,https://admin.example.com",
      }).map((origin) => origin.origin),
      ["https://app.example.com", "https://admin.example.com"]
    );
    assert.throws(() => frontendOrigins({ NODE_ENV: "production" }));
  });

  it("requires a JWT secret of at least 32 characters", () => {
    assert.throws(() => readJwtSecret({}));
    assert.throws(() => readJwtSecret({ JWT_SECRET: "too-short" }));
    const secret = "x".repeat(32);
    assert.equal(readJwtSecret({ JWT_SECRET: secret }), secret);
  });
});

const doctor = {
  role: "doctor",
  name: "Dr. Test",
  email: "dr.test@example.com",
  licenseNumber: "LIC-1",
  specialty: "Cardiology",
  institution: "Test Clinic",
};

function roleOf(token: string) {
  return (jwt.decode(token) as JwtPayload).role;
}

describe("roles verified by the server", () => {
  it("signs in as a patient until the wallet registers as a provider", async () => {
    const { body } = await signIn(newWallet());
    assert.equal(body.user.role, "patient");
    assert.equal(roleOf(body.accessToken), "patient");
    const me = await request("GET", "/api/auth/me", {
      token: body.accessToken,
    });
    assert.equal(me.status, 200);
    assert.equal(me.body.role, "patient");
    assert.equal(me.body.provider, null);
  });

  it("registers the signed-in wallet as a provider and issues tokens with that role", async () => {
    const wallet = newWallet();
    const { body } = await signIn(wallet);
    const registered = await request("POST", "/api/auth/provider", {
      token: body.accessToken,
      body: doctor,
    });
    assert.equal(registered.status, 201);
    assert.equal(registered.body.provider.wallet, wallet.address);
    assert.equal(registered.body.provider.role, "doctor");
    assert.equal(registered.body.provider.verificationStatus, "pending");
    assert.equal(roleOf(registered.body.accessToken), "doctor");

    const me = await request("GET", "/api/auth/me", {
      token: registered.body.accessToken,
    });
    assert.equal(me.body.role, "doctor");
    assert.equal(me.body.provider.licenseNumber, "LIC-1");
  });

  it("ignores the wallet and verification status sent by the browser", async () => {
    const wallet = newWallet();
    const { body } = await signIn(wallet);
    const registered = await request("POST", "/api/auth/provider", {
      token: body.accessToken,
      body: {
        ...doctor,
        wallet: newWallet().address,
        verificationStatus: "verified",
      },
    });
    assert.equal(registered.status, 201);
    assert.equal(registered.body.provider.wallet, wallet.address);
    assert.equal(registered.body.provider.verificationStatus, "pending");
  });

  it("rejects an unknown provider role and a missing name", async () => {
    const { body } = await signIn(newWallet());
    const unknown = await request("POST", "/api/auth/provider", {
      token: body.accessToken,
      body: { ...doctor, role: "admin" },
    });
    assert.equal(unknown.status, 400);
    const unnamed = await request("POST", "/api/auth/provider", {
      token: body.accessToken,
      body: { ...doctor, name: "  " },
    });
    assert.equal(unnamed.status, 400);
  });

  it("does not let a wallet register twice", async () => {
    const { body } = await signIn(newWallet());
    const first = await request("POST", "/api/auth/provider", {
      token: body.accessToken,
      body: doctor,
    });
    assert.equal(first.status, 201);
    const second = await request("POST", "/api/auth/provider", {
      token: first.body.accessToken,
      body: { ...doctor, role: "insurer" },
    });
    assert.equal(second.status, 409);
  });

  it("reads the role from the database on sign-in and on refresh", async () => {
    const wallet = newWallet();
    const before = await signIn(wallet);
    await request("POST", "/api/auth/provider", {
      token: before.body.accessToken,
      body: doctor,
    });
    // A refresh token issued before the registration still carries "patient".
    const refreshed = await request("POST", "/api/auth/refresh", {
      body: { refreshToken: before.body.refreshToken },
    });
    assert.equal(refreshed.status, 200);
    assert.equal(roleOf(refreshed.body.accessToken), "doctor");
    const again = await signIn(wallet);
    assert.equal(again.body.user.role, "doctor");
  });

  it("takes the requester's role for an access request from the server", async () => {
    const patient = await signIn(newWallet());
    const providerWallet = newWallet();
    const provider = await signIn(providerWallet);
    const registered = await request("POST", "/api/auth/provider", {
      token: provider.body.accessToken,
      body: doctor,
    });
    await prisma.provider.update({
      where: { wallet: providerWallet.address },
      data: { verificationStatus: "verified" },
    });
    const created = await request("POST", "/api/access-requests", {
      token: registered.body.accessToken,
      body: {
        patientId: patient.body.user.id,
        role: "insurer",
        reason: "Checkup",
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.role, "doctor");
  });

  it("rejects access requests from providers that are not verified yet", async () => {
    const patient = await signIn(newWallet());
    const providerWallet = newWallet();
    const provider = await signIn(providerWallet);
    const registered = await request("POST", "/api/auth/provider", {
      token: provider.body.accessToken,
      body: doctor,
    });
    const body = { patientId: patient.body.user.id, reason: "Checkup" };
    const pending = await request("POST", "/api/access-requests", {
      token: registered.body.accessToken,
      body,
    });
    assert.equal(pending.status, 403);
    assert.match(pending.body.error, /verified/);

    await prisma.provider.update({
      where: { wallet: providerWallet.address },
      data: { verificationStatus: "rejected" },
    });
    const rejected = await request("POST", "/api/access-requests", {
      token: registered.body.accessToken,
      body,
    });
    assert.equal(rejected.status, 403);
    assert.equal(
      await prisma.accessRequest.count({
        where: { requester: providerWallet.address },
      }),
      0
    );
  });

  it("rejects access requests from wallets that are not providers", async () => {
    const patient = await signIn(newWallet());
    const other = await signIn(newWallet());
    const created = await request("POST", "/api/access-requests", {
      token: other.body.accessToken,
      body: { patientId: patient.body.user.id, role: "doctor" },
    });
    assert.equal(created.status, 403);
  });
});

describe("rate limits", () => {
  async function limitedApp(options: { max: number; now: () => number }) {
    const app = express();
    app.set("trust proxy", true);
    app.post(
      "/limited",
      createRateLimiter({ windowMs: 60_000, ...options }),
      (_req, res) => res.json({ ok: true })
    );
    const limited = app.listen(0);
    await once(limited, "listening");
    const url = `http://127.0.0.1:${
      (limited.address() as AddressInfo).port
    }/limited`;
    const hit = (ip: string) =>
      fetch(url, { method: "POST", headers: { "X-Forwarded-For": ip } });
    return { hit, close: () => limited.close() };
  }

  it("answers 429 with Retry-After once a client exceeds the limit", async () => {
    const { hit, close } = await limitedApp({ max: 2, now: () => 1_000 });
    try {
      assert.equal((await hit("203.0.113.1")).status, 200);
      assert.equal((await hit("203.0.113.1")).status, 200);
      const limited = await hit("203.0.113.1");
      assert.equal(limited.status, 429);
      assert.equal(limited.headers.get("retry-after"), "60");
      assert.equal((await hit("203.0.113.2")).status, 200);
    } finally {
      close();
    }
  });

  describe("record and access-request permissions", () => {
    async function signedInWallet() {
      const wallet = newWallet();
      const session = await signIn(wallet);
      assert.equal(session.status, 200);
      return {
        wallet,
        token: session.body.accessToken as string,
        patientId: session.body.user.id as string,
      };
    }

    function encryptedPayload() {
      return {
        algorithm: "AES-256-GCM",
        nonce: Buffer.alloc(12, 7).toString("base64"),
        keyReference: "test-key-v1",
        encryptedPayload: Buffer.alloc(16, 9).toString("base64"),
      };
    }

    it("rejects plaintext record writes and accepts ciphertext-only payloads", async () => {
      const owner = await signedInWallet();
      const plaintext = await request("POST", "/api/records", {
        token: owner.token,
        body: {
          patientId: owner.patientId,
          recordType: "General",
          data: { synthetic: "plaintext" },
        },
      });
      assert.equal(plaintext.status, 400);

      const encrypted = await request("POST", "/api/records", {
        token: owner.token,
        body: {
          patientId: owner.patientId,
          recordType: "General",
          ...encryptedPayload(),
        },
      });
      assert.equal(encrypted.status, 201);
      assert.equal(
        encrypted.body.metadata.encryptedPayload,
        encryptedPayload().encryptedPayload
      );
      assert.equal("originalData" in encrypted.body.metadata, false);
    });

    it("omits legacy plaintext fields from record API metadata responses", async () => {
      const owner = await signedInWallet();
      const payload = encryptedPayload();
      const record = await prisma.record.create({
        data: {
          patientId: owner.patientId,
          recordType: "General",
          dataHash: "synthetic-legacy-test-hash",
          metadata: {
            encryption: {
              algorithm: payload.algorithm,
              nonce: payload.nonce,
              keyReference: payload.keyReference,
            },
            encryptedPayload: payload.encryptedPayload,
            originalData: { diagnosis: "synthetic legacy value" },
            data: { notes: "synthetic legacy value" },
            allergies: ["synthetic legacy value"],
          },
        },
      });

      const response = await request("GET", `/api/records/${record.id}`, {
        token: owner.token,
      });
      assert.equal(response.status, 200);
      assert.deepEqual(Object.keys(response.body.metadata).sort(), [
        "encryptedPayload",
        "encryption",
      ]);
      assert.equal("originalData" in response.body.metadata, false);
      assert.equal("allergies" in response.body.metadata, false);
    });

    it("denies another wallet record create, update, and delete", async () => {
      const owner = await signedInWallet();
      const other = await signedInWallet();
      const existing = await prisma.record.create({
        data: {
          patientId: owner.patientId,
          recordType: "General",
          dataHash: "synthetic-test-hash",
          metadata: {
            encryption: {
              algorithm: "AES-256-GCM",
              nonce: encryptedPayload().nonce,
              keyReference: "test-key-v1",
            },
            encryptedPayload: encryptedPayload().encryptedPayload,
          },
        },
      });

      const create = await request("POST", "/api/records", {
        token: other.token,
        body: {
          patientId: owner.patientId,
          recordType: "General",
          ...encryptedPayload(),
        },
      });
      assert.equal(create.status, 403);

      const update = await request("PATCH", `/api/records/${existing.id}`, {
        token: other.token,
        body: encryptedPayload(),
      });
      assert.equal(update.status, 403);

      const remove = await request("DELETE", `/api/records/${existing.id}`, {
        token: other.token,
        body: { hardDelete: true },
      });
      assert.equal(remove.status, 403);
    });

    it("denies reads after an access grant is revoked", async () => {
      const owner = await signedInWallet();
      const provider = await signedInWallet();
      const record = await prisma.record.create({
        data: {
          patientId: owner.patientId,
          recordType: "General",
          dataHash: "synthetic-test-hash",
          metadata: {
            encryption: {
              algorithm: "AES-256-GCM",
              nonce: encryptedPayload().nonce,
              keyReference: "test-key-v1",
            },
            encryptedPayload: encryptedPayload().encryptedPayload,
          },
        },
      });
      const grant = await prisma.accessGrantOffchain.create({
        data: {
          patientId: owner.patientId,
          provider: provider.wallet.address.toString(),
          role: "doctor",
          allowedTypes: "all",
        },
      });

      const beforeRevoke = await request("GET", `/api/records/${record.id}`, {
        token: provider.token,
      });
      assert.equal(beforeRevoke.status, 200);

      const revoked = await request(
        "DELETE",
        `/api/patients/${owner.patientId}/revoke-access/${grant.id}`,
        { token: owner.token }
      );
      assert.equal(revoked.status, 200);

      const afterRevoke = await request("GET", `/api/records/${record.id}`, {
        token: provider.token,
      });
      assert.equal(afterRevoke.status, 403);
    });

    it("denies batch approval by a wallet that does not own the request's patient", async () => {
      const owner = await signedInWallet();
      const other = await signedInWallet();
      const accessRequest = await prisma.accessRequest.create({
        data: {
          patientId: owner.patientId,
          requester: other.wallet.address.toString(),
          role: "doctor",
          expiresAt: new Date(Date.now() + 60_000),
        },
      });

      const result = await request(
        "POST",
        "/api/access-requests/batch/approve",
        {
          token: other.token,
          body: {
            requestIds: [accessRequest.id],
            approvedBy: owner.wallet.address.toString(),
          },
        }
      );
      assert.equal(result.status, 403);
      assert.equal(
        (
          await prisma.accessRequest.findUnique({
            where: { id: accessRequest.id },
          })
        )?.status,
        "pending"
      );
    });
  });

  it("lets the client back in when the window ends", async () => {
    let now = 1_000;
    const { hit, close } = await limitedApp({ max: 1, now: () => now });
    try {
      assert.equal((await hit("203.0.113.3")).status, 200);
      assert.equal((await hit("203.0.113.3")).status, 429);
      now += 60_000;
      assert.equal((await hit("203.0.113.3")).status, 200);
    } finally {
      close();
    }
  });
});

/** Connects a Socket.IO client, with an access token when given, and reports whether the server accepted it. */
async function connect(token?: string) {
  const socket = connectSocket(baseUrl, {
    auth: token ? { token } : {},
    transports: ["websocket"],
    reconnection: false,
    forceNew: true,
  });
  const result = await new Promise<{ connected: boolean; error?: string }>(
    (resolve) => {
      socket.once("connect", () => resolve({ connected: true }));
      socket.once("connect_error", (err) =>
        resolve({ connected: false, error: err.message })
      );
    }
  );
  return { socket, ...result };
}

/** The payload of the next `event` on the socket, or undefined if it does not come within `timeoutMs`. */
function nextEvent(
  socket: ClientSocket,
  event: string,
  timeoutMs = 500
): Promise<any> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      resolve(undefined);
    }, timeoutMs);
    function onEvent(payload: unknown) {
      clearTimeout(timer);
      resolve(payload);
    }
    socket.once(event, onEvent);
  });
}

describe("live notifications over Socket.IO", () => {
  it("refuses a socket without a valid access token", async () => {
    const anonymous = await connect();
    anonymous.socket.close();
    assert.equal(anonymous.connected, false);

    const forged = await connect("not-a-token");
    forged.socket.close();
    assert.equal(forged.connected, false);

    const { body } = await signIn(newWallet());
    const withRefreshToken = await connect(body.refreshToken);
    withRefreshToken.socket.close();
    assert.equal(withRefreshToken.connected, false);
  });

  it("delivers notifications only to the wallet of the token", async () => {
    const alice = newWallet();
    const bob = newWallet();
    const aliceSignIn = await signIn(alice);
    const bobSignIn = await signIn(bob);
    const aliceSocket = await connect(aliceSignIn.body.accessToken);
    const bobSocket = await connect(bobSignIn.body.accessToken);
    try {
      assert.ok(aliceSocket.connected && bobSocket.connected);
      // The old handshake named the wallet in `authenticate`; another wallet there must not change the room
      const reply = nextEvent(aliceSocket.socket, "authenticated");
      aliceSocket.socket.emit("authenticate", bob.address);
      assert.equal((await reply)?.wallet, alice.address);

      const toAlice = nextEvent(aliceSocket.socket, "notification");
      const toBob = nextEvent(bobSocket.socket, "notification");
      await createNotification({
        patientWallet: bob.address,
        type: "system",
        title: "For Bob",
        message: "Only Bob may see this",
        metadata: { test: true },
      });
      assert.equal((await toBob)?.title, "For Bob");
      assert.equal(await toAlice, undefined);
    } finally {
      aliceSocket.socket.close();
      bobSocket.socket.close();
    }
  });

  it("marks only the notifications of the signed-in wallet as read", async () => {
    const alice = newWallet();
    const bob = newWallet();
    const aliceSignIn = await signIn(alice);
    const bobSignIn = await signIn(bob);
    const bobNotification = await createNotification({
      patientWallet: bob.address,
      type: "system",
      title: "For Bob",
      message: "Only Bob may see this",
      metadata: { test: true },
    });
    assert.ok(bobNotification);
    const aliceSocket = await connect(aliceSignIn.body.accessToken);
    const bobSocket = await connect(bobSignIn.body.accessToken);
    try {
      const refused = nextEvent(aliceSocket.socket, "error");
      aliceSocket.socket.emit("mark_read", {
        notificationId: bobNotification.id,
        wallet: bob.address,
      });
      await refused;
      aliceSocket.socket.emit("mark_all_read", { wallet: bob.address });
      await nextEvent(aliceSocket.socket, "unread_count");
      const untouched = await prisma.notification.findUnique({
        where: { id: bobNotification.id },
      });
      assert.equal(untouched?.read, false);

      const count = nextEvent(bobSocket.socket, "unread_count");
      bobSocket.socket.emit("mark_read", {
        notificationId: bobNotification.id,
      });
      assert.equal((await count)?.count, 0);
      const read = await prisma.notification.findUnique({
        where: { id: bobNotification.id },
      });
      assert.equal(read?.read, true);
    } finally {
      aliceSocket.socket.close();
      bobSocket.socket.close();
    }
  });

  it("disconnects the sockets of a session when it logs out", async () => {
    const { body } = await signIn(newWallet());
    const { socket, connected } = await connect(body.accessToken);
    try {
      assert.ok(connected);
      const disconnected = nextEvent(socket, "disconnect", 2000);
      const logout = await request("POST", "/api/auth/logout", {
        token: body.accessToken,
      });
      assert.equal(logout.status, 200);
      assert.equal(await disconnected, "io server disconnect");
    } finally {
      socket.close();
    }
  });
});
