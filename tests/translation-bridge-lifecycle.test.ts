/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assert from "node:assert/strict";
import { AddressInfo } from "node:net";
import test from "node:test";
import WebSocket, { WebSocketServer } from "ws";

import { TranslationBridge } from "../src/lib/translation-bridge";

interface BridgeLifecycleInternals {
  geminiWs: WebSocket | null;
  pendingGeminiWs: WebSocket | null;
  reconnectTimeout: NodeJS.Timeout | null;
  isReconnecting: boolean;
  geminiSetupComplete: boolean;
  createGeminiWebSocket(): WebSocket;
  connectGemini(): Promise<void>;
  reconnectGemini(): Promise<void>;
  scheduleReconnect(delayMs: number): void;
}

interface MockServer {
  url: string;
  server: WebSocketServer;
  sockets: WebSocket[];
  waitForConnection(): Promise<WebSocket>;
  close(): Promise<void>;
}

async function startMockServer(
  onConnection?: (ws: WebSocket) => void
): Promise<MockServer> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const sockets: WebSocket[] = [];
  const waiters: Array<(ws: WebSocket) => void> = [];

  server.on("connection", (ws) => {
    sockets.push(ws);
    onConnection?.(ws);
    const waiter = waiters.shift();
    if (waiter) {
      waiter(ws);
    }
  });

  await new Promise<void>((resolve) => {
    server.once("listening", () => resolve());
  });

  const address = server.address() as AddressInfo;
  const url = `ws://127.0.0.1:${address.port}`;

  return {
    url,
    server,
    sockets,
    waitForConnection(): Promise<WebSocket> {
      return new Promise<WebSocket>((resolve) => {
        waiters.push(resolve);
      });
    },
    async close(): Promise<void> {
      for (const ws of sockets) {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.terminate();
        }
      }
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

function createBridge(): TranslationBridge {
  return new TranslationBridge("session-1", "fr", "organizer-1", {
    geminiApiKey: "test-gemini-key",
    livekitUrl: "ws://127.0.0.1:7880",
    livekitApiKey: "test-lk-key",
    livekitApiSecret: "test-lk-secret",
  });
}

test("stop() closes an in-flight reconnect WebSocket before setupComplete", async (t) => {
  let setupReceived!: () => void;
  const setupPromise = new Promise<void>((resolve) => {
    setupReceived = resolve;
  });

  const mockServer = await startMockServer((serverWs) => {
    serverWs.once("message", () => setupReceived());
  });
  t.after(() => mockServer.close());

  const bridge = createBridge();
  bridge.status = "active";
  const internals = bridge as unknown as BridgeLifecycleInternals;
  t.mock.method(internals, "createGeminiWebSocket", () => new WebSocket(mockServer.url));

  const connectionPromise = mockServer.waitForConnection();
  await internals.reconnectGemini();
  const serverWs = await connectionPromise;
  await setupPromise;

  assert.notEqual(internals.pendingGeminiWs, null);
  assert.equal(internals.isReconnecting, true);

  const serverClosed = new Promise<void>((resolve) => {
    serverWs.once("close", () => resolve());
  });

  await bridge.stop();
  await serverClosed;

  assert.equal(bridge.status, "closed");
  assert.equal(internals.pendingGeminiWs, null);
  assert.equal(internals.geminiWs, null);
  assert.equal(internals.isReconnecting, false);
  assert.equal(internals.reconnectTimeout, null);
});

test("stop() cancels a scheduled reconnect timer before it opens a WebSocket", async (t) => {
  const mockServer = await startMockServer();
  t.after(() => mockServer.close());

  const bridge = createBridge();
  bridge.status = "active";
  const internals = bridge as unknown as BridgeLifecycleInternals;
  t.mock.method(internals, "createGeminiWebSocket", () => new WebSocket(mockServer.url));

  internals.scheduleReconnect(40);
  assert.notEqual(internals.reconnectTimeout, null);

  await bridge.stop();
  assert.equal(internals.reconnectTimeout, null);

  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(mockServer.sockets.length, 0);
  assert.equal(internals.pendingGeminiWs, null);
  assert.equal(internals.geminiWs, null);
});

test("connectGemini() clears setup timers when the WebSocket closes before setup", async (t) => {
  const mockServer = await startMockServer((serverWs) => {
    serverWs.close(1011, "upstream unavailable");
  });
  t.after(() => mockServer.close());

  const createdIntervals = new Set<NodeJS.Timeout>();
  const clearedIntervals = new Set<NodeJS.Timeout>();
  const createdTimeouts = new Set<NodeJS.Timeout>();
  const clearedTimeouts = new Set<NodeJS.Timeout>();

  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;

  t.mock.method(globalThis, "setInterval", (...args: Parameters<typeof setInterval>) => {
    const handle = realSetInterval(...args);
    if (args[1] === 100) {
      createdIntervals.add(handle);
    }
    return handle;
  });
  t.mock.method(globalThis, "clearInterval", (handle: NodeJS.Timeout | undefined) => {
    if (handle) {
      clearedIntervals.add(handle);
    }
    return realClearInterval(handle);
  });
  t.mock.method(globalThis, "setTimeout", (...args: Parameters<typeof setTimeout>) => {
    const handle = realSetTimeout(...args);
    if (args[1] === 15000) {
      createdTimeouts.add(handle);
    }
    return handle;
  });
  t.mock.method(globalThis, "clearTimeout", (handle: NodeJS.Timeout | undefined) => {
    if (handle) {
      clearedTimeouts.add(handle);
    }
    return realClearTimeout(handle);
  });

  const bridge = createBridge();
  const internals = bridge as unknown as BridgeLifecycleInternals;
  t.mock.method(internals, "createGeminiWebSocket", () => new WebSocket(mockServer.url));

  await assert.rejects(
    internals.connectGemini(),
    /Gemini WebSocket closed before setup: code=1011/
  );

  assert.equal(internals.geminiWs, null);
  assert.equal(createdIntervals.size, 1);
  assert.equal(createdTimeouts.size, 1);
  for (const handle of createdIntervals) {
    assert.ok(clearedIntervals.has(handle), "expected connectGemini interval to be cleared");
  }
  for (const handle of createdTimeouts) {
    assert.ok(clearedTimeouts.has(handle), "expected connectGemini timeout to be cleared");
  }
});

test("connectGemini() rejects, closes its socket, and clears timers when stop() runs before setupComplete", async (t) => {
  const mockServer = await startMockServer();
  t.after(() => mockServer.close());

  const createdIntervals = new Set<NodeJS.Timeout>();
  const clearedIntervals = new Set<NodeJS.Timeout>();
  const createdTimeouts = new Set<NodeJS.Timeout>();
  const clearedTimeouts = new Set<NodeJS.Timeout>();

  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;

  t.mock.method(globalThis, "setInterval", (...args: Parameters<typeof setInterval>) => {
    const handle = realSetInterval(...args);
    if (args[1] === 100) {
      createdIntervals.add(handle);
    }
    return handle;
  });
  t.mock.method(globalThis, "clearInterval", (handle: NodeJS.Timeout | undefined) => {
    if (handle) {
      clearedIntervals.add(handle);
    }
    return realClearInterval(handle);
  });
  t.mock.method(globalThis, "setTimeout", (...args: Parameters<typeof setTimeout>) => {
    const handle = realSetTimeout(...args);
    if (args[1] === 15000) {
      createdTimeouts.add(handle);
    }
    return handle;
  });
  t.mock.method(globalThis, "clearTimeout", (handle: NodeJS.Timeout | undefined) => {
    if (handle) {
      clearedTimeouts.add(handle);
    }
    return realClearTimeout(handle);
  });

  const bridge = createBridge();
  const internals = bridge as unknown as BridgeLifecycleInternals;
  t.mock.method(internals, "createGeminiWebSocket", () => new WebSocket(mockServer.url));

  const connectionPromise = mockServer.waitForConnection();
  const connectPromise = internals.connectGemini();
  const connectRejection = assert.rejects(
    connectPromise,
    /Bridge stopped before Gemini setup/
  );
  const serverWs = await connectionPromise;

  const serverClosed = new Promise<void>((resolve) => {
    serverWs.once("close", () => resolve());
  });

  await bridge.stop();

  assert.equal(createdIntervals.size, 1);
  assert.equal(createdTimeouts.size, 1);
  for (const handle of createdIntervals) {
    assert.ok(clearedIntervals.has(handle), "expected connectGemini interval to be cleared synchronously by stop()");
  }
  for (const handle of createdTimeouts) {
    assert.ok(clearedTimeouts.has(handle), "expected connectGemini timeout to be cleared synchronously by stop()");
  }

  await connectRejection;
  await serverClosed;
  assert.equal(internals.geminiWs, null);
});

test("connectGemini() resolves on setupComplete and clears setup timers", async (t) => {
  const mockServer = await startMockServer((serverWs) => {
    serverWs.once("message", () => {
      serverWs.send(JSON.stringify({ setupComplete: {} }));
    });
  });
  t.after(() => mockServer.close());

  const createdIntervals = new Set<NodeJS.Timeout>();
  const clearedIntervals = new Set<NodeJS.Timeout>();
  const createdTimeouts = new Set<NodeJS.Timeout>();
  const clearedTimeouts = new Set<NodeJS.Timeout>();

  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;

  t.mock.method(globalThis, "setInterval", (...args: Parameters<typeof setInterval>) => {
    const handle = realSetInterval(...args);
    if (args[1] === 100) {
      createdIntervals.add(handle);
    }
    return handle;
  });
  t.mock.method(globalThis, "clearInterval", (handle: NodeJS.Timeout | undefined) => {
    if (handle) {
      clearedIntervals.add(handle);
    }
    return realClearInterval(handle);
  });
  t.mock.method(globalThis, "setTimeout", (...args: Parameters<typeof setTimeout>) => {
    const handle = realSetTimeout(...args);
    if (args[1] === 15000) {
      createdTimeouts.add(handle);
    }
    return handle;
  });
  t.mock.method(globalThis, "clearTimeout", (handle: NodeJS.Timeout | undefined) => {
    if (handle) {
      clearedTimeouts.add(handle);
    }
    return realClearTimeout(handle);
  });

  const bridge = createBridge();
  const internals = bridge as unknown as BridgeLifecycleInternals;
  t.mock.method(internals, "createGeminiWebSocket", () => new WebSocket(mockServer.url));

  await internals.connectGemini();

  assert.equal(internals.geminiSetupComplete, true);
  assert.notEqual(internals.geminiWs, null);
  assert.equal(createdIntervals.size, 1);
  assert.equal(createdTimeouts.size, 1);
  for (const handle of createdIntervals) {
    assert.ok(clearedIntervals.has(handle), "expected connectGemini interval to be cleared on setupComplete");
  }
  for (const handle of createdTimeouts) {
    assert.ok(clearedTimeouts.has(handle), "expected connectGemini timeout to be cleared on setupComplete");
  }

  await bridge.stop();
});
