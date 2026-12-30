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

"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { AttendeeSubscription } from "@/lib/attendee-subscription";
import { SUPPORTED_LANGUAGES, getLanguageByCode } from "@/lib/languages";

interface LanguageSelectorProps {
  sessionId: string;
  currentLanguage: string;
  onLanguageChange: (
    languageCode: string,
    translatorIdentity: string | null
  ) => void;
  disabled?: boolean;
  allowedLanguages?: string[];
}

export default function LanguageSelector({
  sessionId,
  currentLanguage,
  onLanguageChange,
  disabled = false,
  allowedLanguages,
}: LanguageSelectorProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const subscription = useRef<AttendeeSubscription | null>(null);

  useEffect(() => {
    const listener = new AttendeeSubscription(sessionId);
    subscription.current = listener;
    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) listener.close();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      subscription.current = null;
      listener.close();
    };
  }, [sessionId]);

  const handleChange = useCallback(
    async (e: React.ChangeEvent<HTMLSelectElement>) => {
      const listener = subscription.current;
      if (!listener) return;
      const language = e.target.value;
      setError(null);
      setLoading(true);
      try {
        const selection = await listener.select(language);
        if (selection && subscription.current === listener) {
          onLanguageChange(language, selection.translatorIdentity);
        }
      } catch (err) {
        if (subscription.current === listener) {
          setError((err as Error).message);
          console.error("Translation request error:", err);
        }
      } finally {
        if (subscription.current === listener) setLoading(false);
      }
    },
    [onLanguageChange]
  );

  const currentLang = getLanguageByCode(currentLanguage);

  const visibleLanguages = allowedLanguages
    ? SUPPORTED_LANGUAGES.filter((lang) => allowedLanguages.includes(lang.code))
    : SUPPORTED_LANGUAGES;

  return (
    <div style={{ width: "100%" }}>
      <label htmlFor="language-select" className="label" style={{ display: "block", marginBottom: 10 }}>
        Language
      </label>

      <div style={{ position: "relative" }}>
        <select
          id="language-select"
          className="select-field"
          value={currentLanguage}
          onChange={handleChange}
          disabled={loading || disabled}
          style={{
            opacity: (loading || disabled) ? 0.5 : 1,
            cursor: (loading || disabled) ? "not-allowed" : "pointer",
          }}
        >
          <option value="original">Original audio</option>
          <optgroup label="Translations">
            {visibleLanguages.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.name} {lang.flag}
              </option>
            ))}
          </optgroup>
        </select>

        {loading && (
          <div style={{ position: "absolute", right: 40, top: "50%", transform: "translateY(-50%)" }}>
            <span className="spinner" />
          </div>
        )}
      </div>

      {/* State feedback */}
      <div style={{ marginTop: 10, minHeight: 20 }}>
        {currentLanguage !== "original" && currentLang && !loading && (
          <span className="status status--active">
            <span className="status-dot pulse" />
            Translating to {currentLang.name}
          </span>
        )}

        {loading && (
          <span className="status status--waiting">
            <span className="status-dot pulse" />
            Starting translation…
          </span>
        )}

        {error && (
          <span className="status status--error">
            {error}
          </span>
        )}
      </div>
    </div>
  );
}
