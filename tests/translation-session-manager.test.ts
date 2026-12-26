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
import test from "node:test";

import { TranslationBridge } from "../src/lib/translation-bridge";
import TranslationSessionManager from "../src/lib/translation-session-manager";

test("listeners share a pending bridge only within one room and language", async (t) => {
  const manager = TranslationSessionManager.getInstance();
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  const start = t.mock.method(TranslationBridge.prototype, "start", async function (this: TranslationBridge) {
    await ready;
    this.status = "active";
  });
  t.after(async () => {
    await manager.removeAllTranslations("room1");
    await manager.removeAllTranslations("room2");
  });

  const listeners = [
    manager.getOrCreate("room1", "fr", "speaker"),
    manager.getOrCreate("room1", "fr", "speaker"),
    manager.getOrCreate("room1", "es", "speaker"),
    manager.getOrCreate("room2", "fr", "speaker"),
  ];
  release();
  const [first, second, otherLanguage, otherRoom] = await Promise.all(listeners);
  assert.equal(start.mock.callCount(), 3);
  assert.equal(first, second);
  assert.notEqual(first, otherLanguage);
  assert.notEqual(first, otherRoom);
  assert.equal(first.subscriberCount, 2);
  await manager.unsubscribe("room1", "fr");
  assert.equal(first.status, "active");
  await manager.unsubscribe("room1", "fr");
  assert.equal(first.status, "closed");
  assert.equal(otherLanguage.status, "active");
});

test("a shared startup failure allows a fresh attempt", async (t) => {
  const manager = TranslationSessionManager.getInstance();
  const error = new Error("could not join");
  const start = t.mock.method(TranslationBridge.prototype, "start", async function (this: TranslationBridge) {
    this.status = "active";
  });
  start.mock.mockImplementationOnce(async function (this: TranslationBridge) {
    this.status = "error";
    throw error;
  });
  const stop = t.mock.method(TranslationBridge.prototype, "stop");
  t.after(() => manager.removeAllTranslations("retry"));

  const subscribe = () => manager.getOrCreate("retry", "fr", "speaker");
  const calls = await Promise.allSettled([subscribe(), subscribe()]);
  assert.deepEqual(calls, [
    { status: "rejected", reason: error },
    { status: "rejected", reason: error },
  ]);
  assert.deepEqual(manager.getActiveTranslations("retry"), []);
  assert.equal(stop.mock.callCount(), 1);
  const bridge = await subscribe();
  assert.equal(bridge.subscriberCount, 1);
  assert.equal(start.mock.callCount(), 2);
});

test("retries during a failed startup's disconnect share a fresh bridge", async (t) => {
  const manager = TranslationSessionManager.getInstance();
  const error = new Error("startup failed");
  let disconnecting!: () => void;
  let finish!: () => void;
  const stopping = new Promise<void>((resolve) => { disconnecting = resolve; });
  const disconnected = new Promise<void>((resolve) => { finish = resolve; });
  const start = t.mock.method(TranslationBridge.prototype, "start", async function (this: TranslationBridge) {
    this.status = "active";
  });
  start.mock.mockImplementationOnce(async () => { throw error; });
  const stop = t.mock.method(TranslationBridge.prototype, "stop");
  stop.mock.mockImplementationOnce(async function (this: TranslationBridge) {
    this.status = "closed";
    disconnecting();
    await disconnected;
    this.onStop?.();
  });
  t.after(() => manager.removeAllTranslations("disconnect"));

  const subscribe = () => manager.getOrCreate("disconnect", "fr", "speaker");
  const original = assert.rejects(subscribe(), (reason) => reason === error);
  await stopping;
  const retries = Promise.all([subscribe(), subscribe()]);
  assert.equal(start.mock.callCount(), 1);
  finish();
  await original;
  const [first, second] = await retries;
  assert.equal(first, second);
  assert.equal(first.subscriberCount, 2);
  assert.equal(start.mock.callCount(), 2);
  assert.equal(stop.mock.callCount(), 1);
});

test("stopping the last stale bridge keeps its replacement registered", async (t) => {
  const manager = TranslationSessionManager.getInstance();
  const start = t.mock.method(TranslationBridge.prototype, "start", async function (this: TranslationBridge) {
    this.status = "active";
  });
  t.after(() => manager.removeAllTranslations("replace"));
  const subscribe = () => manager.getOrCreate("replace", "de", "speaker");
  const old = await subscribe();
  old.status = "error";
  const [first, second] = await Promise.all([subscribe(), subscribe()]);
  old.onStop?.();
  assert.notEqual(first, old);
  assert.equal(first, second);
  assert.equal(start.mock.callCount(), 2);
  assert.equal(manager.getActiveTranslations("replace")[0].subscriberCount, 2);
});

test("a cleanup failure leaves the original startup error and no stale entry", async (t) => {
  const manager = TranslationSessionManager.getInstance();
  const error = new Error("startup failed");
  t.mock.method(TranslationBridge.prototype, "start", async () => { throw error; });
  const stop = t.mock.method(TranslationBridge.prototype, "stop", async () => {
    throw new Error("disconnect failed");
  });
  t.after(() => manager.removeAllTranslations("cleanup"));
  await assert.rejects(manager.getOrCreate("cleanup", "fr", "speaker"), (reason) => reason === error);
  assert.equal(stop.mock.callCount(), 1);
  assert.deepEqual(manager.getActiveTranslations("cleanup"), []);
});

test("session cleanup stops the other languages even if a disconnect fails", async (t) => {
  const manager = TranslationSessionManager.getInstance();
  t.mock.method(TranslationBridge.prototype, "start", async function (this: TranslationBridge) {
    this.status = "active";
  });
  const room = "partial-disconnect";
  manager.createSession(room, "speaker");
  const first = await manager.getOrCreate(room, "fr", "speaker");
  const second = await manager.getOrCreate(room, "de", "speaker");
  const error = new Error("disconnect failed");
  t.mock.method(first, "stop", async () => {
    first.status = "closed";
    throw error;
  });

  await assert.rejects(manager.removeAllTranslations(room), (reason) => reason === error);
  assert.equal(second.status, "closed");
  assert.deepEqual(manager.getActiveTranslations(room), []);
  assert.equal(manager.getSession(room), undefined);
});

test("disconnects start together and a later session with the same ID survives", async (t) => {
  const manager = TranslationSessionManager.getInstance();
  const room = "parallel-disconnect";
  t.mock.method(TranslationBridge.prototype, "start", async function (this: TranslationBridge) {
    this.status = "active";
  });
  manager.createSession(room, "old");
  const first = await manager.getOrCreate(room, "fr", "old");
  const second = await manager.getOrCreate(room, "es", "old");
  const error = new Error("first disconnect");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  t.mock.method(first, "stop", async () => {
    await gate;
    throw error;
  });
  const stop = t.mock.method(second, "stop", async () => { throw new Error("second disconnect"); });

  const cleanup = assert.rejects(manager.removeAllTranslations(room), (reason) => reason === error);
  const started = stop.mock.callCount();
  const next = manager.createSession(room, "new");
  const replacement = await manager.getOrCreate(room, "de", "new");
  t.after(() => manager.removeAllTranslations(room));
  release();
  await cleanup;

  assert.equal(started, 1);
  assert.equal(manager.getSession(room), next);
  assert.deepEqual(manager.getActiveTranslations(room).map((item) => item.language), ["de"]);
  assert.equal(replacement.status, "active");
});
