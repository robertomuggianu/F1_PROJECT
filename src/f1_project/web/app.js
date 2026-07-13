import {
  api,
  safe,
  aggregateSession,
  NoDataError,
  RateLimitError,
} from "./core/api-client.js";
import { endpointCatalog, state } from "./core/state.js";
import {
  buildGhostLap,
  buildUnifiedTimeline,
  nearestTimelineEvent,
  telemetryAt,
} from "./core/timeline.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (v) =>
  String(v ?? "—").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const fmtTime = (v) => {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "string" && !/^\d+(\.\d+)?$/.test(v)) return v;
  if (Array.isArray(v)) return v.map(fmtTime).join(" / ");
  const n = Number(v),
    m = Math.floor(n / 60),
    s = n % 60;
  return m ? `${m}:${s.toFixed(3).padStart(6, "0")}` : `${s.toFixed(3)}s`;
};
const driver = (n) =>
  state.driverMap.get(Number(n)) || {
    driver_number: n,
    full_name: `Pilota #${n}`,
    name_acronym: `#${n}`,
    team_name: "—",
    team_colour: "777777",
  };
const toast = (m) => {
  const el = $("#toast");
  el.textContent = m;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2600);
};

const SESSION_BASE_RESOURCES = [
  "drivers",
  "results",
  "laps",
  "weather",
  "control",
];
const VIEW_RESOURCES = {
  overview: [],
  timing: ["intervals", "stints"],
  battles: ["intervals", "stints"],
  strategy: ["pit", "stints", "intervals"],
  focus: ["intervals", "stints", "overtakes"],
  tv: ["intervals", "stints"],
  trackmap: ["intervals", "pit", "overtakes"],
};
const resourceInflight = new Map();

function mergeSessionPayload(payload) {
  const { _meta = {}, drivers, ...resources } = payload;
  if (Array.isArray(drivers)) {
    state.drivers = drivers;
    state.driverMap = new Map(
      drivers.map((item) => [Number(item.driver_number), item]),
    );
    state.loadedResources.add("drivers");
  }
  Object.entries(resources).forEach(([name, value]) => {
    if (!Array.isArray(value)) return;
    state.core[name] = value;
    state.loadedResources.add(name);
  });
  return _meta;
}

async function ensureSessionResources(
  resources,
  { live = false, force = false } = {},
) {
  if (!state.session) return {};
  const requested = [...new Set(resources)];
  const needed = force
    ? requested
    : requested.filter((name) => !state.loadedResources.has(name));
  const pending = [
    ...new Set(needed.map((name) => resourceInflight.get(name)).filter(Boolean)),
  ];
  const selected = needed.filter((name) => !resourceInflight.has(name));
  if (!selected.length) {
    if (pending.length) await Promise.all(pending);
    return {};
  }
  const sessionKey = Number(state.session.session_key);
  let groupedRequest;
  groupedRequest = aggregateSession(sessionKey, {
    live,
    resources: selected,
    allowEmpty: true,
  })
    .then((payload) => {
      if (Number(state.session?.session_key) !== sessionKey) return {};
      return mergeSessionPayload(payload);
    })
    .finally(() => {
      selected.forEach((name) => {
        if (resourceInflight.get(name) === groupedRequest)
          resourceInflight.delete(name);
      });
    });
  selected.forEach((name) => resourceInflight.set(name, groupedRequest));
  const results = await Promise.all([...pending, groupedRequest]);
  return results.at(-1) || {};
}

function init() {
  setupNav();
  setupYears();
  setupExplorer();
  setupActions();
  setupReplayStudioActions();
  tickClock();
  setInterval(tickClock, 1000);
  setInterval(() => {
    if ($("#trackmapView").classList.contains("active") && state.map.live)
      loadTrackMap(true);
  }, 10000);
  loadMeetings();
}
function setupNav() {
  $$(".nav-item[data-view]").forEach(
    (btn) =>
      (btn.onclick = async () => {
        const v = btn.dataset.view;
        $$(".nav-item").forEach((x) => x.classList.toggle("active", x === btn));
        $$(".view").forEach((x) => x.classList.remove("active"));
        $(`#${v}View`).classList.add("active");
        $(".sidebar").classList.remove("open");
        document.body.classList.toggle("tv-mode-active", v === "tv");
        stopTvMode();
        stopBattleTracker();
        stopRaceStory();
        stopDriverFocus();
        try {
          await ensureSessionResources(VIEW_RESOURCES[v] || []);
        } catch (error) {
          showResourceError(error);
        }
        if (!$(`#${v}View`).classList.contains("active")) return;
        if (v === "tv") startTvMode();
        if (v === "battles") startBattleTracker();
        if (v === "focus") startDriverFocus();
        if (v === "timing") renderTiming();
        if (v === "strategy") {
          renderKpis();
          renderStrategy();
          initStrategyLab();
        }
        if (v === "trackmap") loadTrackMap();
        if (v === "overview") renderAll();
      }),
  );
  $("#mobileMenu").onclick = () => $(".sidebar").classList.toggle("open");
}
function setupYears() {
  const s = $("#yearSelect"),
    mapYear = $("#mapYearSelect");
  for (let y = new Date().getFullYear(); y >= 2023; y--) {
    s.add(new Option(y, y));
    mapYear.add(new Option(y, y));
  }
  s.value = state.year;
  mapYear.value = state.year;
  s.onchange = () => {
    state.year = +s.value;
    mapYear.value = s.value;
    loadMeetings();
  };
  mapYear.onchange = () => {
    state.year = +mapYear.value;
    s.value = mapYear.value;
    loadMeetings();
  };
}
function setupActions() {
  $("#meetingSelect").onchange = () =>
    selectMeeting(+$("#meetingSelect").value);
  $("#sessionSelect").onchange = () =>
    selectSession(+$("#sessionSelect").value);
  $("#mapMeetingSelect").onchange = () => {
    $("#meetingSelect").value = $("#mapMeetingSelect").value;
    selectMeeting(+$("#mapMeetingSelect").value);
  };
  $("#mapSessionSelect").onchange = () => {
    $("#sessionSelect").value = $("#mapSessionSelect").value;
    selectSession(+$("#mapSessionSelect").value);
  };
  $("#refreshBtn").onclick = () => loadSessionData();
  $("#telemetryDriver").onchange = loadTelemetry;
  $("#compareDriverA").onchange = ensureDistinctComparison;
  $("#compareDriverB").onchange = ensureDistinctComparison;
  $("#compareRefresh").onclick = loadDriverComparison;
  $("#focusDriver").onchange = renderDriverFocus;
  $("#saveFocusDriver").onclick = saveFocusDriver;
  $("#savePredictions").onclick = savePredictions;
  $("#resetPredictions").onclick = resetPredictions;
  $("#radioDriver").onchange = renderTeamRadio;
  $("#reloadRadios").onclick = () => loadTeamRadio(true);
  $("#radioOpenReplay").onclick = openSelectedRadioReplay;
  $("#strategyPitLap").oninput = () => {
    $("#strategyPitLapValue").textContent =
      `GIRO ${$("#strategyPitLap").value}`;
  };
  $("#strategyDriver").onchange = simulateStrategy;
  $("#strategyCompound").onchange = simulateStrategy;
  $("#runStrategySimulation").onclick = simulateStrategy;
  $$(".story-filters button").forEach(
    (btn) =>
      (btn.onclick = () => {
        state.story.filter = btn.dataset.storyFilter;
        $$(".story-filters button").forEach((x) =>
          x.classList.toggle("active", x === btn),
        );
        renderRaceStory();
      }),
  );
  $("#mapDriver").onchange = () => {
    state.map.follow = $("#mapDriver").value;
    applyMapFocus();
  };
  $("#mapReset").onclick = () => {
    $("#mapDriver").value = "all";
    state.map.follow = "all";
    applyMapFocus();
  };
  $("#mapPlayPause").onclick = toggleMapReplay;
  $$(".replay-speeds button").forEach(
    (btn) => (btn.onclick = () => setMapReplaySpeed(Number(btn.dataset.speed))),
  );
  $("#mapSeek").oninput = previewMapSeek;
  $("#mapSeek").onchange = commitMapSeek;
  $("#battleThreshold").onchange = () => {
    state.battle.selected = null;
    renderBattleTracker();
  };
  $("#tvFullscreen").onclick = toggleTvFullscreen;
  $("#tvExit").onclick = exitTvMode;
  document.addEventListener("fullscreenchange", () => {
    $("#tvFullscreen").textContent = document.fullscreenElement
      ? "⊡ Esci da schermo intero"
      : "⛶ Schermo intero";
  });
  $("#settingsBtn").onclick = () => {
    $("#tokenInput").value = sessionStorage.getItem("openf1-token") || "";
    $("#settingsDialog").showModal();
  };
  $("#saveSettings").onclick = () => {
    const t = $("#tokenInput").value.trim();
    t
      ? sessionStorage.setItem("openf1-token", t)
      : sessionStorage.removeItem("openf1-token");
    toast("Impostazioni salvate");
    loadSessionData();
  };
}
function setupReplayStudioActions() {
  $("#mapDriver").addEventListener("change", () =>
    prepareReplayStudio(state.session?.session_key, true),
  );
  $("#addReplayBookmark").onclick = addReplayBookmark;
  $$(".timeline-filters button").forEach(
    (button) =>
      (button.onclick = () => {
        $$(".timeline-filters button").forEach((item) =>
          item.classList.toggle("active", item === button),
        );
        renderUnifiedTimeline(button.dataset.timelineFilter);
      }),
  );
  $("#unifiedTimeline").onclick = (event) => {
    const item = event.target.closest("[data-timeline-time]");
    if (item) seekReplayTo(Number(item.dataset.timelineTime));
  };
  $("#replayMoments").onclick = (event) => {
    const remove = event.target.closest("[data-remove-bookmark]");
    if (remove) {
      removeReplayBookmark(remove.dataset.removeBookmark);
      return;
    }
    const item = event.target.closest("[data-timeline-time]");
    if (item) seekReplayTo(Number(item.dataset.timelineTime));
  };
  $("#ghostSeek").oninput = () =>
    updateGhostReadout(Number($("#ghostSeek").value) / 1000);
}
function tickClock() {
  const clock = new Date().toISOString().slice(11, 19);
  $("#utcClock").textContent = clock + " UTC";
  if ($("#tvClock")) $("#tvClock").textContent = clock;
  if ($("#tvFooterTime"))
    $("#tvFooterTime").textContent =
      new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

async function loadMeetings() {
  setConnection("loading", "Sincronizzazione calendario");
  try {
    state.meetings = await api("meetings", { year: state.year });
    if (!state.meetings.length) throw new Error("Nessun meeting disponibile");
    const sel = $("#meetingSelect"),
      mapSel = $("#mapMeetingSelect"),
      now = Date.now(),
      options = state.meetings
        .map(
          (m) =>
            `<option value="${m.meeting_key}">${esc(m.country_name)} · ${esc(m.meeting_name)}</option>`,
        )
        .join(""),
      pastOptions = state.meetings
        .filter((m) => Date.parse(m.date_start) <= now)
        .map(
          (m) =>
            `<option value="${m.meeting_key}">${esc(m.country_name)} · ${esc(m.meeting_name)}</option>`,
        )
        .join("");
    sel.innerHTML = options;
    mapSel.innerHTML = pastOptions;
    $("#mapYearSelect").value = state.year;
    state.meeting =
      [...state.meetings]
        .reverse()
        .find((m) => new Date(m.date_start) <= now) || state.meetings[0];
    sel.value = state.meeting.meeting_key;
    mapSel.value = state.meeting.meeting_key;
    await selectMeeting(state.meeting.meeting_key);
    setConnection("ok", "API operativa");
  } catch (e) {
    setConnection("error", "Connessione non disponibile");
    showError(e);
  }
}
async function selectMeeting(key) {
  state.meeting = state.meetings.find((m) => m.meeting_key === key);
  if (!state.meeting) return;
  $("#meetingSelect").value = key;
  $("#mapMeetingSelect").value = key;
  state.sessions = await safe("sessions", { meeting_key: key });
  const sel = $("#sessionSelect"),
    mapSel = $("#mapSessionSelect"),
    now = Date.now(),
    options = state.sessions
      .map(
        (s) =>
          `<option value="${s.session_key}">${esc(s.session_name)}</option>`,
      )
      .join(""),
    pastOptions = state.sessions
      .filter((s) => {
        const end = Date.parse(s.date_end || "");
        return Number.isFinite(end)
          ? end <= now
          : Date.parse(s.date_start) < now - 14400000;
      })
      .map(
        (s) =>
          `<option value="${s.session_key}">${esc(s.session_name)}</option>`,
      )
      .join("");
  sel.innerHTML = options;
  mapSel.innerHTML = pastOptions;
  state.session =
    [...state.sessions].reverse().find((s) => new Date(s.date_start) <= now) ||
    state.sessions[0];
  if (state.session) {
    sel.value = state.session.session_key;
    mapSel.value = state.session.session_key;
    await selectSession(state.session.session_key);
  } else renderEvent();
}
async function selectSession(key) {
  state.session = state.sessions.find((s) => s.session_key === key);
  if (!state.session) return;
  $("#sessionSelect").value = key;
  $("#mapSessionSelect").value = key;
  state.map.replay.playing = false;
  state.map.replay.chunkId++;
  state.drivers = [];
  state.driverMap = new Map();
  state.core = {};
  state.loadedResources = new Set();
  resourceInflight.clear();
  renderEvent();
  await loadSessionData();
}
function renderEvent() {
  const m = state.meeting || {},
    s = state.session || {};
  $("#eventTitle").textContent = m.meeting_name || "Meeting non disponibile";
  $("#eventMeta").textContent = [
    m.circuit_short_name || m.location,
    m.country_name,
    s.session_name,
  ]
    .filter(Boolean)
    .join(" · ");
  $("#eventRound").textContent =
    `${m.year || state.year} • ${m.circuit_type || "FORMULA 1"}`;
  $("#sessionStatus").textContent = s.session_type
    ? `${s.session_type} • DATI SESSIONE`
    : "NESSUNA SESSIONE";
  $("#sessionTime").textContent = s.date_start
    ? new Date(s.date_start).toLocaleString("it-IT", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";
  const img = m.circuit_image;
  if (img)
    $("#circuitVisual").innerHTML =
      `<span>${esc(m.circuit_short_name || "TRACK MAP")}</span><br><img src="${esc(img)}" alt="Mappa circuito">`;
}

async function loadSessionData() {
  if (!state.session) return;
  const key = state.session.session_key;
  $("#refreshBtn").classList.add("spin");
  setConnection("loading", "Caricamento protetto OpenF1…");
  try {
    const payload = await aggregateSession(key, {
      live: mapSessionIsLive(),
      resources: SESSION_BASE_RESOURCES,
    });
    const _meta = mergeSessionPayload(payload);
    renderAll();
    setConnection(
      _meta.cache === "stale" ? "stale" : "ok",
      _meta.cache === "stale"
        ? "Cache di sicurezza · OpenF1 limitata"
        : "Dati OpenF1 sincronizzati",
    );
  } catch (e) {
    if (e instanceof RateLimitError) {
      setConnection("rate-limit", "Rate limit OpenF1");
      toast(
        e.retryAfter
          ? `Rate limit: riprova tra ${e.retryAfter}s`
          : "Rate limit OpenF1: riprova più tardi",
      );
    } else if (e instanceof NoDataError) {
      setConnection("empty", "Nessun dato disponibile");
      toast(e.message);
    } else {
      setConnection("error", "Errore nel recupero dati");
      showError(e);
    }
    return;
  } finally {
    $("#refreshBtn").classList.remove("spin");
  }
  const activeView = $(".view.active")?.id.replace(/View$/, "") || "overview";
  try {
    await ensureSessionResources(VIEW_RESOURCES[activeView] || []);
  } catch (error) {
    showResourceError(error);
  }
  if (activeView === "trackmap") loadTrackMap();
  if (activeView === "strategy") initStrategyLab();
  if (activeView === "battles") renderBattleTracker();
  if (activeView === "focus") renderDriverFocus();
  if (activeView === "tv") renderTvMode();
  if (activeView === "timing") renderTiming();
}
function renderAll() {
  renderStandings();
  renderKpis();
  renderWeather();
  renderRaceControl();
  renderTiming();
  renderStrategy();
  fillDriverPicker();
  if ($("#tvView").classList.contains("active")) renderTvMode();
  if ($("#battlesView").classList.contains("active")) renderBattleTracker();
  if ($("#focusView").classList.contains("active")) renderDriverFocus();
}
function renderStandings() {
  let rows = state.core.results;
  if (!rows?.length) {
    const latest = new Map();
    (state.core.intervals || []).forEach((x) => latest.set(x.driver_number, x));
    rows = [...latest.values()].map((x, i) => ({ ...x, position: i + 1 }));
  }
  rows = [...(rows || [])].sort(
    (a, b) => (a.position || 99) - (b.position || 99),
  );
  $("#standingsCount").textContent = `${rows.length} PILOTI`;
  $("#standingsBody").innerHTML = rows.length
    ? rows
        .map((r) => {
          const d = driver(r.driver_number),
            status = r.dsq ? "DSQ" : r.dns ? "DNS" : r.dnf ? "DNF" : "FINISH";
          return `<tr><td class="pos">${esc(r.position)}</td><td><div class="driver-cell"><span class="driver-number" style="--team:#${esc(d.team_colour)}">${esc(d.driver_number)}</span>${esc(d.full_name)}</div></td><td class="team-name">${esc(d.team_name)}</td><td>${esc(r.gap_to_leader === 0 ? "LEADER" : fmtTime(r.gap_to_leader ?? r.duration))}</td><td>${esc(r.number_of_laps)}</td><td><span class="status-chip ${status !== "FINISH" ? "dnf" : ""}">${status}</span></td></tr>`;
        })
        .join("")
    : '<tr><td colspan="6" class="empty">Risultati non disponibili per questa sessione</td></tr>';
}
function renderKpis() {
  const laps = state.core.laps || [],
    valid = laps.filter((l) => l.lap_duration);
  const fastest = valid.sort((a, b) => a.lap_duration - b.lap_duration)[0];
  $("#fastestLap").textContent = fastest ? fmtTime(fastest.lap_duration) : "—";
  $("#fastestDriver").textContent = fastest
    ? `${driver(fastest.driver_number).name_acronym} · Giro ${fastest.lap_number}`
    : "In attesa dei giri";
  const speedSamples = laps
    .flatMap((l) =>
      [
        ["i1_speed", l.i1_speed],
        ["i2_speed", l.i2_speed],
        ["st_speed", l.st_speed],
      ].map(([point, v]) => ({ point, v, n: l.driver_number })),
    )
    .filter((x) => x.v);
  const top = speedSamples.sort((a, b) => b.v - a.v)[0];
  $("#topSpeed").textContent = top ? `${Math.round(top.v)} km/h` : "—";
  $("#topSpeedDriver").textContent = top
    ? `${driver(top.n).name_acronym} · ${top.point.replace("_speed", "").toUpperCase()}`
    : "Speed trap";
  const pitLoaded = state.loadedResources.has("pit");
  $("#pitCount").textContent = pitLoaded ? (state.core.pit || []).length : "—";
  const best = [...(state.core.pit || [])]
    .filter((p) => p.stop_duration)
    .sort((a, b) => a.stop_duration - b.stop_duration)[0];
  $("#pitDetail").textContent = best
    ? `Best ${best.stop_duration.toFixed(2)}s · ${driver(best.driver_number).name_acronym}`
    : pitLoaded
      ? "Totale sessione"
      : "Disponibile in Strategia & Pit";
}
function renderWeather() {
  const w = [...(state.core.weather || [])].pop();
  if (!w) {
    ["#trackTemp", "#airTemp", "#humidity", "#wind", "#pressure"].forEach(
      (x) => ($(x).textContent = "—"),
    );
    return;
  }
  $("#trackTemp").textContent = `${Number(w.track_temperature).toFixed(1)}°`;
  $("#airTemp").textContent = `Aria ${Number(w.air_temperature).toFixed(1)}°C`;
  $("#humidity").textContent = `${w.humidity}%`;
  $("#wind").textContent = `${w.wind_speed} m/s`;
  $("#pressure").textContent = `${w.pressure} hPa`;
  $("#weatherMain").textContent = w.rainfall ? "Pioggia" : "Asciutto";
  $("#weatherDetail").textContent =
    `Pista ${Number(w.track_temperature).toFixed(1)}° · Aria ${Number(w.air_temperature).toFixed(1)}°`;
}
function renderRaceControl() {
  const data = [...(state.core.control || [])].reverse().slice(0, 7);
  $("#raceControlCount").textContent =
    `${(state.core.control || []).length} EVENTI`;
  $("#raceControlFeed").innerHTML = data.length
    ? data
        .map(
          (x) =>
            `<div class="feed-item"><time>${x.date ? new Date(x.date).toISOString().slice(11, 19) : "—"}</time><p><span class="flag">${esc(x.flag || x.category || "INFO")}</span><br>${esc(x.message)}</p></div>`,
        )
        .join("")
    : '<div class="empty">Nessun messaggio per questa sessione</div>';
}
function latestByDriver(data) {
  const m = new Map();
  data.forEach((x) => m.set(Number(x.driver_number), x));
  return m;
}
function renderTiming() {
  const ints = latestByDriver(state.core.intervals || []),
    laps = state.core.laps || [],
    last = latestByDriver(laps),
    best = new Map();
  laps
    .filter((x) => x.lap_duration)
    .forEach((x) => {
      const n = +x.driver_number;
      if (!best.has(n) || x.lap_duration < best.get(n).lap_duration)
        best.set(n, x);
    });
  const results = [...(state.core.results || [])].sort(
    (a, b) => a.position - b.position,
  );
  $("#timingBody").innerHTML = results.length
    ? results
        .map((r) => {
          const d = driver(r.driver_number),
            i = ints.get(+r.driver_number),
            l = last.get(+r.driver_number),
            b = best.get(+r.driver_number);
          return `<tr><td class="pos">${r.position}</td><td><div class="driver-cell"><span class="driver-number" style="--team:#${d.team_colour}">${d.driver_number}</span>${esc(d.full_name)}</div></td><td>${esc(i?.interval ?? "—")}</td><td>${esc(i?.gap_to_leader ?? r.gap_to_leader ?? "—")}</td><td>${fmtTime(l?.lap_duration)}</td><td>${fmtTime(b?.lap_duration)}</td></tr>`;
        })
        .join("")
    : '<tr><td colspan="6" class="empty">Timing non disponibile</td></tr>';
}
function renderStrategy() {
  const grouped = new Map();
  (state.core.stints || []).forEach((s) => {
    if (!grouped.has(+s.driver_number)) grouped.set(+s.driver_number, []);
    grouped.get(+s.driver_number).push(s);
  });
  const maxLap = Math.max(
    1,
    ...(state.core.stints || []).map((s) => s.lap_end || s.lap_start || 1),
  );
  $("#stintsTimeline").innerHTML = grouped.size
    ? [...grouped]
        .map(
          ([n, ss]) =>
            `<div class="stint-row"><div class="stint-driver">${esc(driver(n).name_acronym)} <small>${esc(driver(n).team_name)}</small></div><div class="stint-track">${ss.map((s) => `<span title="${s.compound}: giri ${s.lap_start}-${s.lap_end || "?"}" class="stint compound-${esc(s.compound || "UNKNOWN")}" style="width:${(100 * ((s.lap_end || maxLap) - s.lap_start + 1)) / maxLap}%">${esc((s.compound || "?")[0])}</span>`).join("")}</div></div>`,
        )
        .join("")
    : '<div class="empty">Dati stint non disponibili</div>';
  const pits = [...(state.core.pit || [])].sort(
    (a, b) => a.lap_number - b.lap_number,
  );
  $("#pitBody").innerHTML = pits.length
    ? pits
        .map(
          (p) =>
            `<tr><td>${esc(driver(p.driver_number).name_acronym)}</td><td>${esc(p.lap_number)}</td><td>${p.stop_duration ? `${p.stop_duration.toFixed(2)}s` : "—"}</td><td>${p.lane_duration ? `${p.lane_duration.toFixed(2)}s` : "—"}</td></tr>`,
        )
        .join("")
    : '<tr><td colspan="4" class="empty">Pit stop non disponibili</td></tr>';
}

function initStrategyLab() {
  if (!state.session) return;
  const currentLap = Math.max(
      1,
      ...(state.core.laps || []).map((x) => Number(x.lap_number) || 0),
    ),
    control = $("#strategyPitLap"),
    laneTimes = (state.core.pit || [])
      .map((x) => Number(x.lane_duration))
      .filter((x) => x > 5 && x < 60)
      .sort((a, b) => a - b),
    median = laneTimes.length
      ? laneTimes[Math.floor(laneTimes.length / 2)]
      : 22,
    newSession = state.strategy.sessionKey !== state.session.session_key,
    needsDefaults = newSession || control.dataset.ready !== "true";
  control.max = Math.max(currentLap, 1);
  if (needsDefaults) {
    control.value = Math.max(1, currentLap);
    $("#strategyPitLoss").value = median.toFixed(1);
    state.strategy.sessionKey = state.session.session_key;
    if (currentLap > 1) control.dataset.ready = "true";
  }
  $("#strategyPitLapValue").textContent = `GIRO ${control.value}`;
  simulateStrategy();
}

function recentDriverPace(number, count = 6) {
  return [...(state.core.laps || [])]
    .filter(
      (x) =>
        Number(x.driver_number) === Number(number) &&
        Number(x.lap_duration) > 20 &&
        !x.is_pit_out_lap,
    )
    .sort((a, b) => Number(a.lap_number) - Number(b.lap_number))
    .slice(-count);
}

function driverDegradation(number) {
  const laps = recentDriverPace(number, 12),
    diffs = [];
  for (let i = 1; i < laps.length; i++) {
    const diff =
      Number(laps[i].lap_duration) - Number(laps[i - 1].lap_duration);
    if (Math.abs(diff) < 0.8) diffs.push(diff);
  }
  if (!diffs.length) return 0;
  diffs.sort((a, b) => a - b);
  return Math.max(-0.3, Math.min(0.3, diffs[Math.floor(diffs.length / 2)]));
}

function simulateStrategy() {
  if (!state.session || !state.drivers.length) return;
  const number = Number($("#strategyDriver").value),
    selectedDriver = driver(number),
    pitLap = Number($("#strategyPitLap").value),
    compound = $("#strategyCompound").value,
    pitLoss = Math.max(5, Number($("#strategyPitLoss").value) || 22),
    latest = latestByDriver(state.core.intervals || []),
    ordered = [...latest]
      .map(([n, item]) => ({
        n: Number(n),
        gap: mapGapRank(item.gap_to_leader),
      }))
      .sort((a, b) => a.gap - b.gap);
  if (!ordered.length) {
    $("#strategyAssumption").textContent =
      "Intervalli non disponibili: impossibile stimare la posizione di rientro.";
    return;
  }
  const positions = new Map(ordered.map((x, i) => [x.n, i + 1])),
    selected = ordered.find((x) => x.n === number) || ordered[0],
    currentPosition = positions.get(selected.n) || 1,
    ahead = ordered[currentPosition - 2],
    stints = latestByDriver(state.core.stints || []),
    currentCompound = String(
      stints.get(number)?.compound || "MEDIUM",
    ).toUpperCase(),
    offsets = { SOFT: -0.65, MEDIUM: 0, HARD: 0.55, INTERMEDIATE: 2.5, WET: 5 },
    windows = { SOFT: 18, MEDIUM: 30, HARD: 45, INTERMEDIATE: 25, WET: 20 },
    degradation = driverDegradation(number),
    paceGain =
      (offsets[currentCompound] ?? 0) -
      (offsets[compound] ?? 0) +
      Math.max(0, degradation) * 2,
    projectedGap = selected.gap + pitLoss + Math.max(0, -paceGain) * 1.5,
    projectedPosition =
      1 + ordered.filter((x) => x.n !== number && x.gap < projectedGap).length,
    positionLoss = projectedPosition - currentPosition,
    aheadGap = ahead ? selected.gap - ahead.gap : null,
    undercutMargin = aheadGap !== null ? paceGain * 2 - aheadGap : null,
    window = windows[compound] || 25;
  $("#strategyRejoin").textContent = `P${projectedPosition}`;
  $("#strategyRejoinDelta").textContent =
    positionLoss > 0
      ? `Perde ${positionLoss} posizioni`
      : positionLoss < 0
        ? `Guadagna ${Math.abs(positionLoss)} posizioni`
        : "Mantiene la posizione";
  $("#strategyUndercut").textContent = ahead
    ? undercutMargin > 0
      ? "POSSIBILE"
      : "DIFFICILE"
    : "—";
  $("#strategyUndercutDetail").textContent = ahead
    ? `${driver(ahead.n).name_acronym} · margine ${Math.abs(undercutMargin).toFixed(2)}s`
    : "Nessun pilota davanti";
  $("#strategyPaceGain").textContent =
    `${paceGain >= 0 ? "+" : ""}${paceGain.toFixed(2)}s`;
  $("#strategyPaceDetail").textContent =
    paceGain >= 0
      ? "Vantaggio stimato per giro"
      : "Mescola inizialmente più lenta";
  $("#strategyTyreWindow").textContent = `${window} GIRI`;
  $("#strategyTyreDetail").textContent = `Fino al giro ${pitLap + window}`;
  $("#strategyCurrentPosition").textContent = `P${currentPosition}`;
  $("#strategyProjectedPosition").textContent = `P${projectedPosition}`;
  $("#strategyPositionBar").style.width =
    `${Math.min(100, (100 * projectedPosition) / Math.max(1, ordered.length))}%`;
  $("#strategyAssumption").textContent =
    `${selectedDriver.name_acronym}: perdita pit ${pitLoss.toFixed(1)}s, degrado recente ${degradation >= 0 ? "+" : ""}${degradation.toFixed(3)}s/giro, passaggio ${currentCompound} → ${compound}. Stima senza Safety Car.`;
}

function startDriverFocus() {
  stopDriverFocus();
  renderDriverFocus();
  if (mapSessionIsLive()) {
    state.focus.timer = setInterval(loadFocusRefresh, 12000);
    loadFocusRefresh();
  }
}

function stopDriverFocus() {
  if (state.focus.timer) {
    clearInterval(state.focus.timer);
    state.focus.timer = null;
  }
}

async function loadFocusRefresh() {
  if (
    state.focus.refreshing ||
    !state.session ||
    !$("#focusView").classList.contains("active")
  )
    return;
  state.focus.refreshing = true;
  try {
    await ensureSessionResources(["intervals", "laps"], {
      live: true,
      force: true,
    });
    state.focus.updated = Date.now();
    renderDriverFocus();
  } catch (error) {
    console.warn("Driver Focus refresh", error);
  } finally {
    state.focus.refreshing = false;
  }
}

function saveFocusDriver() {
  const value = $("#focusDriver").value;
  if (!value) return;
  localStorage.setItem("f1-focus-driver", value);
  sessionStorage.setItem("f1-focus-driver", value);
  toast(`${driver(value).name_acronym} salvato come pilota preferito`);
}

function renderDriverFocus() {
  if (!state.session || !state.drivers.length) return;
  const number =
      Number($("#focusDriver").value) || Number(state.drivers[0].driver_number),
    d = driver(number),
    colour =
      "#" +
      String(d.team_colour || "777777")
        .replace(/[^0-9a-f]/gi, "")
        .slice(0, 6),
    laps = [...(state.core.laps || [])]
      .filter(
        (x) =>
          Number(x.driver_number) === number && Number(x.lap_duration) > 20,
      )
      .sort((a, b) => Number(a.lap_number) - Number(b.lap_number)),
    last = laps.at(-1),
    best = [...laps].sort(
      (a, b) => Number(a.lap_duration) - Number(b.lap_duration),
    )[0],
    latestIntervals = latestByDriver(state.core.intervals || []),
    interval = latestIntervals.get(number),
    stint = latestByDriver(state.core.stints || []).get(number),
    currentLap = Math.max(
      0,
      ...(state.core.laps || []).map((x) => Number(x.lap_number) || 0),
    ),
    age = stint
      ? currentLap -
        Number(stint.lap_start || currentLap) +
        1 +
        Number(stint.tyre_age_at_start || 0)
      : null,
    degradation = driverDegradation(number);
  findMapBattles(Infinity);
  const position = state.map.positions.get(number) || "—";
  $("#focusView").style.setProperty("--focus-team", colour);
  $("#focusNumber").textContent = d.driver_number;
  $("#focusTeam").textContent = d.team_name || "TEAM";
  $("#focusName").textContent = d.full_name;
  $("#focusAcronym").textContent = d.name_acronym;
  $("#focusPosition").textContent = position === "—" ? "—" : `P${position}`;
  $("#focusPositionStatus").textContent =
    position === 1 ? "Leader della sessione" : "Posizione attuale";
  $("#focusGap").textContent =
    position === 1 ? "LEADER" : esc(interval?.gap_to_leader ?? "—");
  $("#focusInterval").textContent =
    interval?.interval !== null && interval?.interval !== undefined
      ? `Intervallo ${interval.interval}`
      : "Intervallo non disponibile";
  $("#focusLastLap").textContent = fmtTime(last?.lap_duration);
  $("#focusLastLapNumber").textContent = last
    ? `Giro ${last.lap_number}`
    : "Cronologia";
  $("#focusBestLap").textContent = fmtTime(best?.lap_duration);
  $("#focusBestLapNumber").textContent = best
    ? `Giro ${best.lap_number}`
    : "Performance";
  $("#focusTyre").textContent = stint?.compound || "—";
  $("#focusTyreAge").textContent =
    age !== null ? `${age} giri sulla gomma` : "Stint non disponibile";
  $("#focusDegradation").textContent =
    `${degradation >= 0 ? "+" : ""}${degradation.toFixed(3)}s`;
  $("#focusLapCount").textContent = `${laps.length} GIRI`;
  drawFocusLapChart(laps.slice(-35));
  renderFocusRivals(number, position, latestIntervals);
  renderFocusEvents(number);
}

function drawFocusLapChart(laps) {
  if (laps.length < 2) {
    $("#focusLapChart").innerHTML =
      '<text x="50%" y="50%" fill="#666" text-anchor="middle">Tempi sul giro non disponibili</text>';
    return;
  }
  const values = laps.map((x) => Number(x.lap_duration)),
    min = Math.min(...values),
    max = Math.max(min + 0.1, ...values.filter((x) => x < min + 8)),
    range = max - min,
    points = laps
      .map(
        (x, i) =>
          `${((i / (laps.length - 1)) * 1000).toFixed(1)},${(18 + ((Math.min(max, Number(x.lap_duration)) - min) / range) * 230).toFixed(1)}`,
      )
      .join(" "),
    bestY = 18;
  $("#focusLapChart").innerHTML =
    `<defs><linearGradient id="focusArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--focus-team)" stop-opacity=".28"/><stop offset="1" stop-color="var(--focus-team)" stop-opacity="0"/></linearGradient></defs>${[20, 75, 130, 185, 240].map((y) => `<line class="focus-chart-grid" x1="0" y1="${y}" x2="1000" y2="${y}"/>`).join("")}<line class="focus-chart-best" x1="0" y1="${bestY}" x2="1000" y2="${bestY}"/><polygon class="focus-chart-area" points="0,260 ${points} 1000,260"/><polyline class="focus-chart-line" points="${points}"/>`;
}

function renderFocusRivals(number, position, intervals) {
  const byPosition = new Map(
      [...state.map.positions].map(([n, p]) => [Number(p), Number(n)]),
    ),
    items = [];
  if (Number(position) > 1) {
    const n = byPosition.get(Number(position) - 1),
      d = driver(n);
    items.push({
      label: "DAVANTI",
      d,
      gap: intervals.get(number)?.interval ?? "—",
    });
  }
  const behindNumber = byPosition.get(Number(position) + 1);
  if (behindNumber) {
    const d = driver(behindNumber);
    items.push({
      label: "DIETRO",
      d,
      gap: intervals.get(behindNumber)?.interval ?? "—",
    });
  }
  $("#focusRivals").innerHTML = items.length
    ? items
        .map(
          (x) =>
            `<div class="focus-rival"><span>${x.label}</span><div><b>${esc(x.d.name_acronym)}</b><small>${esc(x.d.team_name)}</small></div><strong>${esc(x.gap)}</strong></div>`,
        )
        .join("")
    : '<div class="empty">Nessun avversario vicino</div>';
}

function renderFocusEvents(number) {
  const events = [];
  (state.core.control || [])
    .filter(
      (x) =>
        Number(x.driver_number) === number ||
        new RegExp(`CAR\\s+${number}\\b`, "i").test(x.message || ""),
    )
    .forEach((x, i) =>
      events.push({
        date: Date.parse(x.date || ""),
        type: x.flag || x.category || "RACE CONTROL",
        text: x.message || x.category,
        id: `c${i}`,
      }),
    );
  (state.core.overtakes || [])
    .filter(
      (x) =>
        Number(x.overtaking_driver_number) === number ||
        Number(x.overtaken_driver_number) === number,
    )
    .forEach((x, i) => {
      const attacking = Number(x.overtaking_driver_number) === number,
        other = driver(
          attacking ? x.overtaken_driver_number : x.overtaking_driver_number,
        );
      events.push({
        date: Date.parse(x.date || ""),
        type: attacking ? "SORPASSO" : "POSIZIONE PERSA",
        text: attacking
          ? `Supera ${other.name_acronym}`
          : `Superato da ${other.name_acronym}`,
        id: `o${i}`,
      });
    });
  (state.core.pit || [])
    .filter((x) => Number(x.driver_number) === number)
    .forEach((x, i) =>
      events.push({
        date: Date.parse(x.date || ""),
        type: "PIT STOP",
        text: `Giro ${x.lap_number}${x.stop_duration ? ` · ${Number(x.stop_duration).toFixed(2)}s` : ""}`,
        id: `p${i}`,
      }),
    );
  events.sort((a, b) => b.date - a.date);
  $("#focusEventCount").textContent = `${events.length} EVENTI`;
  $("#focusEvents").innerHTML = events.length
    ? events
        .slice(0, 30)
        .map(
          (x) =>
            `<div class="focus-event"><div><b>${esc(x.type)}</b><time>${Number.isFinite(x.date) ? new Date(x.date).toISOString().slice(11, 19) : "—"}</time></div><p>${esc(x.text)}</p></div>`,
        )
        .join("")
    : '<div class="empty">Nessun evento per questo pilota</div>';
}

function predictionStorageKey() {
  return `f1-prediction-${state.session?.session_key || "none"}`;
}

function readPrediction() {
  try {
    return JSON.parse(localStorage.getItem(predictionStorageKey()) || "null");
  } catch {
    return null;
  }
}

function initPredictionGame() {
  if (!state.session) return;
  const key = predictionStorageKey(),
    saved = readPrediction();
  $("#predictionEvent").textContent =
    state.meeting?.meeting_name || "GRAN PREMIO";
  $("#predictionSession").textContent =
    state.session.session_name || "SESSIONE";
  if (state.prediction.loadedKey !== key) {
    state.prediction.loadedKey = key;
    if (saved) applyPrediction(saved);
  }
  renderPredictionScore(saved);
}

function applyPrediction(p) {
  [
    ["predictionP1", "p1"],
    ["predictionP2", "p2"],
    ["predictionP3", "p3"],
    ["predictionFastest", "fastest"],
    ["predictionDnf", "dnf"],
    ["predictionGainer", "gainer"],
  ].forEach(([id, key]) => {
    if (state.driverMap.has(Number(p[key]))) $(`#${id}`).value = String(p[key]);
  });
  $("#predictionSafetyCars").value = Number(p.safetyCars) || 0;
}

function collectPrediction() {
  return {
    p1: $("#predictionP1").value,
    p2: $("#predictionP2").value,
    p3: $("#predictionP3").value,
    fastest: $("#predictionFastest").value,
    dnf: $("#predictionDnf").value,
    gainer: $("#predictionGainer").value,
    safetyCars: Number($("#predictionSafetyCars").value) || 0,
    savedAt: new Date().toISOString(),
  };
}

function savePredictions() {
  const prediction = collectPrediction(),
    podium = [prediction.p1, prediction.p2, prediction.p3];
  if (new Set(podium).size < 3)
    return toast("Scegli tre piloti diversi per il podio");
  localStorage.setItem(predictionStorageKey(), JSON.stringify(prediction));
  state.prediction.loadedKey = predictionStorageKey();
  renderPredictionScore(prediction);
  toast("Pronostici salvati");
}

function resetPredictions() {
  localStorage.removeItem(predictionStorageKey());
  state.prediction.loadedKey = null;
  const numbers = state.drivers.map((d) => String(d.driver_number));
  $("#predictionP1").value = numbers[0] || "";
  $("#predictionP2").value = numbers[1] || "";
  $("#predictionP3").value = numbers[2] || "";
  $("#predictionSafetyCars").value = 1;
  renderPredictionScore(null);
  toast("Pronostici azzerati");
}

function actualPredictionResults() {
  const results = [...(state.core.results || [])]
      .filter((x) => Number(x.position) > 0)
      .sort((a, b) => Number(a.position) - Number(b.position)),
    podium = results.slice(0, 3).map((x) => String(x.driver_number)),
    fastest = String(fastestMapLap()?.driver_number || ""),
    retirementControl = [...(state.core.control || [])]
      .filter(
        (x) =>
          Number(x.driver_number) &&
          /RETIRED|STOPPED|OUT OF THE RACE/i.test(x.message || ""),
      )
      .sort((a, b) => Date.parse(a.date) - Date.parse(b.date)),
    dnf = String(
      retirementControl[0]?.driver_number ||
        results.find((x) => x.dnf)?.driver_number ||
        "",
    ),
    grid = new Map(
      (state.core.grid || []).map((x) => [
        Number(x.driver_number),
        Number(x.position),
      ]),
    ),
    gains = results
      .map((x) => ({
        number: String(x.driver_number),
        gain:
          (grid.get(Number(x.driver_number)) || Number(x.position)) -
          Number(x.position),
      }))
      .sort((a, b) => b.gain - a.gain),
    gainer = gains[0]?.number || "",
    safetyCars = (state.core.control || []).filter((x) =>
      /SAFETY CAR DEPLOYED/i.test(x.message || ""),
    ).length;
  return { podium, fastest, dnf, gainer, safetyCars };
}

function renderPredictionScore(prediction) {
  const complete =
    Date.parse(state.session?.date_end || "") < Date.now() &&
    (state.core.results || []).length > 0;
  $("#predictionLockState").textContent = complete
    ? "SESSIONE CONCLUSA · SCORE ATTIVO"
    : "PRONOSTICI LOCALI";
  if (!prediction) {
    $("#predictionScore").textContent = "—";
    $("#predictionScoreStatus").textContent = "IN ATTESA";
    $("#predictionVerdict").textContent =
      "Salva un pronostico per questa sessione.";
    $("#predictionBreakdown").innerHTML =
      '<div class="empty">Nessun punteggio disponibile</div>';
    return;
  }
  if (!complete) {
    $("#predictionScore").textContent = "—";
    $("#predictionScoreStatus").textContent = "SALVATO";
    $("#predictionVerdict").textContent =
      "Il punteggio verrà calcolato al termine della sessione.";
    $("#predictionBreakdown").innerHTML =
      '<div class="empty">Pronostico registrato · risultati in attesa</div>';
    return;
  }
  const actual = actualPredictionResults(),
    rows = [],
    predictedPodium = [prediction.p1, prediction.p2, prediction.p3];
  let score = 0;
  predictedPodium.forEach((pick, i) => {
    const exact = actual.podium[i] === pick,
      onPodium = actual.podium.includes(pick),
      points = exact ? 10 : onPodium ? 3 : 0;
    score += points;
    rows.push({
      label: `P${i + 1} · ${driver(pick).name_acronym}`,
      points,
      correct: points > 0,
    });
  });
  [
    ["Giro veloce", "fastest", 8],
    ["Primo ritirato", "dnf", 7],
    ["Maggior rimonta", "gainer", 7],
    ["Safety Car", "safetyCars", 6],
  ].forEach(([label, key, value]) => {
    const correct = String(prediction[key]) === String(actual[key]),
      points = correct ? value : 0;
    score += points;
    rows.push({ label, points, correct });
  });
  $("#predictionScore").textContent = score;
  $("#predictionScoreStatus").textContent = "CALCOLATO";
  $("#predictionVerdict").textContent =
    score >= 45
      ? "Pronostico da campione del mondo!"
      : score >= 28
        ? "Ottima lettura della gara."
        : score >= 12
          ? "Buona intuizione, si può migliorare."
          : "Weekend imprevedibile: riprova al prossimo GP.";
  $("#predictionBreakdown").innerHTML = rows
    .map(
      (x) =>
        `<div class="prediction-result-row ${x.correct ? "correct" : "wrong"}"><span>${esc(x.label)}</span><b>${x.points ? `+${x.points}` : "0"} PT</b></div>`,
    )
    .join("");
}

async function loadTeamRadio(force = false) {
  if (!state.session || state.radio.loading) return;
  const key = state.session.session_key;
  if (!force && state.radio.sessionKey === key && state.radio.data.length)
    return renderTeamRadio();
  state.radio.loading = true;
  $("#radioList").innerHTML =
    '<div class="empty">Caricamento Team Radio…</div>';
  const data = await safe("team_radio", { session_key: key });
  state.radio.sessionKey = key;
  state.radio.data = [...data]
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
    .map((x, index) => ({ ...x, _index: index }));
  state.radio.selected = null;
  state.radio.loading = false;
  renderTeamRadio();
}

function radioLapFor(item) {
  const time = Date.parse(item.date || "");
  return [...(state.core.laps || [])]
    .filter(
      (x) =>
        Number(x.driver_number) === Number(item.driver_number) &&
        Date.parse(x.date_start || "") <= time,
    )
    .sort((a, b) => Date.parse(a.date_start) - Date.parse(b.date_start))
    .at(-1);
}

function radioControlContext(item) {
  const time = Date.parse(item.date || ""),
    items = (state.core.control || [])
      .map((x) => ({
        ...x,
        distance: Math.abs(Date.parse(x.date || "") - time),
      }))
      .filter((x) => x.distance <= 60000)
      .sort((a, b) => a.distance - b.distance);
  return items[0];
}

function renderTeamRadio() {
  const filter = $("#radioDriver").value,
    data =
      filter === "all"
        ? state.radio.data
        : state.radio.data.filter(
            (x) => Number(x.driver_number) === Number(filter),
          ),
    start = Date.parse(state.session?.date_start || ""),
    end = Date.parse(state.session?.date_end || "");
  $("#radioCount").textContent = `${data.length} RADIO`;
  $("#radioTotal").textContent = state.radio.data.length;
  $("#radioDriversCount").textContent = new Set(
    state.radio.data.map((x) => Number(x.driver_number)),
  ).size;
  $("#radioLatest").textContent = state.radio.data.length
    ? new Date(state.radio.data.at(-1).date).toISOString().slice(11, 19)
    : "—";
  $("#radioSessionName").textContent = state.session?.session_name || "—";
  $("#radioSessionStart").textContent = Number.isFinite(start)
    ? `INIZIO ${new Date(start).toISOString().slice(11, 19)}`
    : "INIZIO —";
  $("#radioSessionEnd").textContent = Number.isFinite(end)
    ? `FINE ${new Date(end).toISOString().slice(11, 19)}`
    : "FINE —";
  $("#radioList").innerHTML = data.length
    ? data
        .map((x) => {
          const d = driver(x.driver_number),
            lap = radioLapFor(x);
          return `<button class="radio-item ${state.radio.selected === x._index ? "active" : ""}" data-radio-index="${x._index}"><time>${new Date(x.date).toISOString().slice(11, 19)}</time><span class="radio-item-play">▶</span><span class="radio-item-driver"><b>${esc(d.name_acronym)}</b><small>${esc(d.team_name)}</small></span><span class="radio-item-context"><b>${lap ? `GIRO ${lap.lap_number}` : "SESSIONE"}</b><small>${esc(state.session?.session_name || "")}</small></span></button>`;
        })
        .join("")
    : '<div class="empty">Nessuna comunicazione per il filtro selezionato</div>';
  $$(".radio-item").forEach(
    (button) =>
      (button.onclick = () =>
        selectTeamRadio(Number(button.dataset.radioIndex), true)),
  );
}

function selectTeamRadio(index, play = false) {
  const item = state.radio.data[index];
  if (!item) return;
  state.radio.selected = index;
  const d = driver(item.driver_number),
    lap = radioLapFor(item),
    control = radioControlContext(item),
    time = Date.parse(item.date || ""),
    start = Date.parse(state.session?.date_start || ""),
    end = Date.parse(state.session?.date_end || ""),
    progress =
      Number.isFinite(start) && Number.isFinite(end)
        ? (100 * (time - start)) / (end - start)
        : 0,
    audio = $("#radioAudio");
  $("#radioView").style.setProperty(
    "--radio-team",
    "#" +
      String(d.team_colour || "777777")
        .replace(/[^0-9a-f]/gi, "")
        .slice(0, 6),
  );
  $("#radioPlayerNumber").textContent = d.driver_number;
  $("#radioPlayerTeam").textContent = d.team_name;
  $("#radioPlayerName").textContent = d.full_name;
  $("#radioPlayerContext").textContent =
    `${new Date(item.date).toISOString().slice(11, 19)} UTC${lap ? ` · Giro ${lap.lap_number}` : ""}`;
  audio.src = item.recording_url || "";
  audio.load();
  if (play && item.recording_url)
    audio.play().catch(() => toast("Riproduzione audio non disponibile"));
  $("#radioOpenReplay").disabled = false;
  $("#radioTimelineProgress").style.width =
    `${Math.max(0, Math.min(100, progress))}%`;
  $("#radioContext").innerHTML =
    `<div class="radio-context-row"><span>MOMENTO SESSIONE</span><b>${replayTimeLabel(time - start)} dall'inizio</b></div><div class="radio-context-row"><span>GIRO</span><b>${lap?.lap_number || "—"}</b></div><div class="radio-context-row"><span>RACE CONTROL VICINO</span><b>${esc(control?.message || "Nessun evento entro 60 secondi")}</b></div>`;
  renderTeamRadio();
}

function openSelectedRadioReplay() {
  const item = state.radio.data[state.radio.selected];
  if (!item) return;
  state.radio.pendingReplayTime = Date.parse(item.date || "");
  const nav = $('.nav-item[data-view="trackmap"]');
  if (nav) nav.click();
}
function fillDriverPicker() {
  const options = state.drivers
      .map(
        (d) =>
          `<option value="${d.driver_number}">${esc(d.name_acronym)} · ${esc(d.full_name)}</option>`,
      )
      .join(""),
    s = $("#telemetryDriver"),
    old = s.value;
  s.innerHTML = options;
  if (old && state.driverMap.has(+old)) s.value = old;
  const map = $("#mapDriver"),
    mapOld = map.value;
  map.innerHTML = '<option value="all">Tutta la griglia</option>' + options;
  if (mapOld === "all" || state.driverMap.has(+mapOld)) map.value = mapOld;
  state.map.follow = map.value || "all";
  const a = $("#compareDriverA"),
    b = $("#compareDriverB"),
    oldA = a.value,
    oldB = b.value;
  a.innerHTML = options;
  b.innerHTML = options;
  a.value = state.driverMap.has(+oldA)
    ? oldA
    : String(state.drivers[0]?.driver_number || "");
  b.value =
    state.driverMap.has(+oldB) && oldB !== a.value
      ? oldB
      : String(
          state.drivers.find((d) => String(d.driver_number) !== a.value)
            ?.driver_number || "",
        );
  const strategy = $("#strategyDriver"),
    oldStrategy = strategy.value;
  strategy.innerHTML = options;
  strategy.value = state.driverMap.has(+oldStrategy)
    ? oldStrategy
    : String(state.drivers[0]?.driver_number || "");
  const focus = $("#focusDriver"),
    oldFocus = focus.value,
    saved =
      sessionStorage.getItem("f1-focus-driver") ||
      localStorage.getItem("f1-focus-driver");
  focus.innerHTML = options;
  focus.value = state.driverMap.has(+oldFocus)
    ? oldFocus
    : state.driverMap.has(+saved)
      ? saved
      : String(state.drivers[0]?.driver_number || "");
  const radio = $("#radioDriver"),
    oldRadio = radio.value;
  radio.innerHTML = '<option value="all">Tutti i piloti</option>' + options;
  radio.value =
    oldRadio === "all" || state.driverMap.has(+oldRadio) ? oldRadio : "all";
  [
    "predictionP1",
    "predictionP2",
    "predictionP3",
    "predictionFastest",
    "predictionDnf",
    "predictionGainer",
  ].forEach((id, index) => {
    const select = $(`#${id}`),
      previous = select.value;
    select.innerHTML = options;
    select.value = state.driverMap.has(+previous)
      ? previous
      : String(
          state.drivers[Math.min(index, state.drivers.length - 1)]
            ?.driver_number || "",
        );
  });
}

function startTvMode() {
  stopTvMode();
  renderTvMode();
  if (mapSessionIsLive()) {
    state.tv.timer = setInterval(loadTvRefresh, 15000);
    loadTvRefresh();
  }
}

function stopTvMode() {
  if (state.tv.timer) {
    clearInterval(state.tv.timer);
    state.tv.timer = null;
  }
}

async function loadTvRefresh() {
  if (
    state.tv.refreshing ||
    !state.session ||
    !$("#tvView").classList.contains("active")
  )
    return;
  state.tv.refreshing = true;
  try {
    await ensureSessionResources(["intervals", "laps", "weather", "control"], {
      live: true,
      force: true,
    });
    state.tv.updated = Date.now();
    renderTvMode();
  } catch (error) {
    console.warn("Modalità TV refresh", error);
  } finally {
    state.tv.refreshing = false;
  }
}

function tvStandingsRows() {
  const battles = findMapBattles(Infinity),
    battleDrivers = new Set(battles.flatMap((b) => [b.ahead, b.behind])),
    intervals = latestByDriver(state.core.intervals || []),
    lastLaps = latestByDriver(state.core.laps || []),
    stints = latestByDriver(state.core.stints || []),
    positions = state.map.positions;
  let numbers = [...positions].sort((a, b) => a[1] - b[1]).map(([n]) => n);
  if (!numbers.length)
    numbers = state.drivers.map((d) => Number(d.driver_number));
  const rows = numbers.map((n, index) => {
    const d = driver(n),
      i = intervals.get(n),
      lap = lastLaps.get(n),
      stint = stints.get(n),
      position = positions.get(n) || index + 1,
      compound = String(stint?.compound || "—").toUpperCase(),
      gap =
        position === 1 ? "LEADER" : (i?.interval ?? i?.gap_to_leader ?? "—");
    return {
      n,
      d,
      position,
      compound,
      gap,
      lastLap: lap?.lap_duration,
      battle: battleDrivers.has(n),
    };
  });
  return { rows, battles };
}

function renderTvMode() {
  if (!state.session) return;
  const m = state.meeting || {},
    s = state.session || {},
    live = mapSessionIsLive(),
    { rows, battles } = tvStandingsRows(),
    latestWeather = [...(state.core.weather || [])].pop(),
    maxLap = Math.max(
      0,
      ...(state.core.laps || []).map((l) => Number(l.lap_number) || 0),
    ),
    leader = rows[0]?.d;
  $("#tvEventRound").textContent =
    `${m.year || state.year} · ${m.country_name || "FORMULA 1"}`;
  $("#tvEventTitle").textContent = m.meeting_name || "Evento Formula 1";
  $("#tvEventMeta").textContent = [
    m.circuit_short_name || m.location,
    s.session_name,
  ]
    .filter(Boolean)
    .join(" · ");
  $("#tvLiveLabel").textContent = live ? "DATA LIVE" : "SESSION DATA";
  $("#tvUpdated").textContent =
    `UPDATE ${new Date(state.tv.updated || Date.now()).toISOString().slice(11, 19)} UTC`;
  $("#tvLap").textContent = maxLap || "—";
  $("#tvSessionState").textContent = live
    ? "Sessione in corso"
    : s.session_name || "Sessione";
  $("#tvLeader").textContent = leader?.name_acronym || "—";
  $("#tvLeaderTeam").textContent = leader?.team_name || "Classifica";
  $("#tvWeather").textContent = latestWeather
    ? latestWeather.rainfall
      ? "PIOGGIA"
      : `${Number(latestWeather.track_temperature).toFixed(1)}°`
    : "—";
  $("#tvWeatherDetail").textContent = latestWeather
    ? `Pista · Aria ${Number(latestWeather.air_temperature).toFixed(1)}°C`
    : "Condizioni pista";
  $("#tvDriverCount").textContent = `${rows.length} PILOTI`;
  $("#tvStandings").style.setProperty("--tv-rows", Math.max(20, rows.length));
  $("#tvStandings").innerHTML = rows.length
    ? rows
        .map((r) => {
          const colour =
              String(r.d.team_colour || "777777")
                .replace(/[^0-9a-f]/gi, "")
                .slice(0, 6) || "777777",
            tyreClass = r.compound.toLowerCase();
          return `<div class="tv-standings-row ${r.battle ? "battle" : ""}"><span class="tv-position">${r.position}</span><div class="tv-driver-cell"><i class="tv-driver-colour" style="--team:#${colour}"></i><div>${esc(r.d.name_acronym)}<small>${esc(r.d.team_name)}</small></div></div><span class="tv-tyre ${esc(tyreClass)}"><i></i>${esc(r.compound[0] || "—")}</span><span class="tv-gap">${esc(r.gap)}</span><span class="tv-lap-time">${fmtTime(r.lastLap)}</span></div>`;
        })
        .join("")
    : '<div class="tv-empty">Dati classifica non disponibili</div>';
  renderTvBattles(battles);
  renderTvControl();
  state.tv.updated = state.tv.updated || Date.now();
}

function renderTvBattles(battles) {
  $("#tvBattleCount").textContent = `${battles.length} DUELLI`;
  const main = battles[0];
  if (main) {
    const a = driver(main.ahead),
      b = driver(main.behind);
    $("#tvMainBattle").innerHTML =
      `<div class="tv-battle-pair"><div class="tv-battle-driver"><strong>${esc(a.name_acronym)}</strong><span>${esc(a.team_name)}</span></div><div class="tv-battle-gap"><strong>${main.gap.toFixed(3)}s</strong><small>DRS RANGE</small></div><div class="tv-battle-driver"><strong>${esc(b.name_acronym)}</strong><span>${esc(b.team_name)}</span></div></div>`;
  } else
    $("#tvMainBattle").innerHTML =
      '<div class="tv-empty">Nessuna battaglia sotto 1,2 secondi</div>';
  $("#tvBattleQueue").innerHTML = battles
    .slice(1, 5)
    .map(
      (b) =>
        `<div class="tv-battle-mini"><span>${esc(driver(b.ahead).name_acronym)} ↔ ${esc(driver(b.behind).name_acronym)}</span><b>${b.gap.toFixed(3)}s</b></div>`,
    )
    .join("");
}

function renderTvControl() {
  const items = [...(state.core.control || [])].reverse().slice(0, 5);
  $("#tvControlCount").textContent =
    `${(state.core.control || []).length} EVENTI`;
  $("#tvControlFeed").innerHTML = items.length
    ? items
        .map((x) => {
          const text = [x.flag, x.category, x.message]
              .filter(Boolean)
              .join(" "),
            red = /RED/i.test(text);
          return `<div class="tv-control-item ${red ? "red" : ""}"><time>${x.date ? new Date(x.date).toISOString().slice(11, 19) : "—"}</time><b>${esc(x.flag || x.category || "INFO")}</b><p>${esc(x.message || x.category)}</p></div>`;
        })
        .join("")
    : '<div class="tv-empty">Pista libera · nessuna comunicazione</div>';
}

async function toggleTvFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch (e) {
    toast("Schermo intero non disponibile in questo browser");
  }
}

async function exitTvMode() {
  if (document.fullscreenElement) await document.exitFullscreen();
  const overview = $('.nav-item[data-view="overview"]');
  if (overview) overview.click();
}

function startBattleTracker() {
  stopBattleTracker();
  renderBattleTracker();
  if (mapSessionIsLive()) {
    state.battle.timer = setInterval(loadBattleRefresh, 10000);
    loadBattleRefresh();
  }
}

function stopBattleTracker() {
  if (state.battle.timer) {
    clearInterval(state.battle.timer);
    state.battle.timer = null;
  }
}

async function loadBattleRefresh() {
  if (
    state.battle.refreshing ||
    !state.session ||
    !$("#battlesView").classList.contains("active")
  )
    return;
  state.battle.refreshing = true;
  $("#battleUpdateState").textContent = "AGGIORNAMENTO…";
  try {
    await ensureSessionResources(["intervals", "laps"], {
      live: true,
      force: true,
    });
    state.battle.updated = Date.now();
    renderBattleTracker();
  } catch (error) {
    console.warn("Battle Tracker refresh", error);
  } finally {
    state.battle.refreshing = false;
  }
}

function battleGapValue(value) {
  const n = parseFloat(String(value ?? "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

function robustBattleRate(history) {
  const window = history.slice(-30),
    rates = [];
  for (let i = 1; i < window.length; i++) {
    const dt = (window[i].time - window[i - 1].time) / 1000,
      diff = window[i].gap - window[i - 1].gap;
    if (dt > 0.1 && dt < 30 && Math.abs(diff) < 0.45) rates.push(diff / dt);
  }
  if (!rates.length) return 0;
  rates.sort((a, b) => a - b);
  return rates[Math.floor(rates.length / 2)];
}

function buildBattleTrackerData() {
  const threshold = Number($("#battleThreshold").value) || 1.2,
    latest = latestByDriver(state.core.intervals || []),
    ordered = [...latest]
      .map(([n, item]) => ({ n, rank: mapGapRank(item.gap_to_leader) }))
      .sort((a, b) => a.rank - b.rank),
    positionByDriver = new Map(ordered.map((x, i) => [Number(x.n), i + 1])),
    driverByPosition = new Map(ordered.map((x, i) => [i + 1, Number(x.n)])),
    stints = latestByDriver(state.core.stints || []),
    lastLaps = latestByDriver(state.core.laps || []),
    fastLap = fastestMapLap(),
    lapEstimate = Number(fastLap?.lap_duration) || 90,
    battles = [];
  latest.forEach((item, n) => {
    const gap = battleGapValue(item.interval),
      position = positionByDriver.get(Number(n));
    if (
      gap === null ||
      gap <= 0 ||
      gap > threshold ||
      !position ||
      position <= 1
    )
      return;
    const ahead = driverByPosition.get(position - 1);
    if (!ahead) return;
    const history = (state.core.intervals || [])
        .filter(
          (x) =>
            Number(x.driver_number) === Number(n) &&
            battleGapValue(x.interval) !== null,
        )
        .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
        .slice(-80)
        .map((x) => ({
          time: Date.parse(x.date),
          gap: battleGapValue(x.interval),
        })),
      rate = robustBattleRate(history),
      rawPerLap = rate * lapEstimate,
      perLap = Math.abs(rawPerLap) > 3 ? 0 : rawPerLap,
      catchLaps = perLap < -0.08 ? gap / Math.abs(perLap) : null,
      key = `${ahead}-${Number(n)}`;
    battles.push({
      key,
      ahead,
      behind: Number(n),
      gap,
      position,
      history,
      rate,
      perLap,
      catchLaps,
      aheadStint: stints.get(ahead),
      behindStint: stints.get(Number(n)),
      aheadLap: lastLaps.get(ahead),
      behindLap: lastLaps.get(Number(n)),
    });
  });
  return battles.sort((a, b) => a.gap - b.gap);
}

function battleTrendInfo(battle) {
  if (battle.perLap < -0.08)
    return {
      className: "closing",
      label: `▼ CHIUDE ${Math.abs(battle.perLap).toFixed(2)}s/giro`,
    };
  if (battle.perLap > 0.08)
    return {
      className: "opening",
      label: `▲ APRE ${battle.perLap.toFixed(2)}s/giro`,
    };
  return { className: "stable", label: "● GAP STABILE" };
}

function tyreInfo(stint) {
  const compound = String(stint?.compound || "—").toUpperCase(),
    colours = {
      SOFT: "#ff4055",
      MEDIUM: "#ffd43b",
      HARD: "#eeeeee",
      INTERMEDIATE: "#41d47d",
      WET: "#459cff",
    };
  return { compound, colour: colours[compound] || "#777" };
}

function renderBattleTracker() {
  if (!state.session) return;
  const battles = buildBattleTrackerData(),
    threshold = Number($("#battleThreshold").value) || 1.2,
    closest = battles[0],
    closing = [...battles].sort((a, b) => a.perLap - b.perLap)[0],
    drs = battles.filter((b) => b.gap <= 1).length,
    live = mapSessionIsLive();
  $("#battleUpdateState").textContent = live
    ? "LIVE AUTO REFRESH"
    : "SESSION DATA";
  $("#battleUpdatedAt").textContent =
    new Date(state.battle.updated || Date.now()).toISOString().slice(11, 19) +
    " UTC";
  $("#battleActiveCount").textContent = battles.length;
  $("#battleClosest").textContent = closest
    ? `${closest.gap.toFixed(3)}s`
    : "—";
  $("#battleClosestDrivers").textContent = closest
    ? `${driver(closest.ahead).name_acronym} ↔ ${driver(closest.behind).name_acronym}`
    : "Nessun duello";
  $("#battleDrsCount").textContent = drs;
  $("#battleClosingRate").textContent =
    closing && closing.perLap < -0.08
      ? `${Math.abs(closing.perLap).toFixed(2)}s`
      : "—";
  $("#battleClosingDriver").textContent =
    closing && closing.perLap < -0.08
      ? `${driver(closing.behind).name_acronym} per giro`
      : "Nessun recupero netto";
  $("#battleListCount").textContent = `${battles.length} BATTAGLIE`;
  if (!battles.some((b) => b.key === state.battle.selected))
    state.battle.selected = battles[0]?.key || null;
  $("#battleTrackerList").innerHTML = battles.length
    ? battles
        .map((b) => {
          const trend = battleTrendInfo(b);
          return `<button class="battle-list-item ${b.key === state.battle.selected ? "active" : ""}" data-battle-key="${b.key}"><div class="battle-list-top"><span class="battle-list-pair">P${b.position - 1} ${esc(driver(b.ahead).name_acronym)} ↔ ${esc(driver(b.behind).name_acronym)} P${b.position}</span><b class="battle-list-gap">${b.gap.toFixed(3)}s</b></div><div class="battle-list-meta"><span class="battle-trend ${trend.className}">${trend.label}</span><span>${b.gap <= 1 ? "DRS RANGE" : `SOGLIA ${threshold.toFixed(1)}s`}</span></div></button>`;
        })
        .join("")
    : '<div class="empty">Nessuna battaglia entro la soglia selezionata</div>';
  $$(".battle-list-item").forEach(
    (button) =>
      (button.onclick = () => {
        state.battle.selected = button.dataset.battleKey;
        renderBattleTracker();
      }),
  );
  renderBattleFocus(battles.find((b) => b.key === state.battle.selected));
}

function renderBattleFocus(battle) {
  if (!battle) {
    $("#battleFocusTitle").textContent = "Nessuna battaglia";
    $("#battleForecast").textContent = "—";
    $("#battleFocus").className = "battle-focus-empty";
    $("#battleFocus").textContent =
      "Nessun duello disponibile per questa sessione e soglia.";
    $("#battleGapChart").innerHTML = "";
    $("#battleChartTrend").textContent = "—";
    return;
  }
  const ahead = driver(battle.ahead),
    behind = driver(battle.behind),
    aheadTyre = tyreInfo(battle.aheadStint),
    behindTyre = tyreInfo(battle.behindStint),
    trend = battleTrendInfo(battle),
    lapDelta =
      Number(battle.behindLap?.lap_duration) -
      Number(battle.aheadLap?.lap_duration),
    forecast =
      battle.catchLaps && battle.catchLaps < 10
        ? `ATTACCO ~${battle.catchLaps.toFixed(1)} GIRI`
        : "NESSUN ATTACCO PREVISTO";
  $("#battleFocusTitle").textContent =
    `${ahead.name_acronym} vs ${behind.name_acronym}`;
  $("#battleForecast").textContent = forecast;
  $("#battleFocus").className = "battle-focus";
  $("#battleFocus").innerHTML =
    `<div class="battle-versus"><div class="battle-driver-profile" style="--team:#${esc(ahead.team_colour || "777777")}"><span class="number">${esc(ahead.driver_number)}</span><h3>${esc(ahead.name_acronym)}</h3><p>${esc(ahead.team_name)}</p><span class="tyre-line" style="--tyre:${aheadTyre.colour}"><i></i>${aheadTyre.compound}</span></div><div class="battle-gap-center"><strong>${battle.gap.toFixed(3)}s</strong><span>${battle.gap <= 1 ? "DRS RANGE" : "IN INSEGUIMENTO"}</span><i></i><span class="battle-trend ${trend.className}">${trend.label}</span></div><div class="battle-driver-profile" style="--team:#${esc(behind.team_colour || "777777")}"><span class="number">${esc(behind.driver_number)}</span><h3>${esc(behind.name_acronym)}</h3><p>${esc(behind.team_name)}</p><span class="tyre-line" style="--tyre:${behindTyre.colour}"><i></i>${behindTyre.compound}</span></div></div><div class="battle-metrics-grid"><div class="battle-metric"><span>ULTIMO GIRO ${esc(ahead.name_acronym)}</span><strong>${fmtTime(battle.aheadLap?.lap_duration)}</strong></div><div class="battle-metric"><span>ULTIMO GIRO ${esc(behind.name_acronym)}</span><strong>${fmtTime(battle.behindLap?.lap_duration)}</strong></div><div class="battle-metric"><span>DELTA GIRO</span><strong>${Number.isFinite(lapDelta) ? `${lapDelta >= 0 ? "+" : ""}${lapDelta.toFixed(3)}s` : "—"}</strong></div><div class="battle-metric"><span>PREVISIONE</span><strong>${battle.catchLaps ? `${battle.catchLaps.toFixed(1)} GIRI` : "STABILE"}</strong></div></div>`;
  drawBattleGapChart(battle, trend);
}

function drawBattleGapChart(battle, trend) {
  const data = battle.history;
  if (data.length < 2) {
    $("#battleGapChart").innerHTML =
      '<text x="50%" y="50%" fill="#666" text-anchor="middle">Storico gap non disponibile</text>';
    $("#battleChartTrend").textContent = trend.label;
    return;
  }
  const width = 900,
    height = 190,
    max = Math.max(1.3, ...data.map((x) => x.gap)),
    points = data
      .map(
        (x, i) =>
          `${((i / (data.length - 1)) * width).toFixed(1)},${(height - (x.gap / max) * (height - 20)).toFixed(1)}`,
      )
      .join(" "),
    limitY = height - (1 / max) * (height - 20);
  $("#battleGapChart").innerHTML =
    `<defs><linearGradient id="battleArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff243b" stop-opacity=".28"/><stop offset="1" stop-color="#ff243b" stop-opacity="0"/></linearGradient></defs>${[30, 70, 110, 150, 190].map((y) => `<line class="battle-chart-grid" x1="0" y1="${y}" x2="900" y2="${y}"/>`).join("")}<line class="battle-chart-limit" x1="0" y1="${limitY}" x2="900" y2="${limitY}"/><polygon class="battle-chart-area" points="0,190 ${points} 900,190"/><polyline class="battle-chart-line" points="${points}"/>`;
  $("#battleChartTrend").textContent = trend.label;
}

function startRaceStory() {
  stopRaceStory();
  renderRaceStory();
  if (mapSessionIsLive()) {
    state.story.timer = setInterval(loadRaceStoryRefresh, 12000);
    loadRaceStoryRefresh();
  }
}

function stopRaceStory() {
  if (state.story.timer) {
    clearInterval(state.story.timer);
    state.story.timer = null;
  }
}

async function loadRaceStoryRefresh() {
  if (
    state.story.refreshing ||
    !state.session ||
    !$("#storyView").classList.contains("active")
  )
    return;
  state.story.refreshing = true;
  $("#storyStatus").textContent = "AGGIORNAMENTO…";
  const key = state.session.session_key,
    [overtakes, pit, control, laps, weather] = await Promise.all([
      safe("overtakes", { session_key: key }),
      safe("pit", { session_key: key }),
      safe("race_control", { session_key: key }),
      safe("laps", { session_key: key }),
      safe("weather", { session_key: key }),
    ]);
  if (overtakes.length) state.core.overtakes = overtakes;
  if (pit.length) state.core.pit = pit;
  if (control.length) state.core.control = control;
  if (laps.length) state.core.laps = laps;
  if (weather.length) state.core.weather = weather;
  state.story.updated = Date.now();
  state.story.refreshing = false;
  renderRaceStory();
}

function buildRaceStoryEvents() {
  const events = [];
  (state.core.overtakes || []).forEach((x, i) => {
    const a = driver(x.overtaking_driver_number),
      b = driver(x.overtaken_driver_number);
    events.push({
      id: `o-${i}`,
      type: "overtake",
      date: Date.parse(x.date || ""),
      icon: "↗",
      title: `${a.name_acronym} supera ${b.name_acronym}`,
      body: `${a.full_name} completa il sorpasso su ${b.full_name}${x.position ? ` e sale in P${x.position}` : ""}.`,
      meta: "SORPASSO",
      important: Number(x.position) <= 3,
    });
  });
  (state.core.pit || []).forEach((x, i) => {
    const d = driver(x.driver_number),
      duration = Number(x.stop_duration);
    events.push({
      id: `p-${i}`,
      type: "strategy",
      date: Date.parse(x.date || ""),
      icon: "◉",
      title: `Pit stop per ${d.name_acronym}`,
      body: `Sosta al giro ${x.lap_number || "—"}${Number.isFinite(duration) ? ` completata in ${duration.toFixed(2)} secondi` : ""}.`,
      meta: `GIRO ${x.lap_number || "—"} · STRATEGIA`,
      important: Number.isFinite(duration) && duration < 2.2,
    });
  });
  (state.core.control || [])
    .filter((x) =>
      /YELLOW|RED|SAFETY|PENALTY|INCIDENT|CHEQUERED|GREEN/i.test(
        [x.flag, x.category, x.message].filter(Boolean).join(" "),
      ),
    )
    .forEach((x, i) => {
      const text = [x.flag, x.category, x.message].filter(Boolean).join(" "),
        red = /RED|SAFETY CAR|PENALTY/i.test(text);
      events.push({
        id: `c-${i}`,
        type: "control",
        date: Date.parse(x.date || ""),
        icon: red ? "!" : "⚑",
        title: x.flag || x.category || "Race Control",
        body: x.message || x.category,
        meta:
          [x.lap_number ? `GIRO ${x.lap_number}` : null, x.scope]
            .filter(Boolean)
            .join(" · ") || "RACE CONTROL",
        important: red,
      });
    });
  let record = Infinity;
  (state.core.laps || [])
    .filter((x) => x.date_start && Number(x.lap_duration) > 20)
    .sort((a, b) => Date.parse(a.date_start) - Date.parse(b.date_start))
    .forEach((x, i) => {
      const time = Number(x.lap_duration);
      if (time < record - 0.05) {
        const previous = record;
        record = time;
        const d = driver(x.driver_number);
        events.push({
          id: `f-${i}`,
          type: "performance",
          date: Date.parse(x.date_start) + time * 1000,
          icon: "◆",
          title: `Nuovo giro veloce: ${d.name_acronym}`,
          body: `Cronometro fermato su ${fmtTime(time)} al giro ${x.lap_number}.${Number.isFinite(previous) ? ` Miglioramento di ${(previous - time).toFixed(3)} secondi.` : ""}`,
          meta: `GIRO ${x.lap_number} · PERFORMANCE`,
          important: Number.isFinite(previous) && previous - time > 0.5,
        });
      }
    });
  let rain = false;
  (state.core.weather || []).forEach((x, i) => {
    const wet = Boolean(x.rainfall);
    if (wet !== rain) {
      rain = wet;
      events.push({
        id: `w-${i}`,
        type: "strategy",
        date: Date.parse(x.date || ""),
        icon: wet ? "☂" : "☀",
        title: wet ? "Pioggia sulla pista" : "La pista torna asciutta",
        body: wet
          ? "Le condizioni cambiano: possibili strategie da intermedie o full wet."
          : "La pioggia si ferma e si apre la finestra per tornare alle slick.",
        meta: "CONDIZIONI PISTA",
        important: true,
      });
    }
  });
  return events
    .filter((x) => Number.isFinite(x.date))
    .sort((a, b) => b.date - a.date);
}

function renderRaceStory() {
  if (!state.session) return;
  const events = buildRaceStoryEvents();
  state.story.events = events;
  const filtered =
      state.story.filter === "all"
        ? events
        : events.filter((x) => x.type === state.story.filter),
    results = [...(state.core.results || [])]
      .filter((x) => Number(x.position) > 0)
      .sort((a, b) => Number(a.position) - Number(b.position)),
    leader = driver(results[0]?.driver_number),
    overtakes = (state.core.overtakes || []).length,
    pits = (state.core.pit || []).length,
    live = mapSessionIsLive();
  $("#storyStatus").textContent = live
    ? "LIVE STORY · AUTO REFRESH"
    : "SESSION STORY";
  $("#storyUpdated").textContent =
    new Date(state.story.updated || Date.now()).toISOString().slice(11, 19) +
    " UTC";
  $("#storyEventCount").textContent = events.length;
  $("#storyOvertakeCount").textContent = overtakes;
  $("#storyPitCount").textContent = pits;
  $("#storyHeadline").textContent = leader?.name_acronym
    ? `${leader.name_acronym} guida la storia della sessione`
    : "La storia della sessione";
  $("#storySummary").textContent =
    `${overtakes} sorpassi registrati, ${pits} passaggi ai box e ${(state.core.control || []).length} comunicazioni della direzione gara.`;
  $("#storyVisibleCount").textContent = `${filtered.length} MOMENTI`;
  $("#storyFeed").innerHTML = filtered.length
    ? filtered
        .slice(0, 140)
        .map(
          (x) =>
            `<article class="story-item ${x.type} ${x.important ? "important" : ""}"><time>${new Date(x.date).toISOString().slice(11, 19)}</time><span class="story-icon">${x.icon}</span><div class="story-copy"><h3>${esc(x.title)}</h3><p>${esc(x.body)}</p><small>${esc(x.meta)}</small></div></article>`,
        )
        .join("")
    : '<div class="empty">Nessun evento per il filtro selezionato</div>';
  renderRaceStoryNow(results);
  $("#storyKeyMoments").innerHTML =
    events
      .filter((x) => x.important)
      .slice(0, 6)
      .map(
        (x) =>
          `<div class="story-key-item"><span>${esc(x.meta)}</span><b>${esc(x.title)}</b><small>${new Date(x.date).toISOString().slice(11, 19)} UTC</small></div>`,
      )
      .join("") || '<div class="empty">Nessun momento chiave</div>';
}

function renderRaceStoryNow(results) {
  const leader = driver(results[0]?.driver_number),
    weather = [...(state.core.weather || [])].pop(),
    battles = findMapBattles(Infinity),
    fast = fastestMapLap(),
    lap = Math.max(
      0,
      ...(state.core.laps || []).map((x) => Number(x.lap_number) || 0),
    );
  $("#storyNow").innerHTML =
    `<div class="story-now-leader"><div><span>LEADER</span><strong>${esc(leader.name_acronym || "—")}</strong></div><small>${esc(leader.team_name || "—")}</small></div><div class="story-now-grid"><div><span>GIRO</span><b>${lap || "—"}</b></div><div><span>BATTAGLIE</span><b>${battles.length}</b></div><div><span>FASTEST</span><b>${fast ? fmtTime(fast.lap_duration) : "—"}</b></div><div><span>PISTA</span><b>${weather ? (weather.rainfall ? "BAGNATA" : `${Number(weather.track_temperature).toFixed(1)}°C`) : "—"}</b></div></div>`;
}

function replayBookmarkKey() {
  return `f1-replay-bookmarks-${state.session?.session_key || "none"}`;
}

function loadReplayBookmarks() {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(replayBookmarkKey()) || "[]",
    );
    return Array.isArray(parsed)
      ? parsed.filter((item) => Number.isFinite(Number(item.at)))
      : [];
  } catch {
    return [];
  }
}

function saveReplayBookmarks() {
  localStorage.setItem(
    replayBookmarkKey(),
    JSON.stringify(state.replayStudio.bookmarks),
  );
}

async function prepareReplayStudio(sessionKey, forceTelemetry = false) {
  if (!sessionKey || !$("#trackmapView").classList.contains("active")) return;
  const studio = state.replayStudio,
    selected = $("#mapDriver").value,
    fastest = fastestMapLap(),
    telemetryDriver =
      selected && selected !== "all"
        ? Number(selected)
        : Number(fastest?.driver_number || state.drivers[0]?.driver_number),
    sameSession = studio.sessionKey === sessionKey;
  const radioPromise =
    sameSession && state.radio.data.length
      ? Promise.resolve(state.radio.data)
      : safe("team_radio", { session_key: sessionKey });
  const telemetryPromise =
    !forceTelemetry &&
    sameSession &&
    studio.telemetryDriver === telemetryDriver &&
    studio.telemetry.length
      ? Promise.resolve(studio.telemetry)
      : safe("car_data", {
          session_key: sessionKey,
          driver_number: telemetryDriver,
          "date>": state.session.date_start,
          "date<": state.session.date_end,
        });
  const [radios, telemetry] = await Promise.all([
    radioPromise,
    telemetryPromise,
  ]);
  if (Number(state.session?.session_key) !== Number(sessionKey)) return;
  state.radio.sessionKey = sessionKey;
  state.radio.data = [...radios]
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
    .map((item, index) => ({ ...item, _index: index }));
  studio.sessionKey = sessionKey;
  studio.telemetryDriver = telemetryDriver;
  studio.telemetry = [...telemetry].sort(
    (a, b) => Date.parse(a.date) - Date.parse(b.date),
  );
  studio.bookmarks = loadReplayBookmarks();
  studio.lastRenderSecond = -1;
  studio.timeline = buildUnifiedTimeline({
    raceControl: state.core.control,
    pits: state.core.pit,
    overtakes: state.core.overtakes,
    radios: state.radio.data,
    laps: state.core.laps,
    weather: state.core.weather,
    drivers: state.drivers,
  });
  $("#syncDriverName").textContent =
    `Telemetria · ${driver(telemetryDriver).name_acronym}`;
  renderTimelineMarkers();
  renderUnifiedTimeline();
  renderReplayMoments();
  updateReplayStudio(state.map.replay.playhead, true);
}

function timelineIcon(type) {
  return (
    {
      control: "⚑",
      overtake: "↗",
      pit: "◉",
      radio: "◖",
      performance: "⏱",
      weather: "☂",
      bookmark: "★",
    }[type] || "•"
  );
}

function timelineClock(time) {
  const start =
    state.map.replay.start || Date.parse(state.session?.date_start || "");
  return Number.isFinite(start)
    ? replayTimeLabel(time - start)
    : new Date(time).toISOString().slice(11, 19);
}

function renderUnifiedTimeline(filter) {
  const activeFilter =
      filter ||
      $(".timeline-filters button.active")?.dataset.timelineFilter ||
      "all",
    events = state.replayStudio.timeline.filter(
      (event) =>
        activeFilter === "all" ||
        (activeFilter === "key" && event.importance >= 2) ||
        event.type === activeFilter,
    );
  $("#timelineCount").textContent = `${events.length} EVENTI`;
  $("#unifiedTimeline").innerHTML = events.length
    ? events
        .map(
          (event) =>
            `<button class="timeline-event ${event.type} ${event.importance >= 2 ? "key" : ""}" data-event-id="${esc(event.id)}" data-timeline-time="${event.at}"><time>${timelineClock(event.at)}</time><i>${timelineIcon(event.type)}</i><span><b>${esc(event.title)}</b><small>${esc(event.detail)}</small></span>${event.importance >= 2 ? "<em>KEY</em>" : ""}</button>`,
        )
        .join("")
    : '<div class="empty">Nessun evento per questo filtro</div>';
}

function renderTimelineMarkers() {
  const replay = state.map.replay,
    duration = Math.max(1, replay.end - replay.start),
    events = state.replayStudio.timeline.filter(
      (event) => event.importance >= 2 || event.type === "radio",
    ),
    bookmarks = state.replayStudio.bookmarks.map((item) => ({
      ...item,
      type: "bookmark",
      importance: 3,
    }));
  $("#replayMarkers").innerHTML = [...events, ...bookmarks]
    .map(
      (event) =>
        `<i class="${event.type}" style="left:${Math.max(0, Math.min(100, (100 * (event.at - replay.start)) / duration))}%" title="${esc(event.title || event.label)}"></i>`,
    )
    .join("");
}

function renderReplayMoments() {
  const bookmarks = state.replayStudio.bookmarks.map((item) => ({
      ...item,
      type: "bookmark",
      title: item.label,
      detail: "Bookmark personale",
      importance: 3,
      isBookmark: true,
    })),
    keyMoments = state.replayStudio.timeline
      .filter((event) => event.importance >= 2)
      .slice(0, 18),
    items = [...bookmarks, ...keyMoments].sort((a, b) => a.at - b.at);
  $("#replayMoments").innerHTML = items.length
    ? items
        .map(
          (item) =>
            `<div class="replay-moment ${item.type}" data-timeline-time="${item.at}"><time>${timelineClock(item.at)}</time><i>${timelineIcon(item.type)}</i><span><b>${esc(item.title)}</b><small>${esc(item.detail)}</small></span>${item.isBookmark ? `<button type="button" data-remove-bookmark="${esc(item.id)}" aria-label="Rimuovi bookmark">×</button>` : ""}</div>`,
        )
        .join("")
    : '<div class="empty">Nessun momento salvato</div>';
}

function addReplayBookmark() {
  const replay = state.map.replay;
  if (!Number.isFinite(replay.playhead) || !replay.start)
    return toast("Avvia prima un replay");
  state.replayStudio.bookmarks.push({
    id: `bookmark-${Date.now()}`,
    at: Math.round(replay.playhead),
    label: `Bookmark ${timelineClock(replay.playhead)}`,
  });
  saveReplayBookmarks();
  renderTimelineMarkers();
  renderReplayMoments();
  toast("Momento salvato nel Director’s Cut");
}

function removeReplayBookmark(id) {
  state.replayStudio.bookmarks = state.replayStudio.bookmarks.filter(
    (item) => item.id !== id,
  );
  saveReplayBookmarks();
  renderTimelineMarkers();
  renderReplayMoments();
}

async function seekReplayTo(time) {
  const replay = state.map.replay;
  if (state.map.live)
    return toast("Il seek è disponibile nelle sessioni replay");
  replay.playing = false;
  replay.playhead = Math.max(replay.start, Math.min(replay.end, time));
  replay.lastFrame = performance.now();
  $("#mapPlayPause").textContent = "▶";
  updateReplayUI(replay.playhead);
  await loadReplayChunk(Math.max(replay.start, replay.playhead - 5000), true);
}

function updateReplayStudio(time, force = false) {
  const studio = state.replayStudio;
  if (studio.sessionKey !== state.session?.session_key) return;
  const second = Math.floor(time / 1000);
  if (!force && studio.lastRenderSecond === second) return;
  studio.lastRenderSecond = second;
  const telemetry = telemetryAt(studio.telemetry, time),
    event = nearestTimelineEvent(studio.timeline, time, 9000),
    radio = nearestTimelineEvent(
      studio.timeline.filter((item) => item.type === "radio"),
      time,
      5000,
    );
  studio.activeEvent = event;
  $("#syncClock").textContent = timelineClock(time);
  $("#syncSpeed").textContent = telemetry ? Math.round(telemetry.speed) : "—";
  $("#syncRpm").textContent = telemetry ? Math.round(telemetry.rpm) : "—";
  $("#syncGear").textContent = telemetry?.n_gear ?? "—";
  const throttle = Math.round(telemetry?.throttle || 0),
    brake = Math.round(telemetry?.brake || 0);
  $("#syncThrottleValue").textContent = `${throttle}%`;
  $("#syncBrakeValue").textContent = `${brake}%`;
  $("#syncThrottle").style.width = `${throttle}%`;
  $("#syncBrake").style.width = `${brake}%`;
  $("#syncEvent").innerHTML = event
    ? `<span>IN QUESTO MOMENTO · ${esc(event.type.toUpperCase())}</span><b>${esc(event.title)}</b><small>${esc(event.detail)}</small>`
    : "<span>IN QUESTO MOMENTO</span><b>Nessun evento vicino</b><small>Mappa e telemetria restano sincronizzate.</small>";
  const audio = $("#syncRadio");
  audio.hidden = !radio?.recordingUrl;
  if (radio?.recordingUrl && audio.dataset.eventId !== radio.id) {
    audio.dataset.eventId = radio.id;
    audio.src = radio.recordingUrl;
    audio.load();
  } else if (!radio && audio.dataset.eventId) {
    audio.pause();
    audio.removeAttribute("src");
    audio.dataset.eventId = "";
    audio.load();
  }
  $$(".timeline-event").forEach((item) =>
    item.classList.toggle("active", item.dataset.eventId === event?.id),
  );
}

function mapSessionIsLive() {
  if (!state.session) return false;
  const now = Date.now(),
    start = Date.parse(state.session.date_start || 0),
    end = Date.parse(state.session.date_end || 0);
  return (
    Number.isFinite(start) &&
    now >= start - 300000 &&
    (!Number.isFinite(end) || now <= end + 120000)
  );
}

function fastestMapLap() {
  return [...(state.core.laps || [])]
    .filter((l) => l.date_start && Number(l.lap_duration) > 20)
    .sort((a, b) => Number(a.lap_duration) - Number(b.lap_duration))[0];
}

async function loadTrackMap(refresh = false) {
  if (
    !state.session ||
    !$("#trackmapView").classList.contains("active") ||
    (state.map.refreshing && refresh)
  )
    return;
  const map = state.map,
    key = state.session.session_key,
    requestId = ++map.requestId,
    lap = fastestMapLap(),
    live = mapSessionIsLive();
  map.refreshing = true;
  map.replay.playing = false;
  map.replay.chunkId++;
  if (!refresh) {
    $("#mapEmpty").hidden = false;
    $("#mapEmpty strong").textContent = "Preparazione mappa";
    $("#mapEmpty span").textContent = "Caricamento coordinate OpenF1…";
  }
  $("#mapStatus").textContent = live
    ? "DATI LIVE · SINCRONIZZAZIONE"
    : "REPLAY DATI SESSIONE";
  $("#mapLiveDot").className = live ? "active" : "replay";

  const sessionStart = Date.parse(state.session.date_start || ""),
    fallbackEnd = Math.max(
      ...(state.core.laps || [])
        .map(
          (l) =>
            Date.parse(l.date_start || "") +
            (Number(l.lap_duration) || 0) * 1000,
        )
        .filter(Number.isFinite),
    );
  let sessionEnd = Date.parse(state.session.date_end || "");
  if (!Number.isFinite(sessionEnd))
    sessionEnd = Number.isFinite(fallbackEnd)
      ? fallbackEnd
      : sessionStart + 7200000;
  let motionStart = live ? Date.now() - 14000 : sessionStart,
    motionEnd = live ? Date.now() : Math.min(sessionEnd, sessionStart + 75000);
  if (!Number.isFinite(motionStart)) {
    motionStart = Date.now() - 14000;
    motionEnd = Date.now();
  }
  const motionParams = {
    session_key: key,
    "date>": new Date(motionStart).toISOString(),
    "date<": new Date(motionEnd).toISOString(),
  };

  const needsShape = map.sessionKey !== key || !map.shapeRaw.length;
  let shapePromise = Promise.resolve(map.shapeRaw);
  if (needsShape && lap) {
    const lapStart = Date.parse(lap.date_start) - 600,
      lapEnd =
        Date.parse(lap.date_start) + Number(lap.lap_duration) * 1000 + 900;
    shapePromise = safe("location", {
      session_key: key,
      driver_number: lap.driver_number,
      "date>": new Date(lapStart).toISOString(),
      "date<": new Date(lapEnd).toISOString(),
    });
  }
  let [shapeRaw, motionRaw] = await Promise.all([
    shapePromise,
    safe("location", motionParams),
  ]);
  if (requestId !== map.requestId) return;
  if (!motionRaw.length) {
    const fallbackStart = live ? motionEnd - 120000 : sessionStart,
      fallbackWindowEnd = live
        ? motionEnd
        : Math.min(sessionEnd, sessionStart + 180000);
    motionRaw = await safe("location", {
      session_key: key,
      "date>": new Date(fallbackStart).toISOString(),
      "date<": new Date(fallbackWindowEnd).toISOString(),
    });
    if (!live) motionEnd = fallbackWindowEnd;
  }
  if (requestId !== map.requestId) return;
  if (!shapeRaw.length) shapeRaw = bestDriverTrace(motionRaw);
  if (shapeRaw.length < 3 || motionRaw.length < 2) {
    $("#mapEmpty").hidden = false;
    $("#mapEmpty strong").textContent = "Coordinate non disponibili";
    $("#mapEmpty span").textContent =
      "La sessione selezionata non contiene ancora dati di posizione.";
    $("#mapStatus").textContent = "NESSUN DATO LOCATION";
    $("#mapSampleCount").textContent = "0 PUNTI";
    map.refreshing = false;
    return;
  }

  map.sessionKey = key;
  map.shapeRaw = shapeRaw;
  map.live = live;
  map.projection = createMapProjection(shapeRaw);
  const lapDuration = Number(lap?.lap_duration),
    sector1 = Number(lap?.duration_sector_1),
    sector2 = Number(lap?.duration_sector_2);
  map.sectorCuts =
    lapDuration > 0 && sector1 > 0 && sector2 > 0
      ? [0, sector1 / lapDuration, (sector1 + sector2) / lapDuration, 1]
      : [0, 1 / 3, 2 / 3, 1];
  map.shape = decimateMapPoints(
    shapeRaw.map(map.projection.point).filter(Boolean),
    460,
  );
  map.samples = groupMapSamples(motionRaw, map.projection);
  if (!map.samples.size) {
    $("#mapEmpty").hidden = false;
    $("#mapEmpty strong").textContent = "Coordinate non valide";
    $("#mapEmpty span").textContent =
      "OpenF1 non ha restituito campioni temporali utilizzabili.";
    map.refreshing = false;
    return;
  }
  const times = [...map.samples.values()].flatMap((s) => s.map((x) => x.t)),
    replay = map.replay;
  map.start = Math.min(...times);
  map.end = Math.max(...times);
  map.startedAt = performance.now();
  replay.start = Number.isFinite(sessionStart) ? sessionStart : map.start;
  replay.end = Number.isFinite(sessionEnd) ? sessionEnd : map.end;
  replay.playhead = live ? map.start : replay.start;
  replay.loadedThrough = live ? map.end : motionEnd;
  replay.speed = Number(replay.speed) || 1;
  replay.lastFrame = performance.now();
  replay.lastInsightSecond = -1;
  replay.loading = false;
  map.positions = new Map(
    (state.core.results || []).map((r) => [
      Number(r.driver_number),
      r.position,
    ]),
  );
  map.battles = [];
  renderMapLayers();
  updateReplayInsights(replay.playhead, true);
  updateReplayUI(replay.playhead);
  $("#mapEmpty").hidden = true;
  $("#mapStatus").textContent = live
    ? "LIVE POSITION · AUTO REFRESH"
    : "REPLAY PRONTO · INIZIO SESSIONE";
  $("#mapMode").textContent = live
    ? "LIVE · BUFFER 14 SEC"
    : "SESSIONE COMPLETA";
  $("#mapSeek").disabled = live;
  $("#mapPlayPause").disabled = live;
  $("#mapPlayPause").textContent = live ? "●" : "▶";
  $("#mapSessionStart").textContent =
    `INIZIO ${new Date(replay.start).toISOString().slice(11, 19)}`;
  $("#mapSessionEnd").textContent =
    `FINE ${new Date(replay.end).toISOString().slice(11, 19)}`;
  updateMapBufferMeta();
  prepareReplayStudio(key);
  if (map.frame) cancelAnimationFrame(map.frame);
  map.frame = requestAnimationFrame(animateTrackMap);
  map.refreshing = false;
  if (!live && Number.isFinite(state.radio.pendingReplayTime)) {
    const syncTime = Math.max(
      replay.start,
      Math.min(replay.end, state.radio.pendingReplayTime),
    );
    state.radio.pendingReplayTime = null;
    replay.playhead = syncTime;
    replay.playing = false;
    $("#mapSeek").value = Math.round(
      (1000 * (syncTime - replay.start)) /
        Math.max(1, replay.end - replay.start),
    );
    updateReplayUI(syncTime);
    loadReplayChunk(Math.max(replay.start, syncTime - 5000), true);
  }
}

function bestDriverTrace(data) {
  const groups = new Map();
  data.forEach((p) => {
    const n = Number(p.driver_number);
    if (!groups.has(n)) groups.set(n, []);
    groups.get(n).push(p);
  });
  return [...groups.values()].sort((a, b) => b.length - a.length)[0] || [];
}

function createMapProjection(raw) {
  const points = raw
    .map((p) => ({ x: Number(p.x), y: Number(p.y) }))
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const cx = points.reduce((s, p) => s + p.x, 0) / points.length,
    cy = points.reduce((s, p) => s + p.y, 0) / points.length;
  let xx = 0,
    yy = 0,
    xy = 0;
  points.forEach((p) => {
    const x = p.x - cx,
      y = p.y - cy;
    xx += x * x;
    yy += y * y;
    xy += x * y;
  });
  const angle = -0.5 * Math.atan2(2 * xy, xx - yy),
    cos = Math.cos(angle),
    sin = Math.sin(angle);
  const rotate = (p) => {
    const x = Number(p.x) - cx,
      y = Number(p.y) - cy;
    return { x: x * cos - y * sin, y: x * sin + y * cos };
  };
  const rotated = points.map(rotate),
    xs = rotated.map((p) => p.x),
    ys = rotated.map((p) => p.y);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys),
    rangeX = Math.max(1, maxX - minX),
    rangeY = Math.max(1, maxY - minY);
  const scale = Math.min(850 / rangeX, 490 / rangeY),
    offsetX = (1000 - rangeX * scale) / 2,
    offsetY = (620 - rangeY * scale) / 2;
  return {
    point: (p) => {
      if (!Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y)))
        return null;
      const q = rotate(p);
      return {
        x: offsetX + (q.x - minX) * scale,
        y: offsetY + (q.y - minY) * scale,
      };
    },
  };
}

function decimateMapPoints(points, max) {
  if (points.length <= max) return points;
  const step = Math.ceil(points.length / max);
  return points.filter((_, i) => i % step === 0 || i === points.length - 1);
}

function groupMapSamples(raw, projection) {
  const groups = new Map();
  raw.forEach((p) => {
    const t = Date.parse(p.date),
      q = projection.point(p),
      n = Number(p.driver_number);
    if (!q || !Number.isFinite(t) || !Number.isFinite(n)) return;
    if (!groups.has(n)) groups.set(n, []);
    groups.get(n).push({ ...q, t });
  });
  groups.forEach((samples) => samples.sort((a, b) => a.t - b.t));
  return groups;
}

async function loadReplayChunk(target, replace = false) {
  const map = state.map,
    replay = map.replay;
  if (map.live || replay.loading || !map.projection) return;
  const start = Math.max(replay.start, Math.min(target, replay.end - 1000)),
    end = Math.min(replay.end, start + 90000),
    chunkId = ++replay.chunkId;
  replay.loading = true;
  $("#mapPlayPause").classList.add("loading");
  $("#mapStatus").textContent = "BUFFERING COORDINATE…";
  const raw = await safe("location", {
    session_key: state.session.session_key,
    "date>": new Date(start).toISOString(),
    "date<": new Date(end).toISOString(),
  });
  if (chunkId !== replay.chunkId) return;
  const incoming = groupMapSamples(raw, map.projection);
  if (replace) map.samples = incoming;
  else mergeMapSamples(incoming, replay.playhead - 15000);
  replay.loadedThrough = end;
  replay.loading = false;
  $("#mapPlayPause").classList.remove("loading");
  $("#mapStatus").textContent = replay.playing
    ? `SIMULAZIONE ${replay.speed}×`
    : "REPLAY IN PAUSA";
  renderMapLayers();
  updateReplayInsights(replay.playhead, true);
  updateMapBufferMeta();
}

function mergeMapSamples(incoming, keepAfter) {
  const samples = state.map.samples;
  incoming.forEach((list, n) => {
    const merged = [...(samples.get(n) || []), ...list]
        .filter((p) => p.t >= keepAfter)
        .sort((a, b) => a.t - b.t),
      unique = [];
    merged.forEach((p) => {
      if (!unique.length || p.t !== unique.at(-1).t) unique.push(p);
    });
    samples.set(n, unique);
  });
  samples.forEach((list, n) =>
    samples.set(
      n,
      list.filter((p) => p.t >= keepAfter),
    ),
  );
}

function ensureReplayBuffer() {
  const r = state.map.replay;
  if (
    !state.map.live &&
    !r.loading &&
    r.loadedThrough < r.end &&
    r.loadedThrough - r.playhead < 30000
  )
    loadReplayChunk(Math.max(r.playhead - 500, r.loadedThrough - 500));
}

function toggleMapReplay() {
  const r = state.map.replay;
  if (state.map.live)
    return toast("La sessione live viene aggiornata automaticamente");
  if (r.playhead >= r.end - 100) {
    r.playhead = r.start;
    loadReplayChunk(r.start, true);
  }
  r.playing = !r.playing;
  r.lastFrame = performance.now();
  $("#mapPlayPause").textContent = r.playing ? "Ⅱ" : "▶";
  $("#mapPlayPause").setAttribute(
    "aria-label",
    r.playing ? "Metti in pausa" : "Avvia simulazione",
  );
  $("#mapStatus").textContent = r.playing
    ? `SIMULAZIONE ${r.speed}×`
    : "REPLAY IN PAUSA";
  if (r.playing) ensureReplayBuffer();
}

function setMapReplaySpeed(speed) {
  state.map.replay.speed = speed;
  $$(".replay-speeds button").forEach((btn) =>
    btn.classList.toggle("active", Number(btn.dataset.speed) === speed),
  );
  if (state.map.replay.playing)
    $("#mapStatus").textContent = `SIMULAZIONE ${speed}×`;
}

function previewMapSeek() {
  const r = state.map.replay,
    time = r.start + ((r.end - r.start) * Number($("#mapSeek").value)) / 1000;
  updateReplayUI(time, true);
}

async function commitMapSeek() {
  const r = state.map.replay;
  if (state.map.live) return;
  const wasPlaying = r.playing;
  r.playing = false;
  r.playhead =
    r.start + ((r.end - r.start) * Number($("#mapSeek").value)) / 1000;
  r.lastFrame = performance.now();
  updateReplayUI(r.playhead);
  await loadReplayChunk(Math.max(r.start, r.playhead - 5000), true);
  r.playing = wasPlaying;
  $("#mapPlayPause").textContent = r.playing ? "Ⅱ" : "▶";
}

function latestAtByDriver(data, time) {
  const latest = new Map();
  (data || []).forEach((item) => {
    const t = Date.parse(item.date || "");
    if (t <= time) latest.set(Number(item.driver_number), item);
  });
  return latest;
}

function findMapBattles(time = Infinity) {
  const latest = latestAtByDriver(state.core.intervals || [], time),
    ordered = [...latest]
      .map(([n, item]) => ({ n, item, rank: mapGapRank(item.gap_to_leader) }))
      .sort((a, b) => a.rank - b.rank),
    fallback = [
      ...((state.core.grid || []).length
        ? state.core.grid
        : state.core.results || []),
    ].sort((a, b) => a.position - b.position);
  state.map.positions =
    ordered.length > 1
      ? new Map(ordered.map((x, i) => [Number(x.n), i + 1]))
      : new Map(
          fallback.map((r) => [Number(r.driver_number), Number(r.position)]),
        );
  const aheadByPosition = new Map(
      [...state.map.positions].map(([n, p]) => [Number(p), Number(n)]),
    ),
    pairs = [];
  latest.forEach((item, n) => {
    const gap = parseFloat(String(item.interval ?? "").replace(/[^\d.-]/g, "")),
      pos = state.map.positions.get(Number(n));
    if (!Number.isFinite(gap) || gap <= 0 || gap > 1.2 || !pos || pos <= 1)
      return;
    const ahead = aheadByPosition.get(Number(pos) - 1);
    if (ahead) pairs.push({ ahead, behind: Number(n), gap });
  });
  return pairs.sort((a, b) => a.gap - b.gap);
}

function mapGapRank(value) {
  const text = String(value ?? "");
  if (/LAP/i.test(text)) return 10000 * (parseFloat(text) || 1);
  const number = parseFloat(text.replace(/[^\d.-]/g, ""));
  return Number.isFinite(number) ? number : 999999;
}

function renderMapLayers() {
  const map = state.map,
    points = map.shape
      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
  $("#trackShape").innerHTML =
    `<polyline class="map-track-shadow" points="${points}"/><polyline class="map-track" points="${points}"/><polyline class="map-track-center" points="${points}"/>`;
  const numbers = state.drivers.length
    ? state.drivers.map((d) => Number(d.driver_number))
    : [...map.samples.keys()];
  $("#carMarkers").innerHTML = numbers
    .map((n) => {
      const d = driver(n),
        colour =
          String(d.team_colour || "777777")
            .replace(/[^0-9a-f]/gi, "")
            .slice(0, 6) || "777777",
        pos = map.positions.get(n) || "—";
      return `<g class="map-car" data-driver="${n}" style="--team:#${colour}"><circle class="car-halo" r="17"/><circle class="car-dot" r="9"/><text y="-17">${esc(d.name_acronym)}</text><text class="car-position" x="17" y="4">P${esc(pos)}</text></g>`;
    })
    .join("");
  applyMapFocus();
}

function significantMapAlerts(time = Infinity) {
  const sessionStart = state.map.replay.start || -Infinity;
  return [...(state.core.control || [])]
    .filter((x) => {
      const eventTime = Date.parse(x.date || "");
      return (
        eventTime >= sessionStart &&
        eventTime <= time &&
        /YELLOW|RED|INCIDENT|SAFETY CAR|VIRTUAL SAFETY/i.test(
          [x.flag, x.category, x.message].filter(Boolean).join(" "),
        )
      );
    })
    .reverse()
    .slice(0, 6)
    .map((x) => {
      const text = [x.flag, x.category, x.message].filter(Boolean).join(" "),
        match = text.match(/SECTOR\s*(\d+)/i),
        apiSector = Number(x.sector),
        messageSector = match ? Number(match[1]) : null;
      return {
        ...x,
        sector:
          apiSector >= 1 && apiSector <= 3
            ? apiSector
            : messageSector >= 1 && messageSector <= 3
              ? messageSector
              : null,
        severity: /RED/i.test(text)
          ? "red"
          : /YELLOW|INCIDENT|SAFETY/i.test(text)
            ? "yellow"
            : "",
      };
    });
}

function renderMapSectorAlerts(time = Infinity) {
  const shape = state.map.shape,
    alerts = significantMapAlerts(time)
      .filter((a) => a.sector >= 1 && a.sector <= 3)
      .slice(0, 3);
  const cuts = state.map.sectorCuts || [0, 1 / 3, 2 / 3, 1];
  $("#trackAlerts").innerHTML = alerts
    .map((a) => {
      const start = Math.floor(cuts[a.sector - 1] * shape.length),
        end = Math.min(
          shape.length,
          Math.ceil(cuts[a.sector] * shape.length) + 1,
        ),
        segment = shape.slice(start, end),
        points = segment
          .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
          .join(" "),
        mid = segment[Math.floor(segment.length / 2)];
      return mid
        ? `<polyline class="map-sector-line ${a.severity}" points="${points}"/><g class="map-sector-badge ${a.severity}" transform="translate(${mid.x.toFixed(1)} ${mid.y.toFixed(1)})"><circle r="17"/><text>S${a.sector}</text></g>`
        : "";
    })
    .join("");
}

function renderMapInsights(time = Infinity) {
  const battles = state.map.battles;
  $("#mapBattleCount").textContent = `${battles.length} ATTIVE`;
  $("#mapBattleList").innerHTML = battles.length
    ? battles
        .map((b) => {
          const a = driver(b.ahead),
            d = driver(b.behind);
          return `<div class="map-battle-item"><div class="map-battle-drivers"><b>${esc(a.name_acronym)}</b><i></i><b>${esc(d.name_acronym)}</b></div><small>${esc(a.full_name)} vs ${esc(d.full_name)}</small><strong>GAP ${b.gap.toFixed(3)}s · DRS RANGE</strong></div>`;
        })
        .join("")
    : '<div class="empty">Nessuna battaglia sotto 1,2 secondi</div>';
  const alerts = significantMapAlerts(time);
  $("#mapAlertCount").textContent = `${alerts.length} EVENTI`;
  $("#mapAlertList").innerHTML = alerts.length
    ? alerts
        .map(
          (a) =>
            `<div class="map-alert-item ${a.severity}"><div class="map-alert-head"><span>${esc(a.flag || a.category || "RACE CONTROL")}</span><time>${a.date ? new Date(a.date).toISOString().slice(11, 19) : "—"}</time></div><p>${esc(a.message || a.category)}</p>${a.sector ? `<span class="map-alert-chip">SETTORE ${a.sector} EVIDENZIATO</span>` : ""}</div>`,
        )
        .join("")
    : '<div class="empty">Pista libera · nessuna segnalazione</div>';
  renderMapSectorAlerts(time);
}

function mapPointAt(samples, time) {
  if (
    !samples.length ||
    time < samples[0].t - 1500 ||
    time > samples.at(-1).t + 2500
  )
    return null;
  if (time <= samples[0].t) return samples[0];
  if (time >= samples.at(-1).t) return samples.at(-1);
  let low = 0,
    high = samples.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (samples[mid].t <= time) low = mid;
    else high = mid;
  }
  const a = samples[low],
    b = samples[high],
    ratio = (time - a.t) / Math.max(1, b.t - a.t);
  return { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio };
}

function animateTrackMap(now) {
  if (!$("#trackmapView").classList.contains("active")) {
    state.map.frame = null;
    return;
  }
  const map = state.map,
    replay = map.replay,
    delta = Math.min(250, Math.max(0, now - replay.lastFrame));
  replay.lastFrame = now;
  let time;
  if (map.live) {
    const duration = Math.max(1, map.end - map.start),
      elapsed = now - map.startedAt;
    time = map.start + (elapsed % duration);
  } else {
    if (replay.playing) {
      if (
        replay.playhead >= replay.loadedThrough - 300 &&
        replay.loadedThrough < replay.end
      ) {
        ensureReplayBuffer();
      } else
        replay.playhead = Math.min(
          replay.end,
          replay.playhead + delta * replay.speed,
        );
      if (replay.playhead >= replay.end) {
        replay.playing = false;
        $("#mapPlayPause").textContent = "▶";
        $("#mapStatus").textContent = "FINE SESSIONE";
      }
    }
    time = replay.playhead;
    ensureReplayBuffer();
  }
  const positions = new Map();
  $$(".map-car").forEach((el) => (el.style.display = "none"));
  map.samples.forEach((samples, n) => {
    const p = mapPointAt(samples, time),
      el = document.querySelector(`.map-car[data-driver="${n}"]`);
    if (!p || !el) return;
    el.style.display = "";
    positions.set(n, p);
    el.setAttribute(
      "transform",
      `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`,
    );
  });
  const insightSecond = Math.floor(time / 1000);
  if (insightSecond !== replay.lastInsightSecond) {
    replay.lastInsightSecond = insightSecond;
    updateReplayInsights(time);
  }
  renderBattleLinks(positions);
  const followed =
    map.follow === "all" ? null : positions.get(Number(map.follow));
  $("#trackMap").setAttribute(
    "viewBox",
    followed
      ? `${Math.max(0, Math.min(620, followed.x - 190)).toFixed(1)} ${Math.max(0, Math.min(360, followed.y - 130)).toFixed(1)} 380 260`
      : "0 0 1000 620",
  );
  $("#mapTimestamp").textContent =
    new Date(time).toISOString().slice(11, 23) + " UTC";
  updateReplayUI(time);
  map.frame = requestAnimationFrame(animateTrackMap);
}

function updateReplayInsights(time, force = false) {
  const map = state.map;
  map.battles = findMapBattles(time);
  $$(".map-car").forEach((el) => {
    const pos = map.positions.get(Number(el.dataset.driver));
    const label = el.querySelector(".car-position");
    if (label) label.textContent = `P${pos || "—"}`;
  });
  renderMapInsights(time);
  applyMapFocus();
  if (force) map.replay.lastInsightSecond = Math.floor(time / 1000);
}

function replayTimeLabel(ms) {
  const total = Math.max(0, Math.floor(ms / 1000)),
    h = Math.floor(total / 3600),
    m = Math.floor((total % 3600) / 60),
    s = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function currentReplayLap(time) {
  const lap = (state.core.laps || []).find((l) => {
    const start = Date.parse(l.date_start || ""),
      end = start + (Number(l.lap_duration) || 0) * 1000;
    return start <= time && time <= end;
  });
  return lap?.lap_number ? `GIRO ${lap.lap_number}` : "GIRO —";
}

function updateReplayUI(time, preview = false) {
  const r = state.map.replay,
    duration = Math.max(1, r.end - r.start),
    progress = Math.max(0, Math.min(1, (time - r.start) / duration));
  $("#mapElapsed").textContent = replayTimeLabel(time - r.start);
  $("#mapDuration").textContent = `/ ${replayTimeLabel(duration)}`;
  $("#mapLap").textContent = currentReplayLap(time);
  $("#mapProgress").style.width = `${progress * 100}%`;
  if (!preview) $("#mapSeek").value = Math.round(progress * 1000);
  updateReplayStudio(time, preview);
}

function updateMapBufferMeta() {
  const map = state.map,
    r = map.replay,
    duration = Math.max(1, r.end - r.start),
    buffer = Math.max(0, Math.min(1, (r.loadedThrough - r.start) / duration)),
    count = [...map.samples.values()].reduce(
      (sum, list) => sum + list.length,
      0,
    );
  $("#mapBuffer").style.width = `${buffer * 100}%`;
  $("#mapSampleCount").textContent = `${count} PUNTI NEL BUFFER`;
}

function renderBattleLinks(positions) {
  $("#battleLinks").innerHTML = state.map.battles
    .map((b) => {
      const a = positions.get(b.ahead),
        d = positions.get(b.behind);
      if (!a || !d || Math.hypot(a.x - d.x, a.y - d.y) > 180) return "";
      const x = (a.x + d.x) / 2,
        y = (a.y + d.y) / 2;
      return `<line class="battle-link" x1="${a.x}" y1="${a.y}" x2="${d.x}" y2="${d.y}"/><text class="battle-link-label" x="${x}" y="${y - 7}">${b.gap.toFixed(2)}s</text>`;
    })
    .join("");
}

function applyMapFocus() {
  const follow = state.map.follow;
  $$(".map-car").forEach((el) => {
    const selected = follow !== "all" && el.dataset.driver === follow;
    el.classList.toggle("followed", selected);
    el.classList.toggle("dimmed", follow !== "all" && !selected);
    el.classList.toggle(
      "battle",
      state.map.battles.some(
        (b) =>
          String(b.ahead) === el.dataset.driver ||
          String(b.behind) === el.dataset.driver,
      ),
    );
  });
  if (follow === "all") $("#trackMap").setAttribute("viewBox", "0 0 1000 620");
}

async function loadTelemetry() {
  if (!state.session || !$("#telemetryView").classList.contains("active"))
    return;
  const n = +$("#telemetryDriver").value;
  if (!n) return;
  toast("Caricamento telemetria…");
  const data = await safe("car_data", {
    session_key: state.session.session_key,
    driver_number: n,
  });
  const samples = data.slice(-500),
    last = samples.at(-1);
  $("#sampleCount").textContent = `${samples.length} CAMPIONI`;
  $("#telSpeed").textContent = last?.speed ?? "—";
  $("#telRpm").textContent = last?.rpm ?? "—";
  $("#telGear").textContent = last?.n_gear ?? "—";
  setInput("Throttle", last?.throttle || 0);
  setInput("Brake", last?.brake || 0);
  const drs = last?.drs || 0;
  $("#telDrs").textContent = [10, 12, 14].includes(drs) ? "ON" : "OFF";
  $("#drsBar").style.width = [10, 12, 14].includes(drs) ? "100%" : "12%";
  drawChart(samples);
}
function setInput(name, v) {
  $(`#tel${name}`).textContent = `${v}%`;
  $(`#${name.toLowerCase()}Bar`).style.width = `${Math.min(100, v)}%`;
}
function drawChart(data) {
  const svg = $("#telemetryChart");
  if (!data.length) {
    svg.innerHTML =
      '<text x="50%" y="50%" fill="#777" text-anchor="middle">Telemetria non disponibile</text>';
    return;
  }
  const vals = data.map((x) => x.speed || 0),
    max = Math.max(350, ...vals),
    pts = vals
      .map(
        (v, i) =>
          `${(i / (vals.length - 1 || 1)) * 1000},${245 - (v / max) * 220}`,
      )
      .join(" ");
  svg.innerHTML = `<defs><linearGradient id="chartGradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff243b" stop-opacity=".3"/><stop offset="1" stop-color="#ff243b" stop-opacity="0"/></linearGradient></defs>${[25, 80, 135, 190, 245].map((y) => `<line class="chart-grid" x1="0" y1="${y}" x2="1000" y2="${y}"/>`).join("")}<polygon class="chart-area" points="0,245 ${pts} 1000,245"/><polyline class="chart-line" points="${pts}"/>`;
}

function ensureDistinctComparison(event) {
  const a = $("#compareDriverA"),
    b = $("#compareDriverB");
  if (a.value === b.value) {
    const target = event?.target === a ? b : a,
      other = event?.target === a ? a : b;
    target.value = String(
      state.drivers.find((d) => String(d.driver_number) !== other.value)
        ?.driver_number || "",
    );
  }
  loadDriverComparison();
}

function bestLapForDriver(number) {
  return [...(state.core.laps || [])]
    .filter(
      (l) =>
        Number(l.driver_number) === Number(number) &&
        l.date_start &&
        Number(l.lap_duration) > 20,
    )
    .sort((a, b) => Number(a.lap_duration) - Number(b.lap_duration))[0];
}

async function loadDriverComparison() {
  if (!state.session || !$("#comparisonView").classList.contains("active"))
    return;
  const a = Number($("#compareDriverA").value),
    b = Number($("#compareDriverB").value);
  if (!a || !b || a === b) return;
  const lapA = bestLapForDriver(a),
    lapB = bestLapForDriver(b);
  if (!lapA || !lapB) {
    renderComparisonUnavailable(
      "Giri validi non disponibili per entrambi i piloti.",
    );
    return;
  }
  const requestId = ++state.comparison.requestId;
  state.comparison.loading = true;
  $("#comparisonView").classList.add("comparison-loading");
  $("#compareSamples").textContent = "CARICAMENTO";
  const params = (number, lap) => {
    const start = Date.parse(lap.date_start) - 300,
      end = Date.parse(lap.date_start) + Number(lap.lap_duration) * 1000 + 500;
    return {
      session_key: state.session.session_key,
      driver_number: number,
      "date>": new Date(start).toISOString(),
      "date<": new Date(end).toISOString(),
    };
  };
  const [dataA, dataB] = await Promise.all([
    safe("car_data", params(a, lapA)),
    safe("car_data", params(b, lapB)),
  ]);
  if (requestId !== state.comparison.requestId) return;
  state.comparison.loading = false;
  $("#comparisonView").classList.remove("comparison-loading");
  if (!dataA.length || !dataB.length) {
    renderComparisonUnavailable("Telemetria del miglior giro non disponibile.");
    return;
  }
  renderDriverComparison(a, b, lapA, lapB, dataA, dataB);
}

function renderComparisonUnavailable(message) {
  state.comparison.loading = false;
  state.comparison.ghost = [];
  $("#comparisonView").classList.remove("comparison-loading");
  $("#comparisonSpeedChart").innerHTML =
    `<text x="50%" y="50%" fill="#777" text-anchor="middle">${esc(message)}</text>`;
  $("#ghostDeltaChart").innerHTML =
    `<text x="50%" y="50%" fill="#777" text-anchor="middle">Ghost lap non disponibile</text>`;
  $("#comparisonInputChart").innerHTML = "";
  $("#comparisonSectors").innerHTML =
    `<div class="empty">${esc(message)}</div>`;
  $("#comparisonInsight").textContent = message;
  $("#compareSamples").textContent = "0 CAMPIONI";
}

function normaliseComparison(data, count = 260) {
  const out = [];
  for (let i = 0; i < count; i++)
    out.push(
      data[
        Math.min(
          data.length - 1,
          Math.round((i / (count - 1)) * (data.length - 1)),
        )
      ],
    );
  return out;
}

function comparisonPoints(values, max, width, height) {
  return values
    .map(
      (v, i) =>
        `${((i / (values.length - 1)) * width).toFixed(1)},${(height - ((Number(v) || 0) / max) * (height - 16)).toFixed(1)}`,
    )
    .join(" ");
}

function renderDriverComparison(numberA, numberB, lapA, lapB, dataA, dataB) {
  const a = driver(numberA),
    b = driver(numberB),
    colourA =
      "#" +
      String(a.team_colour || "ff243b")
        .replace(/[^0-9a-f]/gi, "")
        .slice(0, 6),
    colourB =
      "#" +
      String(b.team_colour || "40a9ff")
        .replace(/[^0-9a-f]/gi, "")
        .slice(0, 6),
    ghost = buildGhostLap(dataA, dataB),
    seriesA = ghost.length
      ? ghost.map((point) => point.a)
      : normaliseComparison(dataA),
    seriesB = ghost.length
      ? ghost.map((point) => point.b)
      : normaliseComparison(dataB),
    delta = Number(lapA.lap_duration) - Number(lapB.lap_duration),
    winner = delta <= 0 ? a : b,
    topA = Math.max(...dataA.map((x) => Number(x.speed) || 0)),
    topB = Math.max(...dataB.map((x) => Number(x.speed) || 0)),
    topDriver = topA >= topB ? a : b;
  state.comparison.ghost = ghost;
  $("#comparisonView").style.setProperty("--compare-a", colourA);
  $("#comparisonView").style.setProperty("--compare-b", colourB);
  $("#compareBestA").textContent = fmtTime(lapA.lap_duration);
  $("#compareBestB").textContent = fmtTime(lapB.lap_duration);
  $("#compareBestDriverA").textContent =
    `${a.name_acronym} · Giro ${lapA.lap_number}`;
  $("#compareBestDriverB").textContent =
    `${b.name_acronym} · Giro ${lapB.lap_number}`;
  $("#compareDelta").textContent = `${Math.abs(delta).toFixed(3)}s`;
  $("#compareWinner").textContent = `Vantaggio ${winner.name_acronym}`;
  $("#compareTopSpeed").textContent = `${Math.max(topA, topB)} km/h`;
  $("#compareTopSpeedDriver").textContent = topDriver.name_acronym;
  $("#compareLegendA").style.setProperty("--colour", colourA);
  $("#compareLegendB").style.setProperty("--colour", colourB);
  $("#compareLegendNameA").textContent = a.name_acronym;
  $("#compareLegendNameB").textContent = b.name_acronym;
  $("#compareSamples").textContent = `${dataA.length + dataB.length} CAMPIONI`;
  drawComparisonSpeed(seriesA, seriesB);
  drawComparisonInputs(seriesA, seriesB);
  drawGhostDelta(ghost);
  updateGhostReadout(0);
  renderComparisonSectors(a, b, lapA, lapB);
  renderComparisonInsight(a, b, seriesA, seriesB, delta);
}

function drawComparisonSpeed(a, b) {
  const max = Math.max(
      350,
      ...a.map((x) => Number(x.speed) || 0),
      ...b.map((x) => Number(x.speed) || 0),
    ),
    pa = comparisonPoints(
      a.map((x) => x.speed),
      max,
      1100,
      280,
    ),
    pb = comparisonPoints(
      b.map((x) => x.speed),
      max,
      1100,
      280,
    );
  $("#comparisonSpeedChart").innerHTML =
    `<defs><linearGradient id="compareArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--compare-a)" stop-opacity=".18"/><stop offset="1" stop-color="var(--compare-a)" stop-opacity="0"/></linearGradient></defs>${[30, 90, 150, 210, 270].map((y) => `<line class="compare-grid" x1="0" y1="${y}" x2="1100" y2="${y}"/>`).join("")}<polygon class="compare-area" points="0,280 ${pa} 1100,280"/><polyline class="compare-line-a" points="${pa}"/><polyline class="compare-line-b" points="${pb}"/>`;
}

function drawComparisonInputs(a, b) {
  const throttleA = comparisonPoints(
      a.map((x) => x.throttle),
      100,
      1100,
      95,
    ),
    throttleB = comparisonPoints(
      b.map((x) => x.throttle),
      100,
      1100,
      95,
    ),
    brakeA = a.map((x) => (Number(x.brake) ? 100 : 0)),
    brakeB = b.map((x) => (Number(x.brake) ? 100 : 0)),
    pba = comparisonPoints(brakeA, 100, 1100, 95)
      .split(" ")
      .map((p) => {
        const [x, y] = p.split(",");
        return `${x},${Number(y) + 110}`;
      })
      .join(" "),
    pbb = comparisonPoints(brakeB, 100, 1100, 95)
      .split(" ")
      .map((p) => {
        const [x, y] = p.split(",");
        return `${x},${Number(y) + 110}`;
      })
      .join(" ");
  $("#comparisonInputChart").innerHTML =
    `<text x="0" y="12" fill="#6d737d" font-size="8">THROTTLE</text><text x="0" y="122" fill="#6d737d" font-size="8">BRAKE</text><line class="compare-grid" x1="0" y1="104" x2="1100" y2="104"/><polyline class="compare-throttle-a" points="${throttleA}"/><polyline class="compare-throttle-b" points="${throttleB}"/><polyline class="compare-brake-a" points="${pba}"/><polyline class="compare-brake-b" points="${pbb}"/>`;
}

function drawGhostDelta(ghost) {
  if (!ghost.length) {
    $("#ghostDeltaChart").innerHTML =
      '<text x="50%" y="50%" fill="#777" text-anchor="middle">Dati insufficienti per il ghost lap</text>';
    return;
  }
  const max = Math.max(100, ...ghost.map((point) => Math.abs(point.deltaMs))),
    points = ghost
      .map(
        (point, index) =>
          `${((index / (ghost.length - 1)) * 1100).toFixed(1)},${(90 + (point.deltaMs / max) * 70).toFixed(1)}`,
      )
      .join(" ");
  $("#ghostDeltaChart").innerHTML =
    `${[25, 55, 90, 125, 155].map((y) => `<line class="compare-grid" x1="0" y1="${y}" x2="1100" y2="${y}"/>`).join("")}<line class="ghost-zero" x1="0" y1="90" x2="1100" y2="90"/><polyline class="ghost-delta-line" points="${points}"/><line id="ghostCursor" class="ghost-cursor" x1="0" y1="10" x2="0" y2="170"/>`;
}

function updateGhostReadout(progress) {
  const ghost = state.comparison.ghost;
  if (!ghost.length) return;
  const point =
      ghost[
        Math.min(ghost.length - 1, Math.round(progress * (ghost.length - 1)))
      ],
    delta = point.deltaMs / 1000,
    label = `${delta >= 0 ? "+" : ""}${delta.toFixed(3)}s`;
  $("#ghostProgress").textContent = `${Math.round(progress * 100)}%`;
  $("#ghostSpeedA").textContent = `${Math.round(point.a.speed)} km/h`;
  $("#ghostSpeedB").textContent = `${Math.round(point.b.speed)} km/h`;
  $("#ghostDelta").textContent = label;
  $("#ghostDeltaNow").textContent = `Δ ${label}`;
  $("#ghostDelta").className = delta <= 0 ? "ahead" : "behind";
  $("#ghostCursor")?.setAttribute("x1", String(progress * 1100));
  $("#ghostCursor")?.setAttribute("x2", String(progress * 1100));
}

function renderComparisonSectors(a, b, lapA, lapB) {
  const sectors = [
    [lapA.duration_sector_1, lapB.duration_sector_1],
    [lapA.duration_sector_2, lapB.duration_sector_2],
    [lapA.duration_sector_3, lapB.duration_sector_3],
  ];
  $("#comparisonSectors").innerHTML = sectors
    .map(([sa, sb], i) => {
      const na = Number(sa),
        nb = Number(sb),
        delta = na - nb;
      return `<div class="comparison-sector-row"><span>SETTORE ${i + 1}</span><b class="comparison-sector-time ${na <= nb ? "winner" : ""}">${fmtTime(sa)}</b><em class="comparison-sector-delta">${Number.isFinite(delta) ? `${Math.abs(delta).toFixed(3)}s` : "—"}</em><b class="comparison-sector-time ${nb < na ? "winner" : ""}">${fmtTime(sb)}</b></div>`;
    })
    .join("");
}

function renderComparisonInsight(a, b, seriesA, seriesB, lapDelta) {
  let maxDiff = 0,
    index = 0;
  seriesA.forEach((x, i) => {
    const diff = (Number(x.speed) || 0) - (Number(seriesB[i]?.speed) || 0);
    if (Math.abs(diff) > Math.abs(maxDiff)) {
      maxDiff = diff;
      index = i;
    }
  });
  const gaining = maxDiff >= 0 ? a : b,
    losing = maxDiff >= 0 ? b : a,
    percent = Math.round((index / (seriesA.length - 1)) * 100),
    overall = lapDelta <= 0 ? a : b;
  $("#comparisonInsight").innerHTML =
    `<b>${esc(overall.name_acronym)}</b> firma il giro migliore. Il vantaggio di velocità più marcato è di <b>${Math.abs(maxDiff).toFixed(0)} km/h</b> per ${esc(gaining.name_acronym)} intorno al <b>${percent}% del giro</b> rispetto a ${esc(losing.name_acronym)}.`;
}

async function loadChampionship() {
  if (!state.session) return;
  const key = state.session.session_key;
  const [dc, tc] = await Promise.all([
    safe("championship_drivers", { session_key: key }),
    safe("championship_teams", { session_key: key }),
  ]);
  $("#driverChamp").innerHTML = rankHtml(dc, "driver");
  $("#teamChamp").innerHTML = rankHtml(tc, "team");
}
function rankHtml(data, type) {
  return data.length
    ? [...data]
        .sort((a, b) => a.position_current - b.position_current)
        .map((x) => {
          const name =
            type === "driver" ? driver(x.driver_number).full_name : x.team_name;
          return `<div class="rank-item"><span>${x.position_current}</span><div><b>${esc(name)}</b><small>Partiva P${esc(x.position_start)}</small></div><strong>${esc(x.points_current)} <small>PT</small></strong></div>`;
        })
        .join("")
    : '<div class="empty">Classifica disponibile solo per sessioni di gara supportate</div>';
}

function setupExplorer() {
  const list = $("#endpointList");
  list.innerHTML = Object.entries(endpointCatalog)
    .map(
      ([k, v]) =>
        `<button class="endpoint-button ${k === "laps" ? "active" : ""}" data-endpoint="${k}"><span>${v.label}</span><code>/${k}</code></button>`,
    )
    .join("");
  list.onclick = (e) => {
    const b = e.target.closest("button");
    if (b) selectEndpoint(b.dataset.endpoint);
  };
  $("#addFilter").onclick = () => addFilter();
  $("#runQuery").onclick = runExplorer;
  $("#downloadJson").onclick = () => download("json");
  $("#downloadCsv").onclick = () => download("csv");
  selectEndpoint("laps");
}
function selectEndpoint(k) {
  state.explorerEndpoint = k;
  $$(".endpoint-button").forEach((b) =>
    b.classList.toggle("active", b.dataset.endpoint === k),
  );
  $("#endpointName").textContent = k;
  $("#endpointDescription").textContent = endpointCatalog[k].desc;
  $("#filterRows").innerHTML = "";
  const sessionScoped = !["meetings", "sessions"].includes(k);
  addFilter(
    sessionScoped ? "session_key" : "year",
    "=",
    sessionScoped ? state.session?.session_key || "latest" : state.year,
  );
}
function addFilter(field = "", op = "=", value = "") {
  const row = document.createElement("div");
  row.className = "filter-row";
  row.innerHTML = `<input list="fieldOptions" class="field" value="${esc(field)}" placeholder="attributo"><select class="operator"><option>=</option><option>&gt;</option><option>&gt;=</option><option>&lt;</option><option>&lt;=</option></select><input class="filter-value" value="${esc(value)}" placeholder="valore"><button title="Rimuovi">×</button>`;
  row.querySelector(".operator").value = op;
  row.querySelector("button").onclick = () => row.remove();
  $("#filterRows").appendChild(row);
  let dl = $("#fieldOptions");
  if (!dl) {
    dl = document.createElement("datalist");
    dl.id = "fieldOptions";
    document.body.appendChild(dl);
  }
  dl.innerHTML = endpointCatalog[state.explorerEndpoint].fields
    .map((f) => `<option value="${f}">`)
    .join("");
}
async function runExplorer() {
  const params = {};
  $$(".filter-row").forEach((r) => {
    const f = r.querySelector(".field").value.trim(),
      o = r.querySelector(".operator").value,
      v = r.querySelector(".filter-value").value.trim();
    if (f && v) params[f + (o === "=" ? "" : o)] = v;
  });
  $("#responseTitle").textContent = "Richiesta in corso…";
  const t = performance.now();
  try {
    const data = await api(state.explorerEndpoint, params);
    state.explorerData = data;
    renderResponse(data);
    $("#responseMeta").textContent =
      `200 OK · ${data.length} RECORD · ${Math.round(performance.now() - t)} MS`;
    $("#responseTitle").textContent =
      endpointCatalog[state.explorerEndpoint].label;
  } catch (e) {
    state.explorerData = [];
    $("#responseTitle").textContent = "Errore richiesta";
    $("#responseMeta").textContent = "ERROR";
    $("#responseTable").innerHTML =
      `<tbody><tr><td class="empty">${esc(e.message)}</td></tr></tbody>`;
  }
}
function renderResponse(data) {
  if (!data.length) {
    $("#responseTable").innerHTML =
      '<tbody><tr><td class="empty">La query non ha restituito record</td></tr></tbody>';
    return;
  }
  const keys = [...new Set(data.slice(0, 50).flatMap(Object.keys))];
  $("#responseTable").innerHTML =
    `<thead><tr>${keys.map((k) => `<th>${esc(k)}</th>`).join("")}</tr></thead><tbody>${data
      .slice(0, 250)
      .map(
        (row) =>
          `<tr>${keys.map((k) => `<td>${esc(typeof row[k] === "object" ? JSON.stringify(row[k]) : row[k])}</td>`).join("")}</tr>`,
      )
      .join("")}</tbody>`;
}
function download(type) {
  if (!state.explorerData.length) return toast("Esegui prima una richiesta");
  let text, mime, ext;
  if (type === "json") {
    text = JSON.stringify(state.explorerData, null, 2);
    mime = "application/json";
    ext = "json";
  } else {
    const keys = [...new Set(state.explorerData.flatMap(Object.keys))],
      q = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
    text = [
      keys.join(","),
      ...state.explorerData.map((r) =>
        keys
          .map((k) => q(typeof r[k] === "object" ? JSON.stringify(r[k]) : r[k]))
          .join(","),
      ),
    ].join("\n");
    mime = "text/csv";
    ext = "csv";
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = `openf1-${state.explorerEndpoint}.${ext}`;
  a.click();
  URL.revokeObjectURL(a.href);
}
function setConnection(mode, text) {
  const el = $(".connection");
  ["error", "loading", "rate-limit", "stale", "empty"].forEach((name) =>
    el.classList.toggle(name, mode === name),
  );
  $("#connectionText").textContent = text;
}
function showError(e) {
  console.error(e);
  toast(e.message || "Errore inatteso");
  $("#eventTitle").textContent = "OpenF1 non raggiungibile";
  $("#eventMeta").textContent =
    "Controlla la connessione o configura un token per i dati live";
}
function showResourceError(error) {
  if (error instanceof RateLimitError) {
    setConnection("rate-limit", "Rate limit OpenF1 · dati in cache mantenuti");
    toast(
      error.retryAfter
        ? `Limite OpenF1: riprova tra ${error.retryAfter}s`
        : "Limite OpenF1: verranno mantenuti i dati già caricati",
    );
    return;
  }
  showError(error);
}
document.addEventListener("DOMContentLoaded", init);
