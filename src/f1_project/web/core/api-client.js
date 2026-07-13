const OPENF1_API = "/api/openf1/";
const inflight = new Map();

export class ApiError extends Error {
  constructor(
    message,
    { code = "api_error", status = 0, retryAfter = null } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export class RateLimitError extends ApiError {
  constructor(message, options = {}) {
    super(message, { ...options, code: "rate_limit" });
    this.name = "RateLimitError";
  }
}

export class NoDataError extends ApiError {
  constructor(message = "Nessun dato disponibile", options = {}) {
    super(message, { ...options, code: "no_data" });
    this.name = "NoDataError";
  }
}

function requestHeaders() {
  const headers = {};
  const token = sessionStorage.getItem("openf1-token");
  if (token) headers["X-OpenF1-Token"] = token;
  return headers;
}

async function request(url) {
  const token = sessionStorage.getItem("openf1-token") || "";
  const key = `${token}\n${url}`;
  if (inflight.has(key)) return inflight.get(key);
  const pending = requestOnce(url);
  inflight.set(key, pending);
  try {
    return await pending;
  } finally {
    inflight.delete(key);
  }
}

async function requestOnce(url) {
  const response = await fetch(url, { headers: requestHeaders() });
  let body;
  try {
    body = await response.json();
  } catch {
    throw new ApiError(`Risposta non valida (${response.status})`, {
      status: response.status,
    });
  }
  if (!response.ok) {
    const error = body?.error;
    const message =
      typeof error === "string"
        ? error
        : error?.message || `OpenF1 ${response.status}`;
    const options = {
      status: response.status,
      code: error?.code,
      retryAfter: error?.retry_after,
    };
    if (response.status === 429 || error?.code === "rate_limit")
      throw new RateLimitError(message, options);
    throw new ApiError(message, options);
  }
  return body;
}

export async function api(endpoint, params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== "" && value !== null && value !== undefined)
      query.append(key, value);
  });
  return request(`${OPENF1_API}${endpoint}?${query}`);
}

export async function aggregateSession(
  sessionKey,
  { live = false, resources = [], allowEmpty = false } = {},
) {
  const query = new URLSearchParams({
    session_key: sessionKey,
    live: live ? "1" : "0",
  });
  const selected = [...new Set(resources)].sort();
  if (selected.length) query.set("resources", selected.join(","));
  const body = await request(`/api/session?${query}`);
  const data = body?.data || {};
  if (
    !allowEmpty &&
    !Object.values(data).some((value) => Array.isArray(value) && value.length)
  ) {
    throw new NoDataError("La sessione non contiene ancora dati utilizzabili.");
  }
  return { ...data, _meta: body?.meta || {} };
}

export async function safe(endpoint, params) {
  try {
    return await api(endpoint, params);
  } catch (error) {
    const level = error instanceof RateLimitError ? "rate limit" : "errore";
    console.warn(`${endpoint}: ${level}`, error);
    return [];
  }
}
