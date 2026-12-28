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

/**
 * TranslationSessionManager: Singleton that enforces "max 1 Gemini Live API
 * session per language per room" constraint.
 *
 * Usage:
 *   const manager = TranslationSessionManager.getInstance();
 *   const bridge = await manager.getOrCreate(sessionId, targetLanguage, organizerIdentity);
 */

import { TranslationBridge, BridgeStatus } from "./translation-bridge";

export interface TranslationInfo {
  language: string;
  translatorIdentity: string;
  status: BridgeStatus;
  subscriberCount: number;
}

export interface SessionInfo {
  sessionId: string;
  organizerIdentity: string;
  createdAt: Date;
  allowedLanguages?: string[];
  systemInstruction?: string;
}

const globalForSessionManager = global as unknown as {
  sessionManagerInstance: TranslationSessionManager;
};

class TranslationSessionManager {
  // Map<sessionId, Map<languageCode, TranslationBridge>>
  private translations: Map<string, Map<string, TranslationBridge>> = new Map();
  private readonly pending = new WeakMap<TranslationBridge, Promise<void>>();

  // Map<sessionId, SessionInfo>
  private sessions: Map<string, SessionInfo> = new Map();

  private constructor() {}

  static getInstance(): TranslationSessionManager {
    if (!globalForSessionManager.sessionManagerInstance) {
      globalForSessionManager.sessionManagerInstance = new TranslationSessionManager();
    }
    return globalForSessionManager.sessionManagerInstance;
  }

  // Session management
  createSession(
    sessionId: string,
    organizerIdentity: string,
    allowedLanguages?: string[],
    systemInstruction?: string
  ): SessionInfo {
    const info: SessionInfo = {
      sessionId,
      organizerIdentity,
      createdAt: new Date(),
      allowedLanguages,
      systemInstruction,
    };
    this.sessions.set(sessionId, info);
    console.log(
      `[SessionManager] Created session ${sessionId} for organizer ${organizerIdentity} with allowed languages: ${allowedLanguages?.join(", ") || "all"}${systemInstruction ? `, systemInstruction: "${systemInstruction.slice(0, 50)}..."` : ""}`
    );
    return info;
  }

  getSession(sessionId: string): SessionInfo | undefined {
    return this.sessions.get(sessionId);
  }

  // Translation management
  async getOrCreate(
    sessionId: string,
    targetLanguage: string,
    organizerIdentity: string
  ): Promise<TranslationBridge> {
    // Check if we already have a bridge for this language
    let languageMap = this.translations.get(sessionId);
    if (languageMap) {
      const existingBridge = languageMap.get(targetLanguage);
      const pending = existingBridge && this.pending.get(existingBridge);
      if (pending) {
        const session = this.getSession(sessionId);
        // The bridge may have been removed during disconnect. Look it up again.
        await pending;
        if (session !== this.getSession(sessionId)) {
          throw new Error("Session changed while waiting for translation");
        }
        return this.getOrCreate(sessionId, targetLanguage, organizerIdentity);
      }
      if (existingBridge && existingBridge.status === "active") {
        console.log(
          `[SessionManager] Reusing existing bridge for ${targetLanguage} in session ${sessionId}`
        );
        existingBridge.subscriberCount++;
        return existingBridge;
      }
      // If bridge exists but is in error/closed state, clean it up
      if (existingBridge && (existingBridge.status === "error" || existingBridge.status === "closed")) {
        console.log(
          `[SessionManager] Cleaning up stale bridge for ${targetLanguage}`
        );
        await existingBridge.stop();
        this.forgetBridge(existingBridge);
        // The stop callback may have removed the map or another request may
        // have installed a replacement while we were waiting.
        return this.getOrCreate(sessionId, targetLanguage, organizerIdentity);
      }
    }

    // Create a new bridge
    console.log(
      `[SessionManager] Creating new bridge for ${targetLanguage} in session ${sessionId}`
    );

    const session = this.getSession(sessionId);

    const config = {
      geminiApiKey: process.env.GEMINI_API_KEY!,
      livekitUrl: process.env.LIVEKIT_URL || "ws://localhost:7880",
      livekitApiKey: process.env.LIVEKIT_API_KEY!,
      livekitApiSecret: process.env.LIVEKIT_API_SECRET!,
      systemInstruction: session?.systemInstruction,
    };

    const bridge = new TranslationBridge(
      sessionId,
      targetLanguage,
      organizerIdentity,
      config
    );

    bridge.onStop = () => this.forgetBridge(bridge);

    // Publish the bridge and its startup promise before yielding.
    if (!languageMap) {
      languageMap = new Map();
      this.translations.set(sessionId, languageMap);
    }
    bridge.subscriberCount = 1;
    languageMap.set(targetLanguage, bridge);

    try {
      const startup = bridge.start();
      this.pending.set(bridge, startup);
      await startup;
      return bridge;
    } catch (error) {
      // Existing waiters keep the startup error. New callers wait for the old
      // identity to disconnect before competing to create its replacement.
      const cleanup = bridge.stop().catch(() => {
        console.warn(`[SessionManager] Failed to stop ${targetLanguage} after startup failed`);
      });
      this.pending.set(bridge, cleanup);
      await cleanup;
      this.forgetBridge(bridge);
      throw error;
    } finally {
      this.pending.delete(bridge);
    }
  }

  private forgetBridge(bridge: TranslationBridge): void {
    const { sessionId, targetLanguage } = bridge;
    const current = this.translations.get(sessionId);
    if (current?.get(targetLanguage) !== bridge) return;
    current.delete(targetLanguage);
    if (current.size === 0) this.translations.delete(sessionId);
  }

  getActiveTranslations(sessionId: string): TranslationInfo[] {
    const languageMap = this.translations.get(sessionId);
    if (!languageMap) return [];

    const result: TranslationInfo[] = [];
    for (const [language, bridge] of languageMap) {
      if (bridge.subscriberCount === 0) continue;
      result.push({
        language,
        translatorIdentity: bridge.identity,
        status: bridge.status,
        subscriberCount: bridge.subscriberCount,
      });
    }
    return result;
  }

  /**
   * Decrement subscriber count for a language. If the last subscriber
   * leaves, stop the bridge and tear down the Gemini session.
   */
  async unsubscribe(
    sessionId: string,
    targetLanguage: string
  ): Promise<void> {
    const languageMap = this.translations.get(sessionId);
    if (!languageMap) return;

    const bridge = languageMap.get(targetLanguage);
    if (!bridge || bridge.status === "closed") return;

    bridge.subscriberCount = Math.max(0, bridge.subscriberCount - 1);
    console.log(
      `[SessionManager] Unsubscribed from ${targetLanguage} in session ${sessionId} (${bridge.subscriberCount} remaining)`
    );

    if (bridge.subscriberCount === 0) {
      console.log(
        `[SessionManager] No more subscribers for ${targetLanguage}, tearing down bridge`
      );
      // Keep the identity reserved until LiveKit finishes disconnecting it.
      bridge.onStop = undefined;
      const disconnect = bridge.stop();
      this.pending.set(bridge, disconnect);
      try {
        await disconnect;
      } finally {
        this.pending.delete(bridge);
        this.forgetBridge(bridge);
      }
    }
  }

  async removeTranslation(
    sessionId: string,
    targetLanguage: string
  ): Promise<void> {
    const languageMap = this.translations.get(sessionId);
    if (!languageMap) return;

    const bridge = languageMap.get(targetLanguage);
    if (bridge) {
      bridge.onStop = undefined;
      await bridge.stop();
      languageMap.delete(targetLanguage);
      console.log(
        `[SessionManager] Removed bridge for ${targetLanguage} in session ${sessionId}`
      );
    }
  }

  async removeAllTranslations(sessionId: string): Promise<void> {
    const languageMap = this.translations.get(sessionId);
    if (languageMap) {
      for (const [, bridge] of languageMap) {
        bridge.onStop = undefined;
        await bridge.stop();
      }
      languageMap.clear();
      this.translations.delete(sessionId);
    }
    this.sessions.delete(sessionId);
    console.log(
      `[SessionManager] Removed all bridges and session for ${sessionId}`
    );
  }

  getAllSessions(): SessionInfo[] {
    return Array.from(this.sessions.values());
  }
}

export default TranslationSessionManager;
