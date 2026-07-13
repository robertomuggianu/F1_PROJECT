import assert from "node:assert/strict";
import test from "node:test";

import {
  buildGhostLap,
  buildUnifiedTimeline,
  nearestTimelineEvent,
  telemetryAt,
} from "../src/f1_project/web/core/timeline.js";

test("unified timeline orders heterogeneous events and identifies key moments", () => {
  const timeline = buildUnifiedTimeline({
    raceControl: [
      {
        session_key: 1,
        date: "2026-01-01T10:00:02Z",
        flag: "YELLOW",
        message: "Sector 2",
      },
    ],
    radios: [
      {
        session_key: 1,
        date: "2026-01-01T10:00:01Z",
        driver_number: 16,
        recording_url: "radio.mp3",
      },
    ],
    drivers: [{ driver_number: 16, name_acronym: "LEC" }],
  });

  assert.deepEqual(
    timeline.map((item) => item.type),
    ["radio", "control"],
  );
  assert.equal(timeline[1].importance, 2);
  assert.equal(
    nearestTimelineEvent(timeline, Date.parse("2026-01-01T10:00:01.200Z"))
      ?.type,
    "radio",
  );
});

test("telemetry is interpolated at the shared replay playhead", () => {
  const sample = telemetryAt(
    [
      { date: "2026-01-01T10:00:00Z", speed: 100, throttle: 20 },
      { date: "2026-01-01T10:00:01Z", speed: 200, throttle: 80 },
    ],
    Date.parse("2026-01-01T10:00:00.500Z"),
  );

  assert.equal(sample.speed, 150);
  assert.equal(sample.throttle, 50);
});

test("ghost lap aligns samples by estimated distance instead of array index", () => {
  const a = [
    { date: "2026-01-01T10:00:00.000Z", speed: 100 },
    { date: "2026-01-01T10:00:01.000Z", speed: 200 },
    { date: "2026-01-01T10:00:02.000Z", speed: 100 },
  ];
  const b = [
    { date: "2026-01-01T10:00:00.000Z", speed: 100 },
    { date: "2026-01-01T10:00:01.100Z", speed: 200 },
    { date: "2026-01-01T10:00:02.200Z", speed: 100 },
  ];

  const ghost = buildGhostLap(a, b, 5);

  assert.equal(ghost.length, 5);
  assert.ok(Math.abs(ghost.at(-1).deltaMs + 200) < 0.001);
  assert.equal(ghost.at(-1).progress, 1);
});
