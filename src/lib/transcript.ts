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

export function splitIntoParagraphs(text: string, sentencesPerParagraph = 2): string[] {
  if (!text.trim()) return [];
  const groupSize = Number.isFinite(sentencesPerParagraph)
    ? Math.max(1, Math.floor(sentencesPerParagraph))
    : 1;

  // Slice between sentence endings so periods inside numbers or URLs never
  // discard part of the transcript.
  const sentences: string[] = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?](?:\s+|$)/g)) {
    const end = match.index + match[0].length;
    sentences.push(text.slice(start, end));
    start = end;
  }
  if (!sentences.length) return [text.trim()];

  // Keep the in-progress tail with the most recent complete sentence.
  sentences[sentences.length - 1] += text.slice(start);

  const paragraphs: string[] = [];
  for (let i = 0; i < sentences.length; i += groupSize) {
    const chunk = sentences.slice(i, i + groupSize).join("").trim();
    if (chunk) {
      paragraphs.push(chunk);
    }
  }

  return paragraphs;
}
