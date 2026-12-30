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

function setup() {
  const bridge = new TranslationBridge("room", "fr", "speaker", {
    geminiApiKey: "", livekitUrl: "", livekitApiKey: "", livekitApiSecret: "",
  });
  const participants = new Map<string, { identity: string; attributes: { language: string } }>();
  const sent: { text: string; final: boolean; segmentId: string; reliable: boolean; to: string[] }[] = [];
  bridge.status = "active";
  Object.assign(bridge, {
    geminiSetupComplete: true,
    room: {
      remoteParticipants: participants,
      localParticipant: {
        async publishData(bytes: Uint8Array, options: { reliable: boolean; destination_identities: string[] }) {
          const { text, final, segmentId } = JSON.parse(new TextDecoder().decode(bytes));
          sent.push({ text, final, segmentId, reliable: options.reliable, to: options.destination_identities });
        },
      },
    },
  });
  function send(text: string, turnComplete = false) {
    const serverContent = { outputTranscription: text ? { text } : undefined, turnComplete };
    bridge["handleGeminiMessage"](Buffer.from(JSON.stringify({ serverContent })));
  }
  participants.set("first", { identity: "first", attributes: { language: "fr" } });
  return { participants, sent, send };
}

test("delayed completion targets only listeners sent interim text", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { participants, sent, send } = setup();
  send("Bon");
  send("jour");
  t.mock.timers.tick(150);
  participants.set("late", { identity: "late", attributes: { language: "fr" } });
  send("", true);
  send("", true);
  assert.deepEqual(sent, [
    { text: "Bonjour", final: false, segmentId: "fr-0", reliable: true, to: ["first"] },
    { text: "", final: true, segmentId: "fr-0", reliable: true, to: ["first"] },
  ]);
});

test("completion flushes queued text and respects language changes between packets", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { participants, sent, send } = setup();
  send("Un");
  send("", true);
  t.mock.timers.tick(150);
  send("Deux");
  t.mock.timers.tick(150);
  participants.get("first")!.attributes.language = "es";
  send("", true);
  participants.get("first")!.attributes.language = "fr";
  send("", true);
  assert.deepEqual(sent, [
    { text: "Un", final: true, segmentId: "fr-0", reliable: true, to: ["first"] },
    { text: "Deux", final: false, segmentId: "fr-1", reliable: true, to: ["first"] },
  ]);
});

test("the viewer can append reliable deltas once, including text on the completion event", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { sent, send } = setup();
  send("Ça");
  t.mock.timers.tick(150);
  send(" va");
  send(" ?", true);
  t.mock.timers.tick(150);
  send("Oui", true);
  assert.deepEqual(sent.map(({ text, final, segmentId, reliable }) => [text, final, segmentId, reliable]), [
    ["Ça", false, "fr-0", true],
    [" va ?", true, "fr-0", true],
    ["Oui", true, "fr-1", true],
  ]);
});
