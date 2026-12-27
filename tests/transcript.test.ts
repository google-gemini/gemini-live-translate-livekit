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

import { splitIntoParagraphs } from "../src/lib/transcript";

test("empty deltas produce no paragraphs", () => {
  assert.deepEqual(splitIntoParagraphs(""), []);
  assert.deepEqual(splitIntoParagraphs(" \n\t "), []);
});

test("trims unfinished text without changing its internal whitespace", () => {
  assert.deepEqual(splitIntoParagraphs("  hello  "), ["hello"]);
  assert.deepEqual(splitIntoParagraphs("\n  still  talking\t"), ["still  talking"]);
});

test("invalid group sizes still make progress and preserve the text", () => {
  for (const size of [NaN, Infinity, 1.5, 0, -1]) {
    assert.deepEqual(splitIntoParagraphs("One. Two.", size), ["One.", "Two."]);
  }
});

test("preserves decimal values and the unfinished tail", () => {
  assert.deepEqual(splitIntoParagraphs("It costs 3.50 today. Next"), [
    "It costs 3.50 today. Next",
  ]);
});

test("preserves a URL and repeated punctuation across paragraph breaks", () => {
  assert.deepEqual(splitIntoParagraphs("Visit example.org now! Ready?! Yes. We are"), [
    "Visit example.org now! Ready?!",
    "Yes. We are",
  ]);
});

test("retains the current grouping while a new sentence is in progress", () => {
  assert.deepEqual(splitIntoParagraphs("One. Two! Still talking"), [
    "One. Two! Still talking",
  ]);
  assert.deepEqual(splitIntoParagraphs("One. Two! Three?"), ["One. Two!", "Three?"]);
  assert.deepEqual(splitIntoParagraphs("Waiting for more"), ["Waiting for more"]);
});

test("groups Chinese sentences without spaces and keeps the live tail", () => {
  assert.deepEqual(splitIntoParagraphs("票价是 3.50 元。请看 example.org！还有"), [
    "票价是 3.50 元。请看 example.org！还有",
  ]);
  assert.deepEqual(splitIntoParagraphs("票价是 3.50 元。请看 example.org！还有问题吗？下一站"), [
    "票价是 3.50 元。请看 example.org！",
    "还有问题吗？下一站",
  ]);
});

test("keeps repeated punctuation and closing quotes with the Japanese sentence", () => {
  assert.deepEqual(splitIntoParagraphs("始めます。「本当！？」はい。"), [
    "始めます。「本当！？」",
    "はい。",
  ]);
});

test("distinguishes fullwidth stops from decimal points and domain separators", () => {
  const text = "価格は３．５０円．詳細はexample．orgです．次に進みます．";
  assert.deepEqual(splitIntoParagraphs(text), [
    "価格は３．５０円．詳細はexample．orgです．",
    "次に進みます．",
  ]);
});

test("recognizes sentence endings separated by whitespace in Arabic and Hindi", () => {
  assert.deepEqual(splitIntoParagraphs("هل بدأنا؟ نعم! مستعدون؟"), ["هل بدأنا؟ نعم!", "مستعدون؟"]);
  assert.deepEqual(splitIntoParagraphs("एक। दो। तीन।", 1), ["एक।", "दो।", "तीन।"]);
});
