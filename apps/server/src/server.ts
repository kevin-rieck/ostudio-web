import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import {
  loginRequestSchema,
  type BrowseRequest,
  type BrowseResult,
  type ConnectionDiagnostic,
  type CertificateReviewRequest,
  type MountedCredentialInventory,
  type EndpointDiscoveryRequest,
  type EndpointDiscoveryResult,
  type EventEnvelope,
  type SearchResult,
  type Snapshot,
  type SavedConnectionConnectRequest,
  type SavedConnectionList,
  type SavedConnectionRequest,
  type VariableNodeRequest,
} from "@ostudio/contracts";
import { createAuthenticator, authConstants, type AuthSession } from "./auth.js";
import { createControllerLease, type TimeoutScheduler } from "./controller-lease.js";
import { createEventStreams, type IntervalScheduler } from "./event-streams.js";

const SESSION_COOKIE = "ostudio_session";
const DEFAULT_CONTROLLER_LEASE_MS = 15_000;
const DEFAULT_CONTROLLER_DISCONNECT_GRACE_MS = 5 * 60_000;

const SHA256_PIN = /^sha256:[0-9a-f]{64}$/;
type EventType = EventEnvelope["type"];
type Environment = NodeJS.ProcessEnv;
export type TimerScheduler = IntervalScheduler & TimeoutScheduler;

export type SavedConnectionConnectResult = { outcome: "not_found" };

export interface RuntimeShutdownHooks {
  snapshot?(): Snapshot;
  discover?(request: EndpointDiscoveryRequest): Promise<EndpointDiscoveryResult>;
  connect?(request: EndpointDiscoveryRequest): Promise<void>;
  browse?(request: BrowseRequest): Promise<BrowseResult>;
  search?(request: { query: string }): Promise<SearchResult>;
  listSavedConnections?(): Promise<SavedConnectionList>;
  listMountedCredentials?(): Promise<MountedCredentialInventory>;
  saveSavedConnection?(id: string, request: SavedConnectionRequest): Promise<void>;
  deleteSavedConnection?(id: string): Promise<void>;
  connectSavedConnection?(
    id: string,
    request: SavedConnectionConnectRequest,
  ): Promise<void | SavedConnectionConnectResult>;
  inspectVariable?(request: VariableNodeRequest): Promise<void>;
  addToWatchlist?(request: VariableNodeRequest): Promise<void>;
  removeFromWatchlist?(request: VariableNodeRequest): Promise<void>;
  setReadOnly?(readOnly: true): Promise<void> | void;
  disconnect?(): Promise<void>;
  close?(): Promise<void>;
  flushLogs?(): Promise<void> | void;
}

export interface ServerOptions {
  env?: Environment;
  assetsDirectory?: string;
  now?: () => number;
  timers?: TimerScheduler;
  runtime?: RuntimeShutdownHooks;
  controllerLeaseMilliseconds?: number;
  controllerDisconnectGraceMilliseconds?: number;
}

export interface WebServer extends FastifyInstance {
  eventSequence(): number;
  publishEvent(type: EventType, payload: EventEnvelope["payload"]): EventEnvelope;
  recordConnectionDiagnostic(record: Pick<ConnectionDiagnostic, "code" | "outcome"> & { endpoint?: string }): void;
  shutdown(): Promise<void>;
}

type RequestWithSession = FastifyRequest & { authSession?: AuthSession };

type RuntimeConfig = {
  publicOrigin: string;
  secureCookies: boolean;
  insecureDevelopment: boolean;
  trustedProxyCidrs: string[];
  password: string;
  controllerLeaseMilliseconds: number;
  controllerDisconnectGraceMilliseconds: number;
};

function positiveMilliseconds(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  const milliseconds = Number(value);
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0)
    throw new Error(`${name} must be a positive number of milliseconds.`);
  return milliseconds;
}

function errorBody(code: string, message: string, operationId?: string): Record<string, unknown> {
  return {
    code,
    message,
    correlationId: `cor-${randomBytes(16).toString("base64url")}`,
    ...(operationId ? { operationId } : {}),
  };
}

function parseOrigin(value: string | undefined, fallback: string): string {
  const candidate = value ?? fallback;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("OSTUDIO_PUBLIC_ORIGIN must be a valid HTTP(S) public origin.");
  }
  if (
    !(parsed.protocol === "http:" || parsed.protocol === "https:") ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("OSTUDIO_PUBLIC_ORIGIN must be a valid HTTP(S) public origin.");
  }
  return parsed.origin;
}

async function runtimeConfig(environment: Environment): Promise<RuntimeConfig> {
  const production = environment.NODE_ENV === "production";
  const insecureDevelopment =
    environment.OSTUDIO_INSECURE_DEV === "true" || environment.OPCUA_STUDIO_INSECURE_DEV === "true";
  const publicOrigin = parseOrigin(
    environment.OSTUDIO_PUBLIC_ORIGIN ?? environment.OPCUA_STUDIO_PUBLIC_ORIGIN,
    production ? "" : `http://localhost:${environment.PORT ?? "8080"}`,
  );
  const publicUrl = new URL(publicOrigin);
  const localhost = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(publicUrl.hostname);
  if (!publicOrigin.startsWith("https://") && (production || !localhost)) {
    throw new Error("An HTTPS public origin is required outside localhost development.");
  }
  if (!production && publicUrl.protocol === "http:" && !insecureDevelopment) {
    throw new Error("HTTP requires explicit localhost insecure development mode.");
  }
  const passwordFile = environment.OPCUA_STUDIO_ADMIN_PASSWORD_FILE ?? environment.OSTUDIO_ADMIN_PASSWORD_FILE;
  const directPassword = environment.OPCUA_STUDIO_ADMIN_PASSWORD ?? environment.OSTUDIO_ADMIN_PASSWORD;
  if (production && !passwordFile) throw new Error("Production requires an admin password file.");
  if (insecureDevelopment && !localhost) throw new Error("Insecure development mode is localhost-only.");
  if (directPassword && !insecureDevelopment)
    throw new Error("Direct admin passwords require explicit insecure development mode.");
  if (production && insecureDevelopment) throw new Error("Insecure development mode is not available in production.");
  let password = randomBytes(32).toString("base64url");
  if (passwordFile) {
    let contents: Buffer;
    try {
      contents = await readFile(passwordFile);
    } catch (error) {
      throw new Error("Unable to read the admin password file.", { cause: error });
    }
    password = contents.toString("utf8").trim();
    contents.fill(0);
  } else if (directPassword) {
    password = directPassword;
  }
  if (password.length < 12) throw new Error("The admin password must contain at least 12 characters.");
  return {
    publicOrigin,
    secureCookies: publicUrl.protocol === "https:",
    insecureDevelopment: !production && (insecureDevelopment || publicUrl.protocol !== "https:"),
    trustedProxyCidrs: (environment.OSTUDIO_TRUSTED_PROXY_CIDRS ?? environment.OPCUA_STUDIO_TRUSTED_PROXY_CIDRS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    password,
    controllerLeaseMilliseconds: positiveMilliseconds(
      environment.OSTUDIO_CONTROLLER_LEASE_MS ?? environment.OPCUA_STUDIO_CONTROLLER_LEASE_MS,
      "OSTUDIO_CONTROLLER_LEASE_MS",
      DEFAULT_CONTROLLER_LEASE_MS,
    ),
    controllerDisconnectGraceMilliseconds: positiveMilliseconds(
      environment.OSTUDIO_CONTROLLER_DISCONNECT_GRACE_MS ?? environment.OPCUA_STUDIO_CONTROLLER_DISCONNECT_GRACE_MS,
      "OSTUDIO_CONTROLLER_DISCONNECT_GRACE_MS",
      DEFAULT_CONTROLLER_DISCONNECT_GRACE_MS,
    ),
  };
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function cookieValue(header: string | undefined): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== SESSION_COOKIE) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function requestPath(request: FastifyRequest, origin: string): string {
  return new URL(request.url, origin).pathname;
}
function sameOrigin(request: FastifyRequest, config: RuntimeConfig): boolean {
  return request.headers.origin === config.publicOrigin;
}
function sameOriginEventStream(request: FastifyRequest, config: RuntimeConfig): boolean {
  if (request.headers.origin !== undefined) return sameOrigin(request, config);
  if (request.headers["sec-fetch-site"] !== "same-origin" || !request.headers.host) return false;
  try {
    const publicUrl = new URL(config.publicOrigin);
    const requestUrl = new URL(`${publicUrl.protocol}//${request.headers.host}`);
    return (
      requestUrl.origin === config.publicOrigin &&
      !requestUrl.username &&
      !requestUrl.password &&
      requestUrl.pathname === "/" &&
      !requestUrl.search &&
      !requestUrl.hash
    );
  } catch {
    return false;
  }
}

function securityHeaders(reply: FastifyReply): void {
  reply.header(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  reply.header("X-Frame-Options", "DENY");
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Referrer-Policy", "no-referrer");
  reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
}

function unauthorized(reply: FastifyReply): void {
  void reply.code(401).send(errorBody("authentication_required", "Authentication is required."));
}

export async function createServer(options: ServerOptions = {}): Promise<WebServer> {
  const environment = options.env ?? process.env;
  const config = await runtimeConfig(environment);
  const authenticator = await createAuthenticator({ password: config.password, now: options.now });
  config.password = "";
  const now = options.now ?? Date.now;
  const timers = options.timers ?? {
    setTimeout: (callback: () => void, milliseconds: number) => setTimeout(callback, milliseconds),
    clearTimeout: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
  };
  const server = Fastify({
    logger: true,
    bodyLimit: 1024 * 1024,
    trustProxy: config.trustedProxyCidrs.length > 0 ? config.trustedProxyCidrs : false,
  }) as unknown as WebServer;
  if (config.insecureDevelopment)
    server.log.warn("Insecure development mode is enabled; do not expose this server publicly.");
  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
  const assetsDirectory =
    options.assetsDirectory ?? environment.OSTUDIO_WEB_ASSETS_DIR ?? path.resolve(moduleDirectory, "../../client/dist");
  const hasClientAssets = await fileExists(path.join(assetsDirectory, "index.html"));
  if (environment.NODE_ENV === "production" && !hasClientAssets) {
    throw new Error("Production assets are missing index.html.");
  }
  const buildVersion = environment.OSTUDIO_BUILD_VERSION ?? "0.0.0";
  const controllerLeaseMilliseconds = options.controllerLeaseMilliseconds ?? config.controllerLeaseMilliseconds;
  const controllerDisconnectGraceMilliseconds =
    options.controllerDisconnectGraceMilliseconds ?? config.controllerDisconnectGraceMilliseconds;
  if (!Number.isSafeInteger(controllerLeaseMilliseconds) || controllerLeaseMilliseconds <= 0)
    throw new Error("controllerLeaseMilliseconds must be a positive integer.");
  if (!Number.isSafeInteger(controllerDisconnectGraceMilliseconds) || controllerDisconnectGraceMilliseconds <= 0)
    throw new Error("controllerDisconnectGraceMilliseconds must be a positive integer.");
  const diagnostics: ConnectionDiagnostic[] = [];
  const recordConnectionDiagnostic = (
    record: Pick<ConnectionDiagnostic, "code" | "outcome"> & { endpoint?: string },
  ): void => {
    let endpoint = "OPC UA Server";
    try {
      if (record.endpoint) {
        const url = new URL(record.endpoint);
        if (url.protocol === "opc.tcp:") endpoint = `${url.protocol}//${url.host}`.slice(0, 256);
      }
    } catch {
      /* No untrusted endpoint text reaches diagnostics. */
    }
    diagnostics.push({
      code: record.code,
      actor: "admin",
      endpoint,
      controllerGeneration: lease.generation(),
      operationId: `op-${randomBytes(16).toString("hex")}`,
      correlationId: `cor-${randomBytes(16).toString("hex")}`,
      outcome: record.outcome,
    });
    if (diagnostics.length > 100) diagnostics.shift();
  };
  let shuttingDown = false;
  let shutdownPromise: Promise<void> | undefined;
  let controlQueue = Promise.resolve();
  const serializeControl = <T>(operation: () => Promise<T> | T): Promise<T> => {
    const result = controlQueue.then(operation, operation);
    controlQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  let commandInFlight = false;
  let logoutRevokedSession: string | undefined;

  const revalidateControllerSession = (session: AuthSession, reply: FastifyReply): boolean => {
    if (authenticator.valid(session.id)) return true;
    unauthorized(reply);
    return false;
  };
  const restoreReadOnly = (): Promise<void> => Promise.resolve(options.runtime?.setReadOnly?.(true));
  const disconnectRuntime = async (message: string, bounded = false): Promise<void> => {
    const disconnect = options.runtime?.disconnect ?? options.runtime?.close;
    if (!disconnect) return;
    try {
      const operation = disconnect();
      if (bounded) await Promise.race([operation, new Promise<void>((resolve) => setTimeout(resolve, 5_000))]);
      else await operation;
    } catch {
      server.log.error(message);
    }
  };
  const streams = createEventStreams(buildVersion, timers, (sessionId) => {
    if (authenticator.valid(sessionId)) return true;
    void revokeExpiredOwner(sessionId);
    return false;
  });
  const lease = createControllerLease({
    now,
    timers,
    leaseMilliseconds: controllerLeaseMilliseconds,
    graceMilliseconds: controllerDisconnectGraceMilliseconds,
    serializeControl,
    sessionValid: (sessionId) => authenticator.valid(sessionId),
    commandInFlight: () => commandInFlight,
    isShuttingDown: () => shuttingDown,
    publishOwnershipChanged: (role, controllerGeneration) =>
      streams.publishEvent("ownership-changed", { role, controllerGeneration }),
    restoreReadOnly,
    disconnectRuntime,
    onRevocationFailure: (message) => server.log.error(message),
  });
  // Hoisted so the event-stream expiry callback can reference the lease before it exists.
  function revokeExpiredOwner(sessionId: string): void {
    void lease.revokeIfOwner(sessionId);
  }
  const { publishEvent, eventSequence } = streams;

  server.decorate("eventSequence", eventSequence);
  server.decorate("publishEvent", publishEvent);
  server.decorate("recordConnectionDiagnostic", recordConnectionDiagnostic);
  server.decorate("shutdown", async (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      shuttingDown = true;
      lease.reset();
      await serializeControl(restoreReadOnly);
      streams.closeAll();
      await disconnectRuntime("Unable to disconnect the runtime during shutdown.", true);
      try {
        await server.close();
      } finally {
        await Promise.resolve(options.runtime?.flushLogs?.()).catch(() => undefined);
      }
    })();
    return shutdownPromise;
  });
  server.addHook("onClose", async () => {
    lease.clearTimers();
    streams.closeAll();
  });

  server.addHook("onRequest", async (request, reply) => {
    securityHeaders(reply);
    if (shuttingDown) {
      void reply.code(503).send(errorBody("internal_error", "The server is shutting down."));
      return;
    }
    const current = request as RequestWithSession;
    const pathname = requestPath(request, config.publicOrigin);
    const isLogin = pathname === "/api/v1/auth/login";
    const isAuthSession = pathname === "/api/v1/auth/session";
    const protectedApi =
      pathname === "/api/v1/auth/logout" ||
      ["/api/v1/build", "/api/v1/snapshot", "/api/v1/events", "/api/v1/diagnostics"].includes(pathname) ||
      pathname.startsWith("/api/v1/controller/") ||
      pathname.startsWith("/api/v1/opcua/") ||
      pathname.startsWith("/api/v1/address-space/") ||
      pathname.startsWith("/api/v1/saved-connections") ||
      pathname.startsWith("/api/v1/variables/") ||
      pathname.startsWith("/api/v1/watchlist/");
    if (isLogin && !sameOrigin(request, config)) {
      void reply.code(403).send(errorBody("origin_rejected", "The request origin is not allowed."));
      return;
    }
    if (!protectedApi) {
      if (isAuthSession) {
        const token = cookieValue(request.headers.cookie);
        current.authSession = authenticator.session(token);
        if (current.authSession) lease.noteOwnerActivity(current.authSession.id);
        if (!current.authSession) await lease.revokeIfOwner(token);
      }
      return;
    }
    if (
      (request.method !== "GET" || pathname === "/api/v1/events") &&
      !(pathname === "/api/v1/events" ? sameOriginEventStream(request, config) : sameOrigin(request, config))
    ) {
      void reply.code(403).send(errorBody("origin_rejected", "The request origin is not allowed."));
      return;
    }
    const token = cookieValue(request.headers.cookie);
    const session = authenticator.session(token);
    if (!session) {
      await lease.revokeIfOwner(token);
      unauthorized(reply);
      return;
    }
    current.authSession = session;
    lease.noteOwnerActivity(session.id);
  });

  server.setErrorHandler((error, request, reply) => {
    const statusCode =
      typeof error === "object" && error !== null && "statusCode" in error && typeof error.statusCode === "number"
        ? error.statusCode
        : 500;
    if (statusCode === 413)
      return void reply.code(413).send(errorBody("request_too_large", "The request is too large."));
    if (statusCode === 400) return void reply.code(400).send(errorBody("bad_request", "The request is invalid."));
    request.log.error("request failed");
    return void reply.code(500).send(errorBody("internal_error", "The request could not be completed."));
  });

  server.get("/health/live", async () => ({ status: "ok" }));
  server.get("/health/ready", async () => ({ status: "ready" }));
  server.post(
    "/api/v1/auth/login",
    {
      schema: {
        body: loginRequestSchema,
      },
    },
    async (request, reply) => {
      const body = request.body as { username: string; password: string };
      const result = await authenticator.login(body.username, body.password, request.ip);
      if (!result.ok) {
        if (result.retryAfterMs !== undefined) reply.header("Retry-After", Math.ceil(result.retryAfterMs / 1000));
        return reply.code(401).send(errorBody("authentication_required", authConstants.genericFailure));
      }
      reply.header("Set-Cookie", `${authenticator.cookie(result.token)}${config.secureCookies ? "; Secure" : ""}`);
      return reply.code(204).send();
    },
  );
  server.post("/api/v1/auth/logout", async (request, reply) => {
    const session = (request as RequestWithSession).authSession!;
    authenticator.logout(cookieValue(request.headers.cookie));
    streams.closeSession(session.id);
    const revokedDuringCommand = lease.owner() === session.id && commandInFlight;
    if (revokedDuringCommand) {
      logoutRevokedSession = session.id;
      await lease.revokeState();
    }
    await serializeControl(async () => {
      if (lease.owner() !== session.id && lease.recoverableSessionId() !== session.id) {
        if (logoutRevokedSession === session.id) logoutRevokedSession = undefined;
        return;
      }
      if (lease.owner() === session.id) await lease.revokeState();
      lease.clearRecovery();
      await disconnectRuntime("Unable to disconnect the runtime after logout.");
      if (logoutRevokedSession === session.id) logoutRevokedSession = undefined;
    });
    reply.header(
      "Set-Cookie",
      `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict${config.secureCookies ? "; Secure" : ""}; Max-Age=0`,
    );
    return reply.code(204).send();
  });
  server.get("/api/v1/auth/session", async (request) => {
    const session = (request as RequestWithSession).authSession;
    return { authenticated: Boolean(session), insecureDevelopment: config.insecureDevelopment };
  });
  server.get("/api/v1/build", async () => ({ buildVersion }));
  const currentSnapshot = (request: FastifyRequest): Snapshot => {
    const session = (request as RequestWithSession).authSession!;
    const snapshotSequence = eventSequence();
    const runtimeSnapshot = options.runtime?.snapshot?.();
    return {
      ...(runtimeSnapshot ?? {
        safety: { readOnly: true, safetyGeneration: 1 },
        connection: { state: "disconnected" as const },
        nodes: [],
        watchlist: [],
        inspections: {},
        trends: {},
      }),
      sequence: snapshotSequence,
      buildVersion,
      generatedAt: new Date(now()).toISOString(),
      controller: lease.stateFor(session),
    } satisfies Snapshot;
  };
  server.get("/api/v1/snapshot", async (request) => currentSnapshot(request));
  server.post("/api/v1/controller/attach", async (request, reply) => {
    const session = (request as RequestWithSession).authSession!;
    let authorized = true;
    await serializeControl(async () => {
      if (!(authorized = revalidateControllerSession(session, reply))) return;
      if (lease.owner() !== undefined) {
        lease.extendForOwner(session.id);
        return;
      }
      if (lease.recoverableSessionId() !== undefined) return;
      lease.grant(session);
    });
    if (!authorized) return;
    return reply.send(lease.stateFor(session));
  });
  server.post("/api/v1/controller/recover", async (request, reply) => {
    const session = (request as RequestWithSession).authSession!;
    let authorized = true;
    let recovered = false;
    await serializeControl(async () => {
      if (!(authorized = revalidateControllerSession(session, reply))) return;
      if (lease.owner() !== undefined || lease.recoverableSessionId() !== session.id) return;
      await restoreReadOnly();
      lease.grant(session);
      recovered = true;
    });
    if (!authorized) return;
    if (!recovered)
      return reply
        .code(409)
        .send(errorBody("controller_generation_mismatch", "The controller recovery is no longer current."));
    return reply.send(lease.stateFor(session));
  });
  server.post("/api/v1/controller/takeover", async (request, reply) => {
    const session = (request as RequestWithSession).authSession!;
    if (!revalidateControllerSession(session, reply)) return;
    // Revoke immediately even when an old controller's OPC UA request is still in flight.
    if (commandInFlight && lease.owner() !== undefined) await lease.revokeState();
    let authorized = true;
    await serializeControl(async () => {
      if (!(authorized = revalidateControllerSession(session, reply))) return;
      const hadController = lease.owner() !== undefined;
      if (hadController) await lease.revokeState();
      else await restoreReadOnly();
      lease.grant(session, hadController);
    });
    if (!authorized) return;
    return reply.send(lease.stateFor(session));
  });
  server.post("/api/v1/controller/renew", async (request, reply) => {
    const session = (request as RequestWithSession).authSession!;
    const generation = Number(new URL(request.url, config.publicOrigin).searchParams.get("controllerGeneration"));
    return serializeControl(async () => {
      if (!revalidateControllerSession(session, reply)) return;
      if ((await lease.renew(session.id, generation)) === "conflict")
        return reply
          .code(409)
          .send(errorBody("controller_generation_mismatch", "The controller lease is no longer current."));
      return reply.code(204).send();
    });
  });
  const controllerCommand = async <T>(
    request: FastifyRequest,
    reply: FastifyReply,
    operation: (controllerCurrent: () => boolean) => Promise<T>,
    connectionChange = false,
  ): Promise<T | undefined> =>
    serializeControl(async () => {
      const session = (request as RequestWithSession).authSession!;
      if (!revalidateControllerSession(session, reply)) return;
      const generation = Number(new URL(request.url, config.publicOrigin).searchParams.get("controllerGeneration"));
      await lease.revokeIfExpired(session.id);
      if (lease.owner() !== session.id || !Number.isSafeInteger(generation) || generation !== lease.generation()) {
        void reply
          .code(409)
          .send(errorBody("controller_generation_mismatch", "The controller lease is no longer current."));
        return;
      }
      const controllerCurrent = (): boolean => lease.isCurrent(session.id, generation);
      commandInFlight = true;
      try {
        const result = await operation(controllerCurrent);
        if (!controllerCurrent()) {
          if (lease.owner() === session.id) await lease.revokeState();
          if (connectionChange && logoutRevokedSession !== session.id)
            await disconnectRuntime("Unable to disconnect the runtime after controller loss.");
          if (!reply.sent)
            void reply
              .code(409)
              .send(errorBody("controller_generation_mismatch", "The controller lease is no longer current."));
          return;
        }
        return result;
      } finally {
        commandInFlight = false;
      }
    });
  const requestBody = <T>(request: FastifyRequest): T | undefined => {
    const body = request.body;
    return body && typeof body === "object" ? (body as T) : undefined;
  };
  const sanitizeEndpoint = (value: unknown): string | undefined => {
    if (typeof value !== "string" || value.length === 0 || value.length > 2048) return undefined;
    try {
      const endpoint = new URL(value);
      if (endpoint.protocol !== "opc.tcp:" || !endpoint.hostname) return undefined;
      endpoint.username = "";
      endpoint.password = "";
      return `${endpoint.protocol}//${endpoint.host}${endpoint.pathname === "/" ? "" : endpoint.pathname}${endpoint.search}${endpoint.hash}`;
    } catch {
      return undefined;
    }
  };
  const endpointRequest = (request: FastifyRequest): EndpointDiscoveryRequest | undefined => {
    const body = requestBody<EndpointDiscoveryRequest>(request);
    const endpointUrl = sanitizeEndpoint(body?.endpointUrl);
    return endpointUrl === undefined ? undefined : { endpointUrl };
  };
  const savedConnectionId = (request: FastifyRequest): string | undefined => {
    const id = (request.params as { id?: unknown } | undefined)?.id;
    return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) ? id : undefined;
  };
  const savedConnectionRequest = (request: FastifyRequest): SavedConnectionRequest | undefined => {
    const body = requestBody<Partial<SavedConnectionRequest>>(request);
    if (
      !body ||
      Object.keys(body).some(
        (key) =>
          ![
            "name",
            "endpoint",
            "securityPolicy",
            "securityMode",
            "username",
            "clientCertificateReference",
            "clientKeyReference",
            "certificateReviewId",
            "serverCertificatePin",
            "certificateReviewRequired",
          ].includes(key),
      ) ||
      typeof body.name !== "string" ||
      body.name.length < 1 ||
      body.name.length > 256 ||
      typeof body.endpoint !== "string" ||
      body.endpoint.length < 1 ||
      body.endpoint.length > 2048 ||
      typeof body.securityPolicy !== "string" ||
      body.securityPolicy.length < 1 ||
      body.securityPolicy.length > 256 ||
      !["None", "Sign", "SignAndEncrypt"].includes(body.securityMode ?? "")
    )
      return undefined;
    const endpoint = sanitizeEndpoint(body.endpoint);
    if (endpoint === undefined) return undefined;
    if (body.username !== undefined && (typeof body.username !== "string" || body.username.length > 256))
      return undefined;
    if (body.clientCertificateReference !== undefined && !/^cert-[0-9a-f]{64}$/.test(body.clientCertificateReference))
      return undefined;
    if (body.clientKeyReference !== undefined && !/^key-[0-9a-f]{64}$/.test(body.clientKeyReference)) return undefined;
    if (
      body.certificateReviewId !== undefined &&
      (typeof body.certificateReviewId !== "string" || body.certificateReviewId.length > 128)
    )
      return undefined;
    const hasValidPin = typeof body.serverCertificatePin === "string" && SHA256_PIN.test(body.serverCertificatePin);
    if (body.serverCertificatePin !== undefined && !hasValidPin) return undefined;
    if (body.certificateReviewRequired !== undefined && body.certificateReviewRequired !== true) return undefined;
    if (body.securityMode !== "None" && !hasValidPin && body.certificateReviewRequired !== true) return undefined;
    return { ...body, endpoint } as SavedConnectionRequest;
  };
  const savedConnectionConnectRequest = (request: FastifyRequest): SavedConnectionConnectRequest | undefined => {
    const body = requestBody<{ userSecret?: unknown; password?: unknown }>(request);
    if (request.body !== undefined && (!body || Array.isArray(body))) return undefined;
    for (const secret of [body?.userSecret, body?.password]) {
      if (secret !== undefined && (typeof secret !== "string" || secret.length > 1024)) return undefined;
    }
    const secret = body?.userSecret ?? body?.password;
    return typeof secret === "string" ? { userSecret: secret } : {};
  };
  const variableNodeRequest = (request: FastifyRequest): VariableNodeRequest | undefined => {
    const body = requestBody<VariableNodeRequest>(request);
    return body && typeof body.nodeId === "string" && body.nodeId.length > 0 && body.nodeId.length <= 512
      ? { nodeId: body.nodeId }
      : undefined;
  };
  const runtimeError = (
    reply: FastifyReply,
    code: "discovery_failed" | "connection_failed" | "operation_failed",
  ): void => {
    void reply.code(502).send(errorBody(code, "The OPC UA operation could not be completed."));
  };
  type CertificateReviewState = {
    id: string;
    owner: string;
    generation: number;
    expiresAt: number;
    savedId: string;
    endpoint: string;
    securityPolicy: string;
    securityMode: CertificateReviewRequest["securityMode"];
    fingerprint?: string;
    previous: string;
  };
  let pendingCertificateReview: CertificateReviewState | undefined;
  server.get(
    "/api/v1/opcua/mounted-credentials",
    async () => options.runtime?.listMountedCredentials?.() ?? { certificates: [], keys: [] },
  );
  server.post("/api/v1/saved-connections/:id/certificate-review", async (request, reply) =>
    controllerCommand(request, reply, async () => {
      const id = savedConnectionId(request);
      const body = requestBody<CertificateReviewRequest>(request);
      const endpoint = sanitizeEndpoint(body?.endpoint);
      if (
        !id ||
        !body ||
        Object.keys(body).some((key) => !["endpoint", "securityPolicy", "securityMode"].includes(key)) ||
        !endpoint ||
        typeof body.securityPolicy !== "string" ||
        !body.securityPolicy ||
        body.securityPolicy.length > 256 ||
        !["None", "Sign", "SignAndEncrypt"].includes(body.securityMode)
      ) {
        return void reply.code(400).send(errorBody("bad_request", "The certificate review request is invalid."));
      }
      if (!options.runtime?.discover || !options.runtime.listSavedConnections)
        return runtimeError(reply, "discovery_failed");
      try {
        const previous = (await options.runtime.listSavedConnections()).savedConnections.find((item) => item.id === id);
        const discovered = await options.runtime.discover({ endpointUrl: endpoint });
        const policy = body.securityPolicy.startsWith("http://opcfoundation.org/UA/SecurityPolicy#")
          ? body.securityPolicy
          : `http://opcfoundation.org/UA/SecurityPolicy#${body.securityPolicy}`;
        const match = discovered.endpoints.find(
          (item) =>
            item.endpointUrl === endpoint &&
            item.securityMode === body.securityMode &&
            item.securityPolicyUri === policy,
        );
        if (
          !match ||
          (body.securityMode !== "None" &&
            (!match.serverCertificateFingerprint || !SHA256_PIN.test(match.serverCertificateFingerprint)))
        ) {
          return runtimeError(reply, "discovery_failed");
        }
        const review: CertificateReviewState = {
          id: randomBytes(24).toString("base64url"),
          owner: (request as RequestWithSession).authSession!.id,
          generation: lease.generation(),
          expiresAt: now() + 60_000,
          savedId: id,
          endpoint,
          securityPolicy: body.securityPolicy,
          securityMode: body.securityMode,
          ...(body.securityMode === "None" ? {} : { fingerprint: match.serverCertificateFingerprint }),
          previous: JSON.stringify(previous ?? null),
        };
        pendingCertificateReview = review;
        return {
          reviewId: review.id,
          ...(review.fingerprint ? { fingerprint: review.fingerprint } : {}),
          ...(previous?.serverCertificatePin ? { previousFingerprint: previous.serverCertificatePin } : {}),
        };
      } catch {
        return runtimeError(reply, "discovery_failed");
      }
    }),
  );
  server.get(
    "/api/v1/saved-connections",
    async () => (await options.runtime?.listSavedConnections?.()) ?? { mode: "ephemeral", savedConnections: [] },
  );
  server.put("/api/v1/saved-connections/:id", async (request, reply) => {
    const saved = await controllerCommand(request, reply, async (controllerCurrent) => {
      const id = savedConnectionId(request);
      const body = savedConnectionRequest(request);
      if (!id || !body) return void reply.code(400).send(errorBody("bad_request", "The Saved Connection is invalid."));
      if (!options.runtime?.saveSavedConnection) return runtimeError(reply, "operation_failed");
      try {
        if (!options.runtime.listSavedConnections) return runtimeError(reply, "operation_failed");
        const previous = (await options.runtime.listSavedConnections()).savedConnections.find((item) => item.id === id);
        // Persistence starts only while the captured controller is current; an in-flight write cannot be rolled back.
        if (!controllerCurrent()) return;
        const unchangedIdentity =
          previous &&
          previous.endpoint === body.endpoint &&
          previous.securityPolicy === body.securityPolicy &&
          previous.securityMode === body.securityMode &&
          previous.serverCertificatePin === body.serverCertificatePin;
        const needsReview =
          (body.securityMode !== "None" && body.certificateReviewRequired !== true && !unchangedIdentity) ||
          (previous?.certificateReviewRequired === true && body.certificateReviewRequired !== true) ||
          (body.securityMode === "None" && body.serverCertificatePin !== undefined);
        if (needsReview) {
          const review = pendingCertificateReview;
          pendingCertificateReview = undefined;
          if (
            !review ||
            review.id !== body.certificateReviewId ||
            review.owner !== (request as RequestWithSession).authSession!.id ||
            review.generation !== lease.generation() ||
            review.expiresAt <= now() ||
            review.savedId !== id ||
            review.endpoint !== body.endpoint ||
            review.securityPolicy !== body.securityPolicy ||
            review.securityMode !== body.securityMode ||
            review.fingerprint !== body.serverCertificatePin ||
            review.previous !== JSON.stringify(previous ?? null)
          ) {
            return void reply
              .code(409)
              .send(errorBody("confirmation_required", "The certificate review is missing or no longer current."));
          }
        }
        const saved = { ...body };
        delete saved.certificateReviewId;
        await options.runtime.saveSavedConnection(id, saved);
        return true;
      } catch {
        return runtimeError(reply, "operation_failed");
      }
    });
    if (saved) return reply.code(204).send();
  });
  server.delete("/api/v1/saved-connections/:id/delete", async (request, reply) =>
    controllerCommand(request, reply, async () => {
      const id = savedConnectionId(request);
      if (!id) return void reply.code(400).send(errorBody("bad_request", "The Saved Connection ID is invalid."));
      if (!options.runtime?.deleteSavedConnection) return runtimeError(reply, "operation_failed");
      try {
        await options.runtime.deleteSavedConnection(id);
        return reply.code(204).send();
      } catch {
        return runtimeError(reply, "operation_failed");
      }
    }),
  );
  server.post("/api/v1/saved-connections/:id/connect", async (request, reply) =>
    controllerCommand(
      request,
      reply,
      async () => {
        const id = savedConnectionId(request);
        if (!id) return void reply.code(400).send(errorBody("bad_request", "The Saved Connection ID is invalid."));
        const body = savedConnectionConnectRequest(request);
        if (!body) return void reply.code(400).send(errorBody("bad_request", "The user secret is invalid."));
        if (!options.runtime?.connectSavedConnection) return runtimeError(reply, "connection_failed");
        try {
          const result = await options.runtime.connectSavedConnection(id, body);
          if (result?.outcome === "not_found")
            return void reply
              .code(404)
              .send(errorBody("saved_connection_not_found", "The Saved Connection was not found."));
          return currentSnapshot(request);
        } catch {
          return runtimeError(reply, "connection_failed");
        }
      },
      true,
    ),
  );
  server.post("/api/v1/opcua/discover", async (request, reply) =>
    controllerCommand(request, reply, async () => {
      const body = endpointRequest(request);
      if (!body) return void reply.code(400).send(errorBody("bad_request", "The endpoint URL is invalid."));
      if (!options.runtime?.discover) return runtimeError(reply, "discovery_failed");
      try {
        return await options.runtime.discover(body);
      } catch {
        return runtimeError(reply, "discovery_failed");
      }
    }),
  );
  server.post("/api/v1/opcua/connect", async (request, reply) =>
    controllerCommand(
      request,
      reply,
      async () => {
        const body = endpointRequest(request);
        if (!body) return void reply.code(400).send(errorBody("bad_request", "The endpoint URL is invalid."));
        if (!options.runtime?.connect) return runtimeError(reply, "connection_failed");
        try {
          await options.runtime.connect(body);
          return currentSnapshot(request);
        } catch {
          return runtimeError(reply, "connection_failed");
        }
      },
      true,
    ),
  );
  server.post("/api/v1/opcua/disconnect", async (request, reply) =>
    controllerCommand(request, reply, async () => {
      if (!options.runtime?.disconnect) return runtimeError(reply, "operation_failed");
      try {
        await restoreReadOnly();
        await options.runtime.disconnect();
        publishEvent("connection-changed", { state: "disconnected" });
        return currentSnapshot(request);
      } catch {
        return runtimeError(reply, "operation_failed");
      }
    }),
  );
  server.post("/api/v1/address-space/browse", async (request, reply) =>
    controllerCommand(request, reply, async () => {
      const body = requestBody<BrowseRequest>(request);
      if (!body || typeof body.nodeId !== "string" || body.nodeId.length === 0 || body.nodeId.length > 512)
        return void reply.code(400).send(errorBody("bad_request", "The Address Space node identifier is invalid."));
      if (!options.runtime?.browse) return runtimeError(reply, "operation_failed");
      try {
        const result = await options.runtime.browse({ nodeId: body.nodeId });
        publishEvent("snapshot-required", { reason: "reconnect" });
        return result;
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "browse_budget_exhausted")
          return void reply
            .code(429)
            .send(errorBody("browse_budget_exhausted", "Rate-Limited Browsing is available again shortly."));
        return runtimeError(reply, "operation_failed");
      }
    }),
  );
  server.post("/api/v1/address-space/search", async (request, reply) =>
    controllerCommand(request, reply, async () => {
      const body = requestBody<{ query: string }>(request);
      if (!body || typeof body.query !== "string" || body.query.length > 256)
        return void reply.code(400).send(errorBody("bad_request", "The Address Space Search query is invalid."));
      if (!options.runtime?.search) return runtimeError(reply, "operation_failed");
      try {
        const result = await options.runtime.search({ query: body.query });
        publishEvent("snapshot-required", { reason: "reconnect" });
        return result;
      } catch {
        return runtimeError(reply, "operation_failed");
      }
    }),
  );
  const variableCommandError = (reply: FastifyReply, error: unknown): void => {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (code === "watchlist_limit_reached") {
      void reply.code(409).send(errorBody("watchlist_limit_reached", "The Watchlist limit has been reached."));
    } else if (code === "invalid_request") {
      void reply.code(400).send(errorBody("bad_request", "The requested Variable Node is invalid."));
    } else if (code === "connection_required") {
      void reply.code(409).send(errorBody("connection_required", "An OPC UA connection is required."));
    } else {
      runtimeError(reply, "operation_failed");
    }
  };
  server.post("/api/v1/variables/inspect", async (request, reply) =>
    controllerCommand(request, reply, async () => {
      const body = variableNodeRequest(request);
      if (!body) return void reply.code(400).send(errorBody("bad_request", "The Variable Node identifier is invalid."));
      if (!options.runtime?.inspectVariable) return runtimeError(reply, "operation_failed");
      try {
        await options.runtime.inspectVariable(body);
        publishEvent("snapshot-required", { reason: "reconnect" });
        return currentSnapshot(request);
      } catch (error) {
        variableCommandError(reply, error);
      }
    }),
  );
  server.post("/api/v1/watchlist/add", async (request, reply) =>
    controllerCommand(request, reply, async () => {
      const body = variableNodeRequest(request);
      if (!body) return void reply.code(400).send(errorBody("bad_request", "The Variable Node identifier is invalid."));
      if (!options.runtime?.addToWatchlist) return runtimeError(reply, "operation_failed");
      try {
        await options.runtime.addToWatchlist(body);
        publishEvent("snapshot-required", { reason: "reconnect" });
        return currentSnapshot(request);
      } catch (error) {
        variableCommandError(reply, error);
      }
    }),
  );
  server.post("/api/v1/watchlist/remove", async (request, reply) =>
    controllerCommand(request, reply, async () => {
      const body = variableNodeRequest(request);
      if (!body) return void reply.code(400).send(errorBody("bad_request", "The Variable Node identifier is invalid."));
      if (!options.runtime?.removeFromWatchlist) return runtimeError(reply, "operation_failed");
      try {
        await options.runtime.removeFromWatchlist(body);
        publishEvent("snapshot-required", { reason: "reconnect" });
        return currentSnapshot(request);
      } catch (error) {
        variableCommandError(reply, error);
      }
    }),
  );
  server.get("/api/v1/diagnostics", async () => diagnostics);
  server.get("/api/v1/events", async (request, reply) => {
    const rawAfter = new URL(request.url, config.publicOrigin).searchParams.get("afterSequence");
    const after = rawAfter === null ? 0 : Number(rawAfter);
    if (!Number.isSafeInteger(after) || after < 0 || (rawAfter !== null && !/^\d+$/.test(rawAfter))) {
      return reply.code(400).send(errorBody("bad_request", "The event sequence is invalid."));
    }
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    });
    streams.subscribe(request.raw, reply.raw, (request as RequestWithSession).authSession!.id, after);
  });

  if (hasClientAssets) {
    await server.register(fastifyStatic, { root: assetsDirectory, wildcard: false });
  }
  server.setNotFoundHandler(async (request, reply) => {
    const reservedPath = ["/api/", "/health/", "/assets/"].some((prefix) =>
      requestPath(request, config.publicOrigin).startsWith(prefix),
    );
    const acceptsHtml = request.headers.accept?.includes("text/html") ?? false;
    if (hasClientAssets && !reservedPath && acceptsHtml) return reply.sendFile("index.html");
    return reply.code(404).send({ error: "not_found" });
  });
  return server;
}
