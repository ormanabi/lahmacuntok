import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeUsername, usernameProblem } from "../lib/accounts/validation.ts";

test("accepts 3 to 24 lower case letters, numbers and underscores", () => {
  for (const name of ["abc", "antic", "slop_tube_42", "a".repeat(24), "___", "007"]) {
    assert.equal(usernameProblem(name), null, name);
  }
});

test("rejects names that are too short or too long", () => {
  assert.match(usernameProblem("ab"), /En az 3/);
  assert.match(usernameProblem(""), /En az 3/);
  assert.match(usernameProblem("a".repeat(25)), /En fazla 24/);
});

test("rejects other characters", () => {
  for (const name of ["has space", "dash-name", "dot.name", "émile", "emoji😀x", "Upper"]) {
    assert.match(usernameProblem(name), /harf, rakam ve alt çizgi/, name);
  }
});

test("rejects reserved names", () => {
  assert.match(usernameProblem("admin"), /ayrılmıştır/);
  assert.match(usernameProblem("settings"), /ayrılmıştır/);
});

test("normalizes case, spaces and a leading @", () => {
  assert.equal(normalizeUsername("  @Antic_Dev "), "antic_dev");
  assert.equal(usernameProblem(normalizeUsername("Antic")), null);
});
