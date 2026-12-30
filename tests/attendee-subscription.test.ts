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
import { AttendeeSubscription } from "../src/lib/attendee-subscription";

test("switching and returning to original audio release each listener once", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    assert.equal(body.sessionId, "room");
    assert.equal(body.previousLanguage, undefined);
    calls.push(`${url} ${body.targetLanguage}`);
    return Response.json({ translatorIdentity: `translator-${body.targetLanguage}` });
  });

  const listener = new AttendeeSubscription("room");
  await listener.select("fr");
  assert.deepEqual(await listener.select("es"), { translatorIdentity: "translator-es" });
  assert.deepEqual(await listener.select("original"), { translatorIdentity: null });
  listener.close();
  assert.deepEqual(calls, [
    "/api/translate fr",
    "/api/translate es",
    "/api/translate/unsubscribe fr",
    "/api/translate/unsubscribe es",
  ]);
});

test("failed startup keeps the previous translation until the attendee leaves", async (t) => {
  const released: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const { targetLanguage } = JSON.parse(String(options.body));
    if (url.endsWith("/unsubscribe")) released.push(targetLanguage);
    if (targetLanguage === "es") {
      return Response.json({ error: "unavailable" }, { status: 500 });
    }
    if (targetLanguage === "de") {
      return new Response("<html>Bad Gateway</html>", { status: 502 });
    }
    return Response.json({ translatorIdentity: "translator-fr" });
  });

  const listener = new AttendeeSubscription("room");
  await listener.select("fr");
  await assert.rejects(listener.select("es"), /unavailable/);
  await assert.rejects(listener.select("de"), /HTTP 502/);
  assert.deepEqual(released, []);
  listener.close(); // pagehide
  listener.close(); // React cleanup
  assert.deepEqual(released, ["fr"]);
});

test("late responses cannot replace a newer selection or survive cleanup", async (t) => {
  let complete!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { complete = resolve; });
  const released: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const { targetLanguage } = JSON.parse(String(options.body));
    if (url.endsWith("/unsubscribe")) {
      released.push(targetLanguage);
      return Response.json({ success: true });
    }
    if (targetLanguage === "fr") return (await pending).clone();
    return Response.json({ translatorIdentity: "translator-es" });
  });

  const first = new AttendeeSubscription("room");
  const second = new AttendeeSubscription("room");
  const switching = first.select("fr");
  const leaving = second.select("fr");
  await first.select("es");
  second.close();

  complete(Response.json({ translatorIdentity: "translator-fr" }));
  assert.equal(await switching, undefined);
  assert.equal(await leaving, undefined);
  assert.deepEqual(released, ["fr", "fr"]);
  first.close();
  assert.deepEqual(released, ["fr", "fr", "es"]);
});
