const asTime = (value) => {
  const time = typeof value === "number" ? value : Date.parse(value || "");
  return Number.isFinite(time) ? time : null;
};

const eventId = (type, item, index) =>
  `${type}:${item.session_key ?? "session"}:${asTime(item.date || item.date_start) ?? index}:${index}`;

export function buildUnifiedTimeline({
  raceControl = [],
  pits = [],
  overtakes = [],
  radios = [],
  laps = [],
  weather = [],
  drivers = [],
} = {}) {
  const names = new Map(
    drivers.map((driver) => [
      Number(driver.driver_number),
      driver.name_acronym || driver.full_name || `#${driver.driver_number}`,
    ]),
  );
  const name = (number) => names.get(Number(number)) || `#${number}`;
  const events = [];
  const add = (type, item, index, values) => {
    const at = asTime(item.date || item.date_start);
    if (at === null) return;
    events.push({
      id: eventId(type, item, index),
      type,
      at,
      driverNumber: values.driverNumber ?? null,
      ...values,
      source: item,
    });
  };

  raceControl.forEach((item, index) => {
    const signal =
      `${item.flag || ""} ${item.category || ""} ${item.message || ""}`.toUpperCase();
    const importance = /RED|SAFETY CAR|VSC|ACCIDENT/.test(signal)
      ? 3
      : /YELLOW|PENALTY|BLACK|CHEQUERED/.test(signal)
        ? 2
        : 1;
    add("control", item, index, {
      title: item.flag || item.category || "Race Control",
      detail: item.message || item.category || "Aggiornamento pista",
      importance,
      driverNumber: item.driver_number,
    });
  });
  overtakes.forEach((item, index) =>
    add("overtake", item, index, {
      title: `${name(item.overtaking_driver_number)} supera ${name(item.overtaken_driver_number)}`,
      detail: item.position
        ? `Nuova posizione: P${item.position}`
        : "Cambio di posizione in pista",
      importance: Number(item.position) <= 3 ? 3 : 2,
      driverNumber: item.overtaking_driver_number,
    }),
  );
  pits.forEach((item, index) =>
    add("pit", item, index, {
      title: `Pit stop · ${name(item.driver_number)}`,
      detail: `Giro ${item.lap_number ?? "—"} · ${Number(item.stop_duration) > 0 ? `${Number(item.stop_duration).toFixed(2)}s` : "durata non disponibile"}`,
      importance:
        Number(item.stop_duration) > 0 && Number(item.stop_duration) < 2.5
          ? 2
          : 1,
      driverNumber: item.driver_number,
    }),
  );
  radios.forEach((item, index) =>
    add("radio", item, index, {
      title: `Team Radio · ${name(item.driver_number)}`,
      detail: "Comunicazione radio sincronizzata",
      importance: 1,
      driverNumber: item.driver_number,
      recordingUrl: item.recording_url || "",
    }),
  );

  let best = Infinity;
  [...laps]
    .filter((lap) => Number(lap.lap_duration) > 20)
    .sort((a, b) => asTime(a.date_start) - asTime(b.date_start))
    .forEach((item, index) => {
      const duration = Number(item.lap_duration);
      if (duration >= best) return;
      best = duration;
      add("performance", item, index, {
        title: `Nuovo giro veloce · ${name(item.driver_number)}`,
        detail: `${duration.toFixed(3)}s · giro ${item.lap_number ?? "—"}`,
        importance: index ? 2 : 1,
        driverNumber: item.driver_number,
      });
    });

  let raining = null;
  [...weather]
    .sort((a, b) => asTime(a.date) - asTime(b.date))
    .forEach((item, index) => {
      const next = Boolean(item.rainfall);
      if (raining === null) {
        raining = next;
        return;
      }
      if (next === raining) return;
      raining = next;
      add("weather", item, index, {
        title: next ? "Pioggia in pista" : "Pista in asciugamento",
        detail: `Temperatura pista ${item.track_temperature ?? "—"}°C`,
        importance: 2,
      });
    });

  return events.sort((a, b) => a.at - b.at || b.importance - a.importance);
}

export function nearestTimelineEvent(events, time, tolerance = 10_000) {
  let nearest = null;
  let distance = Infinity;
  for (const event of events) {
    const nextDistance = Math.abs(event.at - time);
    if (nextDistance < distance) {
      nearest = event;
      distance = nextDistance;
    }
  }
  return distance <= tolerance ? nearest : null;
}

export function telemetryAt(samples, time) {
  if (!samples.length || !Number.isFinite(time)) return null;
  let low = 0;
  let high = samples.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if ((asTime(samples[middle].date) ?? 0) <= time) low = middle;
    else high = middle;
  }
  const a = samples[low];
  const b = samples[Math.min(high, samples.length - 1)];
  const ta = asTime(a.date) ?? time;
  const tb = asTime(b.date) ?? ta;
  const ratio = Math.max(0, Math.min(1, (time - ta) / Math.max(1, tb - ta)));
  const numeric = (key) =>
    Number(a[key] || 0) + (Number(b[key] || 0) - Number(a[key] || 0)) * ratio;
  return {
    ...a,
    speed: numeric("speed"),
    rpm: numeric("rpm"),
    throttle: numeric("throttle"),
    brake: numeric("brake"),
    n_gear: ratio < 0.5 ? a.n_gear : b.n_gear,
    drs: ratio < 0.5 ? a.drs : b.drs,
  };
}

function distanceTrace(samples) {
  if (!samples.length) return [];
  const firstTime = asTime(samples[0].date) ?? 0;
  let distance = 0;
  return samples.map((sample, index) => {
    const time = asTime(sample.date) ?? firstTime + index * 250;
    if (index) {
      const previous = samples[index - 1];
      const previousTime =
        asTime(previous.date) ?? firstTime + (index - 1) * 250;
      const dt = Math.max(0, Math.min(2, (time - previousTime) / 1000));
      distance +=
        (((Number(previous.speed) || 0) + (Number(sample.speed) || 0)) / 7.2) *
        dt;
    }
    return { ...sample, elapsed: time - firstTime, distance };
  });
}

function atDistance(trace, target) {
  if (!trace.length) return null;
  let low = 0;
  let high = trace.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (trace[middle].distance <= target) low = middle;
    else high = middle;
  }
  const a = trace[low];
  const b = trace[Math.min(high, trace.length - 1)];
  const ratio = Math.max(
    0,
    Math.min(
      1,
      (target - a.distance) / Math.max(0.001, b.distance - a.distance),
    ),
  );
  const mix = (key) =>
    Number(a[key] || 0) + (Number(b[key] || 0) - Number(a[key] || 0)) * ratio;
  return {
    speed: mix("speed"),
    throttle: mix("throttle"),
    brake: mix("brake"),
    elapsed: mix("elapsed"),
  };
}

export function buildGhostLap(samplesA, samplesB, count = 300) {
  const traceA = distanceTrace(samplesA);
  const traceB = distanceTrace(samplesB);
  const distanceA = traceA.at(-1)?.distance || 0;
  const distanceB = traceB.at(-1)?.distance || 0;
  if (!distanceA || !distanceB) return [];
  return Array.from({ length: count }, (_, index) => {
    const progress = count === 1 ? 0 : index / (count - 1);
    const a = atDistance(traceA, distanceA * progress);
    const b = atDistance(traceB, distanceB * progress);
    return { progress, a, b, deltaMs: a.elapsed - b.elapsed };
  });
}
