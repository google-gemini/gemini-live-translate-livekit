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

  // Chinese and Japanese sentences can run together without spaces. Count
  // repeated marks once and keep closing brackets and quotes with the text.
  // Other sentence endings still need whitespace or the end of the input
  // so periods inside numbers and URLs stay intact.
  const endings = /[。！？｡．]+[\p{Pe}\p{Pf}]*|\p{Sentence_Terminal}(?=\s|$)/gu;
  const digitOrLatin = /[\p{Nd}\p{Script=Latin}]/u;
  const sentences: string[] = [];
  let start = 0;
  for (const match of text.matchAll(endings)) {
    const end = match.index + match[0].length;
    // A fullwidth period can also appear inside ３．５０ or example．org.
    if (
      match[0] === "．" &&
      digitOrLatin.test(text.charAt(match.index - 1)) &&
      digitOrLatin.test(text.charAt(end))
    ) {
      continue;
    }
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
