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

/** Own the single listener counted by the server for this attendee. */
export class AttendeeSubscription {
  private language = "original";
  private revision = 0;
  private closed = false;

  constructor(private readonly sessionId: string) {}

  async select(targetLanguage: string) {
    if (this.closed) return;
    const revision = ++this.revision;
    let translatorIdentity: string | null = null;

    if (targetLanguage !== "original") {
      // Passing previousLanguage would release our stream before startup succeeds.
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: this.sessionId, targetLanguage }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || `Translation request failed (HTTP ${res.status})`);
      }
      const data = await res.json();
      if (this.closed || revision !== this.revision) {
        // A late successful response still acquired one listener on the server.
        this.release(targetLanguage);
        return;
      }
      translatorIdentity = data.translatorIdentity;
    }

    this.release(this.language);
    this.language = targetLanguage;
    return { translatorIdentity };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.release(this.language);
  }

  private release(targetLanguage: string) {
    if (targetLanguage === "original") return;
    const body = JSON.stringify({ sessionId: this.sessionId, targetLanguage });
    const url = "/api/translate/unsubscribe";
    if (this.closed && globalThis.navigator?.sendBeacon?.(
      url, new Blob([body], { type: "application/json" })
    )) {
      return;
    }
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => {});
  }
}
