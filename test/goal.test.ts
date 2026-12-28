import assert from "node:assert/strict";
import { test } from "node:test";
import { readGoal } from "../src/goal.js";

const stages = (goal: string) => readGoal(goal).stages.map((s) => s.platform);

test("web goals never ask for a native device", () => {
  for (const goal of [
    "test the site on an iPhone-sized screen",
    "check the checkout at phone size",
    "check the landing page of our mobile app",
    "probá la web en el celular",
    "probá la página en tamaño celular",
    "open https://example.com/pricing",
    "test mobile Safari",
    "test the mobile web layout, responsive",
    "run the Huerta checkout",
    "watch the checkout flow",
    "test the landing page, no iPhone needed",
    "probá el sitio sin Android",
    "test the app",
  ]) {
    assert.deepEqual(stages(goal), ["web"], goal);
    assert.equal(readGoal(goal).needs.native, false, goal);
  }
});

test("native words make a native requirement", () => {
  const cases: [string, string[]][] = [
    ["test the login on an iPhone", ["ios"]],
    ["probá la app en un simulador", ["ios"]],
    ["run the Swift tests in Xcode", ["ios"]],
    ["check the app nativa", ["android"]],
    ["check the layout on the iPad simulator", ["ipados"]],
    ["install the APK", ["android"]],
    ["install and launch the phone app", ["android"]],
    ["probá la app del celular", ["android"]],
    ["check the mobile app on iOS", ["ios"]],
    ["abrí el emulador", ["android"]],
    ["open it in the Android emulator", ["android"]],
    ["test the iOS app in an emulator", ["ios"]],
    ["test the iOS app in an Android emulator", ["android", "ios"]],
    ["test the Mac app", ["macos"]],
    ["check the Apple Watch complication", ["watchos"]],
    ["probá en iPhone y Android", ["android", "ios"]],
  ];
  for (const [goal, platforms] of cases) {
    assert.deepEqual(stages(goal), platforms, goal);
    assert.equal(readGoal(goal).needs.native, true, goal);
  }
});

test("web plus native runs web first, and platform beats the text", () => {
  assert.deepEqual(stages("check our iOS app and landing page"), [
    "web",
    "ios",
  ]);
  assert.deepEqual(stages("iPhone and web"), ["web", "ios"]);
  assert.deepEqual(stages("probá la web y la app de Android"), [
    "web",
    "android",
  ]);
  assert.deepEqual(
    readGoal("test the iPhone app", "web").stages.map((s) => s.platform),
    ["web"],
  );
  assert.equal(readGoal("check the site", "ios").needs.native, true);
  assert.equal(
    readGoal("test the login on an iPhone").needs.why,
    "The goal needs an iPhone.",
  );
});
