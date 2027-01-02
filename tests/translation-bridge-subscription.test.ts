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
import { EventEmitter } from "node:events";
import test from "node:test";

import {
  RemoteAudioTrack,
  RoomEvent,
  TrackKind,
} from "@livekit/rtc-node";

import { TranslationBridge } from "../src/lib/translation-bridge";

class FakePublication {
  public readonly kind: TrackKind;
  public readonly subscribedCalls: boolean[] = [];
  private readonly onSubscribe?: () => void;

  constructor(kind: TrackKind, onSubscribe?: () => void) {
    this.kind = kind;
    this.onSubscribe = onSubscribe;
  }

  setSubscribed(subscribed: boolean): void {
    this.subscribedCalls.push(subscribed);
    if (subscribed && this.onSubscribe) {
      this.onSubscribe();
    }
  }
}

class FakeParticipant {
  public readonly identity: string;
  public readonly trackPublications: Map<string, FakePublication>;

  constructor(identity: string, publications: Array<[string, FakePublication]> = []) {
    this.identity = identity;
    this.trackPublications = new Map(publications);
  }
}

class FakeRoom extends EventEmitter {
  public readonly remoteParticipants: Map<string, FakeParticipant>;
  public disconnected = false;

  constructor(participants: FakeParticipant[] = []) {
    super();
    this.remoteParticipants = new Map(
      participants.map((participant) => [participant.identity, participant])
    );
  }

  async disconnect(): Promise<void> {
    this.disconnected = true;
  }
}

interface BridgeSubscriptionInternals {
  room: FakeRoom | null;
  subscribeToOrganizer(): Promise<void>;
  pipeTrackToGemini(track: RemoteAudioTrack): void;
}

function createBridge(organizerIdentity = "organizer-1"): TranslationBridge {
  return new TranslationBridge("session-1", "es", organizerIdentity, {
    geminiApiKey: "test-gemini-key",
    livekitUrl: "ws://127.0.0.1:7880",
    livekitApiKey: "test-lk-key",
    livekitApiSecret: "test-lk-secret",
  });
}

test("subscribes when an already-present organizer publishes audio later", async (t) => {
  const organizer = new FakeParticipant("organizer-1");
  const room = new FakeRoom([organizer]);
  const bridge = createBridge("organizer-1");
  const internals = bridge as unknown as BridgeSubscriptionInternals;
  internals.room = room;

  const piped: RemoteAudioTrack[] = [];
  t.mock.method(internals, "pipeTrackToGemini", (track: RemoteAudioTrack) => {
    piped.push(track);
  });

  await internals.subscribeToOrganizer();

  const lateTrack = { sid: "track-late" } as unknown as RemoteAudioTrack;
  const latePub = new FakePublication(TrackKind.KIND_AUDIO, () => {
    room.emit(RoomEvent.TrackSubscribed, lateTrack, latePub, organizer);
  });
  organizer.trackPublications.set("pub-late", latePub);
  room.emit(RoomEvent.TrackPublished, latePub, organizer);

  assert.deepEqual(latePub.subscribedCalls, [true]);
  assert.deepEqual(piped, [lateTrack]);
});

test("pipes an existing organizer audio track when setSubscribed emits synchronously", async (t) => {
  const existingTrack = { sid: "track-existing" } as unknown as RemoteAudioTrack;
  const room = new FakeRoom();
  const organizer = new FakeParticipant("organizer-1");
  const existingPub = new FakePublication(TrackKind.KIND_AUDIO, () => {
    room.emit(RoomEvent.TrackSubscribed, existingTrack, existingPub, organizer);
  });
  organizer.trackPublications.set("pub-existing", existingPub);
  room.remoteParticipants.set(organizer.identity, organizer);

  const bridge = createBridge("organizer-1");
  const internals = bridge as unknown as BridgeSubscriptionInternals;
  internals.room = room;

  const piped: RemoteAudioTrack[] = [];
  t.mock.method(internals, "pipeTrackToGemini", (track: RemoteAudioTrack) => {
    piped.push(track);
  });

  await internals.subscribeToOrganizer();

  assert.deepEqual(existingPub.subscribedCalls, [true]);
  assert.deepEqual(piped, [existingTrack]);
});

test("subscribes and pipes a republished audio track from the organizer", async (t) => {
  const firstTrack = { sid: "track-1" } as unknown as RemoteAudioTrack;
  const secondTrack = { sid: "track-2" } as unknown as RemoteAudioTrack;
  const room = new FakeRoom();
  const organizer = new FakeParticipant("organizer-1");
  const firstPub = new FakePublication(TrackKind.KIND_AUDIO, () => {
    room.emit(RoomEvent.TrackSubscribed, firstTrack, firstPub, organizer);
  });
  organizer.trackPublications.set("pub-1", firstPub);
  room.remoteParticipants.set(organizer.identity, organizer);

  const bridge = createBridge("organizer-1");
  const internals = bridge as unknown as BridgeSubscriptionInternals;
  internals.room = room;

  const piped: RemoteAudioTrack[] = [];
  t.mock.method(internals, "pipeTrackToGemini", (track: RemoteAudioTrack) => {
    piped.push(track);
  });

  await internals.subscribeToOrganizer();

  const secondPub = new FakePublication(TrackKind.KIND_AUDIO, () => {
    room.emit(RoomEvent.TrackSubscribed, secondTrack, secondPub, organizer);
  });
  organizer.trackPublications.set("pub-2", secondPub);
  room.emit(RoomEvent.TrackPublished, secondPub, organizer);

  assert.deepEqual(firstPub.subscribedCalls, [true]);
  assert.deepEqual(secondPub.subscribedCalls, [true]);
  assert.deepEqual(piped, [firstTrack, secondTrack]);
});

test("ignores non-organizer tracks, video tracks, and events after stop()", async (t) => {
  const organizer = new FakeParticipant("organizer-1");
  const guest = new FakeParticipant("guest-1");
  const room = new FakeRoom([organizer, guest]);
  const bridge = createBridge("organizer-1");
  const internals = bridge as unknown as BridgeSubscriptionInternals;
  internals.room = room;

  const piped: RemoteAudioTrack[] = [];
  t.mock.method(internals, "pipeTrackToGemini", (track: RemoteAudioTrack) => {
    piped.push(track);
  });

  await internals.subscribeToOrganizer();

  const guestAudioPub = new FakePublication(TrackKind.KIND_AUDIO);
  const guestTrack = { sid: "guest-track" } as unknown as RemoteAudioTrack;
  room.emit(RoomEvent.TrackPublished, guestAudioPub, guest);
  room.emit(RoomEvent.TrackSubscribed, guestTrack, guestAudioPub, guest);

  const organizerVideoPub = new FakePublication(TrackKind.KIND_VIDEO);
  const videoTrack = { sid: "video-track" } as unknown as RemoteAudioTrack;
  room.emit(RoomEvent.TrackPublished, organizerVideoPub, organizer);
  room.emit(RoomEvent.TrackSubscribed, videoTrack, organizerVideoPub, organizer);

  await bridge.stop();

  const postStopPub = new FakePublication(TrackKind.KIND_AUDIO);
  const postStopTrack = { sid: "post-stop-track" } as unknown as RemoteAudioTrack;
  room.emit(RoomEvent.TrackPublished, postStopPub, organizer);
  room.emit(RoomEvent.TrackSubscribed, postStopTrack, postStopPub, organizer);

  assert.deepEqual(guestAudioPub.subscribedCalls, []);
  assert.deepEqual(organizerVideoPub.subscribedCalls, []);
  assert.deepEqual(postStopPub.subscribedCalls, []);
  assert.deepEqual(piped, []);
});
