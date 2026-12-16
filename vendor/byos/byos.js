// packages/core/src/storage.ts
function requireStoragePrefix(prefix) {
  if (typeof prefix !== "string" || !prefix.trim() || prefix !== prefix.trim() || prefix.length > 128) {
    throw new TypeError("Storage prefix must be a non-empty, trimmed string of at most 128 characters.");
  }
  return prefix;
}
function resolveStorage(storage) {
  if (storage) return storage;
  const scope = globalThis;
  let session;
  let local;
  try {
    session = scope.sessionStorage;
  } catch {
    session = void 0;
  }
  try {
    local = scope.localStorage;
  } catch {
    local = void 0;
  }
  return { session, local };
}
function safeGet(store, key) {
  try {
    return store ? store.getItem(key) : null;
  } catch {
    return null;
  }
}
function safeSet(store, key, value) {
  try {
    store?.setItem(key, value);
  } catch {
  }
}
function safeRemove(store, key) {
  try {
    store?.removeItem(key);
  } catch {
  }
}

// packages/core/src/effort.ts
var VALID_EFFORTS = /* @__PURE__ */ new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra"
]);
function isReasoningEffort(value) {
  return typeof value === "string" && VALID_EFFORTS.has(value);
}
function supportedEfforts(model) {
  return Array.isArray(model.reasoningEfforts) ? model.reasoningEfforts.map((option) => option.effort).filter(isReasoningEffort) : [];
}
function reasoningEffortOptions(model) {
  return Array.isArray(model.reasoningEfforts) ? model.reasoningEfforts.filter((option) => isReasoningEffort(option.effort)) : [];
}
function createEffortStore(options) {
  const prefix = requireStoragePrefix(options.prefix);
  const key = (provider, model) => `${prefix}${provider}:${model}`;
  const storage = () => resolveStorage(options.storage);
  function read(provider, model) {
    const { local, session } = storage();
    const saved = safeGet(local, key(provider, model.id)) || safeGet(session, key(provider, model.id));
    return isReasoningEffort(saved) && supportedEfforts(model).includes(saved) ? saved : void 0;
  }
  function store(provider, model, effort) {
    const { local, session } = storage();
    safeSet(local, key(provider, model), effort);
    safeSet(session, key(provider, model), effort);
  }
  function clear(provider, model) {
    const { local, session } = storage();
    safeRemove(local, key(provider, model));
    safeRemove(session, key(provider, model));
  }
  function resolve(provider, model) {
    const supported = supportedEfforts(model);
    const saved = read(provider, model);
    if (saved) return saved;
    const recommendation = options.recommend?.(provider, model.id);
    if (recommendation && supported.includes(recommendation)) return recommendation;
    if (model.defaultReasoningEffort && supported.includes(model.defaultReasoningEffort)) return model.defaultReasoningEffort;
    return "";
  }
  return { key, read, store, clear, resolve };
}

// packages/core/src/model-catalog.ts
var MAX_CACHED_MODELS = 120;
function isUsableModelId(id) {
  return typeof id === "string" && id.trim().length > 0 && id.length <= 128 && !/\s/.test(id);
}
function parseModelCatalog(raw) {
  if (!raw) return void 0;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return void 0;
  }
  if (!Array.isArray(parsed)) return void 0;
  const models = parsed.filter((entry) => Boolean(entry) && typeof entry === "object" && isUsableModelId(entry.id)).map((entry) => {
    const row = entry;
    const model = { id: row.id, name: typeof row.name === "string" && row.name ? row.name : row.id };
    if (row.hidden === true) model.hidden = true;
    if (Array.isArray(row.reasoningEfforts)) model.reasoningEfforts = row.reasoningEfforts.filter((value) => Boolean(value) && isReasoningEffort(value.effort)).map((value) => ({ effort: value.effort, ...typeof value.description === "string" ? { description: value.description } : {} }));
    if (isReasoningEffort(row.defaultReasoningEffort)) model.defaultReasoningEffort = row.defaultReasoningEffort;
    return model;
  });
  return models.length ? models : void 0;
}
function createModelCatalogCache(options) {
  const prefix = requireStoragePrefix(options.prefix);
  const key = (provider) => `${prefix}${provider}`;
  return {
    read(provider) {
      return parseModelCatalog(safeGet(resolveStorage(options.storage).local, key(provider)));
    },
    store(provider, models) {
      if (!models.length) return;
      safeSet(resolveStorage(options.storage).local, key(provider), JSON.stringify(models.slice(0, MAX_CACHED_MODELS)));
    }
  };
}
function pickerModels(models, selection, live) {
  if (live || !isUsableModelId(selection) || models.some((model) => model.id === selection)) return models;
  return [...models, { id: selection, name: selection }];
}

// packages/core/src/credential-vault.ts
function restore(storage, key, value) {
  try {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {
  }
}
function createCredentialVault(options) {
  const prefix = requireStoragePrefix(options.prefix);
  const tokenKey = (provider) => `${prefix}${provider}`;
  const refreshKey = (provider) => `${tokenKey(provider)}:refresh`;
  const areas = () => resolveStorage(options.storage);
  function targetStorage(where) {
    const area = where === "browser" ? areas().local : areas().session;
    if (!area) throw new Error("Browser storage is unavailable, so this sign-in cannot be kept.");
    return area;
  }
  function snapshot(area, tokenKey2, grantKey) {
    if (!area) return void 0;
    try {
      return { area, tokenKey: tokenKey2, grantKey, token: area.getItem(tokenKey2), grant: area.getItem(grantKey) };
    } catch {
      return void 0;
    }
  }
  function rollback(snapshots) {
    for (const prior of snapshots) if (prior) {
      restore(prior.area, prior.tokenKey, prior.token);
      restore(prior.area, prior.grantKey, prior.grant);
    }
  }
  function read(provider) {
    const { session, local } = areas();
    return safeGet(session, tokenKey(provider)) ?? safeGet(local, tokenKey(provider)) ?? "";
  }
  function persistence(provider) {
    const { session, local } = areas();
    return safeGet(session, tokenKey(provider)) ? "session" : safeGet(local, tokenKey(provider)) ? "browser" : "session";
  }
  function store(provider, value, where) {
    const token = value.trim();
    const { session, local } = areas();
    const key = tokenKey(provider);
    const grantKey = refreshKey(provider);
    const target = targetStorage(where);
    const prior = snapshot(target, key, grantKey);
    if (!prior) throw new Error("Browser storage is unavailable, so this sign-in cannot be kept.");
    const other = where === "browser" ? session : local;
    const snapshots = [prior, ...other && other !== target ? [snapshot(other, key, grantKey)] : []];
    try {
      if (token) {
        target.setItem(key, token);
        if (target.getItem(key) !== token) throw new Error("Browser storage did not preserve the sign-in.");
        target.removeItem(grantKey);
      } else {
        target.removeItem(key);
        target.removeItem(grantKey);
      }
      if (other && other !== target) {
        const otherSnapshot = snapshots[1];
        if (otherSnapshot) {
          other.removeItem(key);
          other.removeItem(grantKey);
        } else {
          safeRemove(other, key);
          safeRemove(other, grantKey);
        }
      }
    } catch (error) {
      rollback(snapshots);
      throw error;
    }
  }
  function readRefresh(provider) {
    const { session, local } = areas();
    const raw = safeGet(session, refreshKey(provider)) ?? safeGet(local, refreshKey(provider));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed?.refreshToken) return null;
      return { refreshToken: parsed.refreshToken, expiresAt: typeof parsed.expiresAt === "number" ? parsed.expiresAt : void 0 };
    } catch {
      return null;
    }
  }
  function storeRefresh(provider, record, where) {
    const { session, local } = areas();
    const key = tokenKey(provider);
    const grantKey = refreshKey(provider);
    const target = targetStorage(where);
    const prior = snapshot(target, key, grantKey);
    if (!prior) throw new Error("Browser storage is unavailable, so this sign-in cannot be kept.");
    const other = where === "browser" ? session : local;
    const snapshots = [prior, ...other && other !== target ? [snapshot(other, key, grantKey)] : []];
    try {
      if (record?.refreshToken) target.setItem(grantKey, JSON.stringify(record));
      else target.removeItem(grantKey);
      if (record?.refreshToken && target.getItem(grantKey) !== JSON.stringify(record)) {
        throw new Error("Browser storage did not preserve the sign-in.");
      }
      if (other && other !== target) {
        const otherSnapshot = snapshots[1];
        if (otherSnapshot) other.removeItem(grantKey);
        else safeRemove(other, grantKey);
      }
    } catch (error) {
      rollback(snapshots);
      throw error;
    }
  }
  function clearRefresh(provider) {
    const { session, local } = areas();
    safeRemove(session, refreshKey(provider));
    safeRemove(local, refreshKey(provider));
  }
  function clear(provider) {
    const { session, local } = areas();
    safeRemove(session, tokenKey(provider));
    safeRemove(local, tokenKey(provider));
    clearRefresh(provider);
  }
  function setPersistence(provider, where) {
    const { session, local } = areas();
    const key = tokenKey(provider);
    const grantKey = refreshKey(provider);
    const source = safeGet(session, key) !== null ? session : safeGet(local, key) !== null ? local : null;
    if (!source) return;
    const target = where === "browser" ? local : session;
    if (!target) throw new Error("Browser storage is unavailable, so this sign-in cannot be kept.");
    if (source === target) return;
    const token = source.getItem(key);
    if (token === null) return;
    const grant = safeGet(session, grantKey) ?? safeGet(local, grantKey);
    const targetPrior = snapshot(target, key, grantKey);
    if (!targetPrior) throw new Error("Browser storage is unavailable, so this sign-in cannot be kept.");
    const sourcePrior = snapshot(source, key, grantKey);
    if (!sourcePrior) throw new Error("Browser storage is unavailable, so this sign-in cannot be kept.");
    try {
      target.setItem(key, token);
      if (grant === null) target.removeItem(grantKey);
      else target.setItem(grantKey, grant);
      if (target.getItem(key) !== token || target.getItem(grantKey) !== grant) {
        throw new Error("Browser storage did not preserve the sign-in.");
      }
      source.removeItem(grantKey);
      source.removeItem(key);
    } catch (error) {
      rollback([targetPrior, sourcePrior]);
      throw error;
    }
  }
  return { read, persistence, store, clear, setPersistence, readRefresh, storeRefresh, clearRefresh };
}
function tokenNeedsRefresh(expiresAt, skewMs, now = Date.now()) {
  return Boolean(expiresAt && expiresAt - now <= skewMs);
}

// packages/core/src/codex-client.ts
var CODEX_CLIENT_VERSION = "0.161.0";
var CODEX_ACCOUNT_CATALOG_URL = `https://chatgpt.com/backend-api/codex/models?client_version=${CODEX_CLIENT_VERSION}`;

// packages/core/src/claude-oauth.ts
var CLAUDE_OAUTH_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
var CLAUDE_AUTHORIZE_URL = "https://claude.com/cai/oauth/authorize";
var CLAUDE_TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
var CLAUDE_OAUTH_SCOPE = "user:profile user:inference";
var CLAUDE_BROWSER_OAUTH_SCOPE = "user:inference";
var CLAUDE_PASTE_REDIRECT_URI = "https://platform.claude.com/oauth/code/callback";
var CLAUDE_OAUTH_BETA = "oauth-2025-04-20,claude-code-20250219";
var CLAUDE_CODE_SYSTEM_PREFIX = "You are Claude Code, Anthropic's official CLI for Claude.";
function claudeAuthorizeUrl(params) {
  const url = new URL(CLAUDE_AUTHORIZE_URL);
  const query = {
    code: "true",
    client_id: CLAUDE_OAUTH_CLIENT_ID,
    response_type: "code",
    redirect_uri: params.redirectUri,
    scope: params.scope ?? CLAUDE_OAUTH_SCOPE,
    code_challenge: params.challenge,
    code_challenge_method: "S256",
    state: params.state
  };
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.href;
}
function readClaudePastedCode(pasted, expectedState) {
  if (typeof pasted !== "string") return { error: "missing" };
  const text = pasted.replace(/\s+/g, "");
  let code;
  let state;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      code = url.searchParams.get("code") ?? void 0;
      state = url.searchParams.get("state") ?? (url.hash.length > 1 ? url.hash.slice(1) : void 0);
    } catch {
      return { error: "missing" };
    }
  } else {
    const hash = text.indexOf("#");
    code = hash < 0 ? text : text.slice(0, hash);
    state = hash < 0 ? void 0 : text.slice(hash + 1);
  }
  if (!code || code.length > 4096) return { error: "missing" };
  if (state === void 0 && /^\d{1,10}$/.test(code)) return { error: "email-login-code" };
  if (state && state !== expectedState) return { error: "state-mismatch" };
  return { code };
}
function parseClaudePastedCode(pasted, expectedState) {
  const read = readClaudePastedCode(pasted, expectedState);
  return "code" in read ? read.code : void 0;
}
async function claudeCodeChallenge(verifier) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function classifyClaudeRefreshFailure(status) {
  return status === 400 || status === 401 ? "reconnect" : "transient";
}
function buildClaudeTokenRequest(request) {
  if (request.kind === "authorization_code") {
    return {
      grant_type: "authorization_code",
      code: request.code,
      state: request.state,
      client_id: CLAUDE_OAUTH_CLIENT_ID,
      redirect_uri: request.redirectUri,
      code_verifier: request.verifier
    };
  }
  return { grant_type: "refresh_token", refresh_token: request.refreshToken, client_id: CLAUDE_OAUTH_CLIENT_ID };
}
var EXCHANGE_KEYS = ["client_id", "code", "code_verifier", "grant_type", "redirect_uri", "state"];
var REFRESH_KEYS = ["client_id", "grant_type", "refresh_token"];
function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function grantText(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= 4096 && !/[\s\u0000-\u001f\u007f]/.test(value);
}
function base64urlText(value) {
  return typeof value === "string" && value.length >= 43 && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
}
function validateClaudeTokenRequest(value) {
  if (!isPlainObject(value)) return void 0;
  const keys = Object.keys(value).sort();
  const same = (expected) => keys.length === expected.length && keys.every((key, index) => key === expected[index]);
  if (value.client_id !== CLAUDE_OAUTH_CLIENT_ID) return void 0;
  if (value.grant_type === "authorization_code" && same(EXCHANGE_KEYS)) {
    if (value.redirect_uri !== CLAUDE_PASTE_REDIRECT_URI) return void 0;
    if (!grantText(value.code) || !base64urlText(value.state) || !base64urlText(value.code_verifier)) return void 0;
    return buildClaudeTokenRequest({
      kind: "authorization_code",
      code: value.code,
      state: value.state,
      verifier: value.code_verifier,
      redirectUri: CLAUDE_PASTE_REDIRECT_URI
    });
  }
  if (value.grant_type === "refresh_token" && same(REFRESH_KEYS)) {
    if (!grantText(value.refresh_token)) return void 0;
    return buildClaudeTokenRequest({ kind: "refresh_token", refreshToken: value.refresh_token });
  }
  return void 0;
}
function shortText(value, max) {
  return typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
}
function filterClaudeTokenResponse(payload) {
  if (!isPlainObject(payload) || !shortText(payload.access_token, 32768)) return void 0;
  const email = isPlainObject(payload.account) && shortText(payload.account.email_address, 256) ? payload.account.email_address : void 0;
  return {
    access_token: payload.access_token,
    ...shortText(payload.refresh_token, 32768) ? { refresh_token: payload.refresh_token } : {},
    ...typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in) && payload.expires_in > 0 ? { expires_in: payload.expires_in } : {},
    ...shortText(payload.token_type, 64) ? { token_type: payload.token_type } : {},
    ...shortText(payload.scope, 512) ? { scope: payload.scope } : {},
    ...email ? { account: { email_address: email } } : {}
  };
}

// packages/core/src/refresh-lock.ts
async function waitForCaller(promise, signal) {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    signal.addEventListener("abort", aborted, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}
function createCredentialRefresher(options) {
  let inflight;
  return {
    async refreshed(token, refresh, signal) {
      const run = async () => {
        const latest = options.readCredential();
        if (latest !== token) {
          if (!latest) throw options.reconnectError();
          return latest;
        }
        const next = await refresh();
        const afterRefresh = options.readCredential();
        if (afterRefresh !== token) {
          if (!afterRefresh) throw options.reconnectError();
          return afterRefresh;
        }
        options.saveCredential(next);
        return next;
      };
      inflight ??= (globalThis.navigator?.locks ? globalThis.navigator.locks.request(options.lockName, { mode: "exclusive" }, run) : run()).finally(() => {
        inflight = void 0;
      });
      return waitForCaller(inflight, signal);
    }
  };
}

// packages/core/src/xai-oauth.ts
var XAI_OAUTH_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
var XAI_DEVICE_CODE_URL = "https://auth.x.ai/oauth2/device/code";
var XAI_TOKEN_URL = "https://auth.x.ai/oauth2/token";
var XAI_OAUTH_SCOPE = "openid profile email offline_access grok-cli:access api:access";
var XAI_DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
var XAI_REFRESH_WINDOW_MS = 3e5;
var XAI_DEFAULT_LIFETIME_SECONDS = 3600;
var XAI_DEVICE_MAX_WAIT_SECONDS = 900;
var XAI_DEVICE_DEFAULT_EXPIRES_SECONDS = 300;
var XAI_SLOW_DOWN_SECONDS = 5;
var MAX_LIFETIME_SECONDS = 365 * 24 * 60 * 60;
var MAX_TOKEN_LENGTH = 32768;
var XAI_DEVICE_CODE_CONFIG = {
  deviceCodeUrl: XAI_DEVICE_CODE_URL,
  tokenUrl: XAI_TOKEN_URL,
  clientId: XAI_OAUTH_CLIENT_ID,
  scope: XAI_OAUTH_SCOPE
};
var XAI_FORM_HEADERS = {
  "Content-Type": "application/x-www-form-urlencoded",
  Accept: "application/json"
};
function xaiTokenRequestFields(request) {
  switch (request.kind) {
    case "device_start":
      return [["client_id", XAI_OAUTH_CLIENT_ID], ["scope", XAI_OAUTH_SCOPE]];
    case "device_code":
      return [["grant_type", XAI_DEVICE_CODE_GRANT], ["client_id", XAI_OAUTH_CLIENT_ID], ["device_code", request.deviceCode]];
    case "refresh_token":
      return [["grant_type", "refresh_token"], ["refresh_token", request.refreshToken], ["client_id", XAI_OAUTH_CLIENT_ID]];
  }
}
function xaiFormBody(request) {
  return new URLSearchParams(xaiTokenRequestFields(request)).toString();
}
function xaiTokenUrl(request) {
  return request.kind === "device_start" ? XAI_DEVICE_CODE_URL : XAI_TOKEN_URL;
}
function isPlainObject2(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function tokenText(value) {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_TOKEN_LENGTH && !/[\u0000-\u001f\u007f]/.test(value);
}
function seconds(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
function parseXaiTokenResponse(payload, options) {
  if (!isPlainObject2(payload) || !tokenText(payload.access_token)) return void 0;
  const lifetime = Math.min(seconds(payload.expires_in) ?? XAI_DEFAULT_LIFETIME_SECONDS, MAX_LIFETIME_SECONDS);
  const refreshToken = tokenText(payload.refresh_token) ? payload.refresh_token : options.previousRefreshToken;
  return {
    accessToken: payload.access_token,
    ...refreshToken ? { refreshToken } : {},
    ...tokenText(payload.id_token) ? { idToken: payload.id_token } : {},
    expiresAt: options.now + lifetime * 1e3
  };
}
function safeHttpsUri(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048 || value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}
function parseXaiDeviceStart(payload, now) {
  if (!isPlainObject2(payload)) return void 0;
  const { device_code: deviceCode, user_code: userCode, verification_uri: verificationUri, verification_uri_complete: complete } = payload;
  if (!tokenText(deviceCode) || !tokenText(userCode) || userCode.length > 256 || !safeHttpsUri(verificationUri)) return void 0;
  const interval = seconds(payload.interval);
  const expires = Math.min(seconds(payload.expires_in) ?? XAI_DEVICE_DEFAULT_EXPIRES_SECONDS, XAI_DEVICE_MAX_WAIT_SECONDS);
  return {
    deviceCode,
    userCode,
    verificationUri,
    ...safeHttpsUri(complete) ? { verificationUriComplete: complete } : {},
    intervalSeconds: Math.max(1, interval ?? 5),
    expiresAt: now + expires * 1e3
  };
}
function classifyXaiPollError(_status, body) {
  const code = isPlainObject2(body) && typeof body.error === "string" ? body.error : "";
  switch (code) {
    case "authorization_pending":
      return "pending";
    case "slow_down":
      return "slow_down";
    case "access_denied":
    case "authorization_denied":
      return "declined";
    case "expired_token":
      return "expired";
    default:
      return "failed";
  }
}
function classifyXaiRefreshFailure(status) {
  return status === 400 || status === 401 ? "reconnect" : "transient";
}

// packages/core/src/credential-mode.ts
var CREDENTIAL_MODES = ["subscription-and-api-key", "subscription", "api-key"];
var DEFAULT_CREDENTIAL_MODE = "subscription-and-api-key";
function isCredentialMode(value) {
  return typeof value === "string" && CREDENTIAL_MODES.includes(value);
}
function parseCredentialMode(value, fallback = DEFAULT_CREDENTIAL_MODE) {
  return isCredentialMode(value) ? value : fallback;
}
function credentialKind(method) {
  return method.kind === "api-key" ? "api-key" : "subscription";
}
function allowsCredentialKind(mode, kind) {
  return mode === "subscription-and-api-key" || mode === kind;
}
function allowsSignInMethod(mode, method) {
  return allowsCredentialKind(mode, credentialKind(method));
}
function signInMethodsFor(methods, mode) {
  return methods.filter((method) => allowsSignInMethod(mode, method));
}
function providersForCredentialMode(providers, mode) {
  return providers.flatMap((provider) => {
    if (provider.signIn.length === 0) return [provider];
    const signIn = signInMethodsFor(provider.signIn, mode);
    if (signIn.length === 0) return [];
    return [signIn.length === provider.signIn.length ? provider : { ...provider, signIn }];
  });
}
var CredentialModeError = class extends Error {
  mode;
  kind;
  constructor(mode, kind) {
    super(kind === "api-key" ? "API keys are turned off in this app." : "Subscription sign-in is turned off in this app.");
    this.name = "CredentialModeError";
    this.mode = mode;
    this.kind = kind;
  }
};
function assertCredentialAllowed(mode, kind) {
  if (!allowsCredentialKind(mode, kind)) throw new CredentialModeError(mode, kind);
}

// packages/core/src/provider-busy.ts
var BUSY_POLICY = {
  busyStatuses: [429, 503, 529],
  backoffSeconds: [2, 6],
  /** Longest wait a foreground request sits through before asking again. */
  waitLimitSeconds: 20,
  /** Cooldown after a 429 that does not say how long to wait. */
  defaultCooldownSeconds: 60,
  /** A reset further out than this reads as a plan limit with a time, not "try again in N minutes". */
  planLimitMessageAfterSeconds: 15 * 60,
  lostConnectionRetrySeconds: [0.5, 2]
};
var nowSeconds = () => Date.now() / 1e3;
function header(headers3, name) {
  if (!headers3) return void 0;
  if (typeof headers3.get === "function") {
    return headers3.get(name)?.trim() || void 0;
  }
  const record = headers3;
  const key = Object.keys(record).find((k) => k.toLowerCase() === name);
  return key ? record[key]?.trim() || void 0 : void 0;
}
var finiteNumber = (value) => {
  if (value === void 0 || value === "") return void 0;
  const number = Number(value);
  return Number.isFinite(number) ? number : void 0;
};
function busySignal(headers3, now = nowSeconds()) {
  const retryAfter = finiteNumber(header(headers3, "retry-after"));
  const reset = finiteNumber(header(headers3, "anthropic-ratelimit-unified-reset"));
  return {
    retryAfterSeconds: retryAfter !== void 0 && retryAfter >= 0 ? retryAfter : void 0,
    resetsAt: reset !== void 0 && reset > now ? reset : void 0,
    planLimitReached: header(headers3, "anthropic-ratelimit-unified-status")?.toLowerCase() === "rejected"
  };
}
function busyWaitSeconds(signal, now = nowSeconds()) {
  const untilReset = signal.resetsAt !== void 0 ? Math.max(0, signal.resetsAt - now) : void 0;
  if (signal.planLimitReached && untilReset !== void 0) return untilReset;
  return signal.retryAfterSeconds ?? untilReset;
}
function providerErrorEnvelope(body) {
  let payload = body;
  if (typeof body === "string") {
    try {
      payload = JSON.parse(body);
    } catch {
      return {};
    }
  }
  if (!payload || typeof payload !== "object") return {};
  const error = payload.error;
  if (typeof error === "string") return { message: error };
  if (!error || typeof error !== "object") return {};
  const { type, message } = error;
  return { type: typeof type === "string" ? type : void 0, message: typeof message === "string" ? message : void 0 };
}
function isInformativeErrorDetail(detail) {
  const trimmed = detail?.trim() ?? "";
  return [...trimmed].length > 10 && trimmed.toLowerCase() !== "error";
}
var informativeDetail = (body) => {
  const message = providerErrorEnvelope(body).message?.trim();
  return isInformativeErrorDetail(message) ? message : void 0;
};
var clip = (text, length) => {
  const chars = [...text];
  return chars.length > length ? `${chars.slice(0, length).join("")}\u2026` : text;
};
function isRefusal429(body, signal) {
  return informativeDetail(body) === void 0 && signal.retryAfterSeconds === void 0 && signal.resetsAt === void 0 && !signal.planLimitReached;
}
var formatReset = (resetsAt, now) => {
  const at = new Date(resetsAt * 1e3);
  const time = at.toLocaleTimeString(void 0, { hour: "numeric", minute: "2-digit" });
  if (at.toDateString() === new Date(now * 1e3).toDateString()) return `at ${time}`;
  return `on ${at.toLocaleDateString(void 0, { weekday: "long" })} at ${time}`;
};
function rateLimitMessage(provider, body, signal, options = {}) {
  const now = options.now ?? nowSeconds();
  const wait = busyWaitSeconds(signal, now);
  if (signal.resetsAt !== void 0 && (signal.planLimitReached || (wait ?? 0) > BUSY_POLICY.planLimitMessageAfterSeconds)) {
    const when = (options.formatReset ?? formatReset)(signal.resetsAt, now);
    const note = provider.sharedLimitNote ? ` ${provider.sharedLimitNote}` : "";
    return `You've reached your ${provider.name} plan's usage limit. It resets ${when}.${note}`;
  }
  let message;
  if (wait !== void 0 && wait > 0) {
    const minutes = Math.max(1, Math.ceil(wait / 60));
    message = `${provider.name} has hit your account's rate limit. Try again in ${minutes === 1 ? "a minute" : `${minutes} minutes`}.`;
  } else {
    message = `${provider.name} has hit your account's rate limit for the moment. Try again in a minute.`;
  }
  const detail = informativeDetail(body);
  if (detail && !detail.toLowerCase().includes("would exceed your account's rate limit")) message += ` (${clip(detail, 160)})`;
  return message;
}
var overloadedMessage = (provider) => `${provider.name} is overloaded right now. Try again in a minute.`;
var emptyResponseMessage = (provider) => `${provider.name} sent back an empty answer. Try again.`;
function providerErrorMessage(provider, status, body, headers3, options = {}) {
  const now = options.now ?? nowSeconds();
  const { name } = provider;
  const unavailable = `${name} is temporarily unavailable. Try again shortly.`;
  switch (true) {
    case status === 401:
      return provider.credential === "subscription" ? `${name} sign-in expired. Sign in again in Settings.` : `${name} rejected the API key. Check it in Settings.`;
    case (status === 402 || status === 403): {
      const detail2 = informativeDetail(body);
      return detail2 ? `${name} refused this request (${status}): ${clip(detail2, 240)}` : `Your ${name} plan doesn't allow this request.`;
    }
    case status === 429: {
      const signal = busySignal(headers3, now);
      if (isRefusal429(body, signal)) {
        const next = provider.credential === "subscription" ? `sign in to ${name} again in Settings` : "check your account in Settings";
        return `${name} turned down this request without saying why (429). Try another model, or ${next}.`;
      }
      return rateLimitMessage(provider, body, signal, { ...options, now });
    }
    case (status >= 500 && status <= 599):
      return unavailable;
  }
  const envelope = providerErrorEnvelope(body);
  if (envelope.type === "overloaded_error") return unavailable;
  const detail = envelope.message?.trim();
  if (isInformativeErrorDetail(detail)) return `${name} couldn't run this request: ${clip(detail, 240)}`;
  return `${name} request failed (${status}). Try again.`;
}
function decideBusy(input) {
  const { status, body, attempt } = input;
  if (status >= 200 && status < 300) return { action: "success" };
  if (!BUSY_POLICY.busyStatuses.includes(status)) return { action: "return" };
  const now = input.now ?? nowSeconds();
  const signal = busySignal(input.headers, now);
  if (status === 429 && isRefusal429(body, signal)) return { action: "return" };
  const wait = busyWaitSeconds(signal, now);
  const backoff = (input.lane ?? "foreground") === "foreground" ? BUSY_POLICY.backoffSeconds : [];
  const canRetry = attempt < backoff.length && !signal.planLimitReached && (wait ?? 0) <= BUSY_POLICY.waitLimitSeconds;
  if (canRetry) return { action: "retry", waitSeconds: Math.max(wait ?? 0, backoff[attempt]) };
  if (status === 429) {
    return {
      action: "fail",
      message: rateLimitMessage(input.provider, body, signal, { ...input, now }),
      cooldownSeconds: wait ?? BUSY_POLICY.defaultCooldownSeconds
    };
  }
  return { action: "fail", message: overloadedMessage(input.provider) };
}
var BusyCooldowns = class {
  limits = /* @__PURE__ */ new Map();
  /** Seconds left on `key`'s cooldown and the message it ended with. */
  get(key, now = nowSeconds()) {
    const limit = this.limits.get(key);
    if (!limit) return void 0;
    if (limit.until <= now) {
      this.limits.delete(key);
      return void 0;
    }
    return { remainingSeconds: limit.until - now, message: limit.message };
  }
  /** Starts or extends a cooldown; a shorter one never cuts a longer one short. */
  record(key, seconds2, message, now = nowSeconds()) {
    const until = now + seconds2;
    const existing = this.limits.get(key);
    if (!existing || existing.until < until) this.limits.set(key, { until, message });
  }
  clear(key) {
    this.limits.delete(key);
  }
};
var busyCooldowns = new BusyCooldowns();
var ProviderBusyError = class extends Error {
  retryAfterSeconds;
  constructor(message, retryAfterSeconds) {
    super(message);
    this.name = "ProviderBusyError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
};
var sleep = (seconds2, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", abort);
    resolve();
  }, seconds2 * 1e3);
  const abort = () => {
    clearTimeout(timer);
    reject(signal.reason);
  };
  signal?.addEventListener("abort", abort, { once: true });
});
function isLostConnection(error) {
  const codes = ["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CLOSED"];
  for (let current = error, depth = 0; current && typeof current === "object" && depth < 4; depth++) {
    const code = current.code;
    if (typeof code === "string" && codes.includes(code)) return true;
    current = current.cause;
  }
  return false;
}
async function retryingLostConnection(send, options = {}) {
  const delays = options.delaysSeconds ?? BUSY_POLICY.lostConnectionRetrySeconds;
  const isLost = options.isLost ?? isLostConnection;
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      if (!isLost(error) || attempt >= delays.length || options.signal?.aborted) throw error;
      await sleep(delays[attempt], options.signal);
    }
  }
}
async function sendRetryingWhenBusy(send, options) {
  const key = options.key ?? options.provider.name;
  const cooldowns = options.cooldowns ?? busyCooldowns;
  const lane = options.lane ?? "foreground";
  const wait = options.wait ?? ((seconds2) => sleep(seconds2, options.signal));
  const cooling = cooldowns.get(key);
  if (cooling) {
    if (lane === "background" || cooling.remainingSeconds > BUSY_POLICY.waitLimitSeconds) {
      throw new ProviderBusyError(cooling.message, cooling.remainingSeconds);
    }
    await wait(cooling.remainingSeconds);
  }
  for (let attempt = 0; ; attempt++) {
    const response = await retryingLostConnection(send, { signal: options.signal });
    if (response.ok) {
      cooldowns.clear(key);
      return response;
    }
    if (!BUSY_POLICY.busyStatuses.includes(response.status)) return response;
    const body = await response.clone().text().catch(() => "");
    const decision = decideBusy({ provider: options.provider, status: response.status, headers: response.headers, body, attempt, lane, formatReset: options.formatReset });
    switch (decision.action) {
      case "success":
      case "return":
        return response;
      case "retry":
        await response.body?.cancel().catch(() => void 0);
        await wait(decision.waitSeconds);
        continue;
      case "fail":
        if (decision.cooldownSeconds !== void 0) cooldowns.record(key, decision.cooldownSeconds, decision.message);
        throw new ProviderBusyError(decision.message, decision.cooldownSeconds);
    }
  }
}

// packages/core/src/claude-request.ts
function claudeModelVersion(model) {
  const parts = model.toLowerCase().split("-");
  if (parts.shift() !== "claude") return void 0;
  if (parts[0] !== void 0 && !/^\d+$/.test(parts[0])) parts.shift();
  if (!/^\d+$/.test(parts[0] ?? "")) return void 0;
  const next = parts[1];
  const minor = next !== void 0 && next.length <= 2 && /^\d+$/.test(next) ? Number(next) : 0;
  return { major: Number(parts[0]), minor };
}
function claudeAcceptsTemperature(model) {
  const version = claudeModelVersion(model);
  if (!version) return false;
  return version.major < 4 || version.major === 4 && version.minor <= 6;
}
function claudeThinksByDefault(model) {
  return (claudeModelVersion(model)?.major ?? 0) >= 5;
}
var CLAUDE_THINKING_MAX_TOKENS_FLOOR = 4096;
var CLAUDE_DEFAULT_TEMPERATURE = 0.2;
function claudeSystem(instructions, subscription) {
  if (!subscription) return instructions;
  return [{ type: "text", text: CLAUDE_CODE_SYSTEM_PREFIX }, ...instructions ? [{ type: "text", text: instructions }] : []];
}
function shapeClaudeBody(input) {
  const body = {
    model: input.model,
    system: claudeSystem(input.instructions ?? "", input.subscription),
    messages: input.messages,
    max_tokens: input.maxTokens
  };
  if (input.stream) body.stream = true;
  if (claudeAcceptsTemperature(input.model) && !input.effort) body.temperature = input.temperature ?? CLAUDE_DEFAULT_TEMPERATURE;
  if (input.effort) {
    body.thinking = { type: "adaptive" };
    body.output_config = { effort: input.effort };
  } else if (claudeThinksByDefault(input.model)) {
    body.output_config = { effort: "low" };
  }
  if (input.effort || claudeThinksByDefault(input.model)) body.max_tokens = Math.max(input.maxTokens, CLAUDE_THINKING_MAX_TOKENS_FLOOR);
  if (input.tools?.length) body.tools = input.tools;
  return body;
}
function claudeEmptyResponseMessage(stopReason) {
  switch (stopReason) {
    case "max_tokens":
      return "Claude ran out of room before it wrote an answer. Try again, or ask a narrower question.";
    case "refusal":
      return "Claude declined to answer this. Try rephrasing the question.";
    default:
      return "The Claude response was empty.";
  }
}

// packages/core/src/chatgpt-responses.ts
function chatGPTResponsesInput(turns) {
  return turns.filter((turn) => turn.role !== "system").map((turn) => {
    const assistant = turn.role === "assistant";
    return { role: assistant ? "assistant" : "user", content: [{ type: assistant ? "output_text" : "input_text", text: turn.content ?? "" }] };
  });
}
function shapeChatGPTBody(input) {
  const system = input.turns.find((turn) => turn.role === "system" && turn.content)?.content ?? input.instructions ?? "";
  return { model: input.model, instructions: system, input: chatGPTResponsesInput(input.turns), store: false, stream: true };
}
function chatGPTOutputText(response) {
  const output = response?.output;
  if (!Array.isArray(output)) return "";
  return output.flatMap((item) => Array.isArray(item?.content) ? item.content : []).filter((part) => part?.type === "output_text").map((part) => part.text).filter((text) => typeof text === "string").join("");
}
var ChatGPTResponseError = class extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
    this.name = "ChatGPTResponseError";
  }
  code;
};
var PLAN_MESSAGES = {
  subscription_sharing_usage_limit_exceeded: (app) => `Your ChatGPT plan's limit for ${app} is used up. Raise it in ChatGPT's usage settings or wait for it to reset.`,
  subscription_sharing_user_not_eligible: () => "This ChatGPT account's plan can't be used in other apps. Plus and Pro plans can.",
  subscription_sharing_usage_unavailable: () => "ChatGPT plan usage is unavailable right now. Try again shortly.",
  subscription_sharing_user_unavailable: () => "ChatGPT plan usage is unavailable right now. Try again shortly.",
  subscription_sharing_invalid_user: () => "ChatGPT needs you to sign in again. Open Settings to reconnect.",
  chatpass_v2_scope_not_authorized: () => "ChatGPT needs you to sign in again. Open Settings to reconnect.",
  chatpass_v2_invalid_authorization_context: () => "ChatGPT needs you to sign in again. Open Settings to reconnect."
};
function chatGPTFriendlyError(code, message, appName = "this app") {
  const known = code ? PLAN_MESSAGES[code] : void 0;
  if (known) return known(appName);
  if (message) return `ChatGPT couldn't run this request: ${message.length > 240 ? `${message.slice(0, 240)}\u2026` : message}`;
  return "ChatGPT couldn't run this request. Try again.";
}
var ChatGPTResponsesStream = class {
  constructor(appName = "this app") {
    this.appName = appName;
  }
  appName;
  text = "";
  completed = false;
  /** Takes one SSE line; returns true when the response is complete. Throws ChatGPTResponseError on failure. */
  consume(line) {
    if (!line.startsWith("data:")) return false;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") return false;
    let event;
    try {
      const parsed = JSON.parse(payload);
      if (!parsed || typeof parsed !== "object") return false;
      event = parsed;
    } catch {
      return false;
    }
    const response = event.response;
    switch (event.type) {
      case "response.output_text.delta":
        if (typeof event.delta === "string") this.text += event.delta;
        return false;
      case "response.completed":
        if (!this.text && response) this.text = chatGPTOutputText(response);
        this.completed = true;
        return true;
      case "response.incomplete": {
        if (!this.text && response) this.text = chatGPTOutputText(response);
        if (!this.text) {
          const reason = response?.incomplete_details?.reason;
          throw new ChatGPTResponseError(`ChatGPT stopped before answering${typeof reason === "string" ? ` (${reason})` : ""}.`);
        }
        this.completed = true;
        return true;
      }
      case "response.failed": {
        const error = response?.error ?? {};
        const code = typeof error.code === "string" ? error.code : void 0;
        throw new ChatGPTResponseError(chatGPTFriendlyError(code, typeof error.message === "string" ? error.message : void 0, this.appName), code);
      }
      case "error": {
        const error = event.error && typeof event.error === "object" ? event.error : event;
        const code = typeof error.code === "string" ? error.code : void 0;
        throw new ChatGPTResponseError(chatGPTFriendlyError(code, typeof error.message === "string" ? error.message : void 0, this.appName), code);
      }
      default:
        return false;
    }
  }
  /** The trimmed answer; throws when the stream ended early or carried no text. */
  finish() {
    if (!this.completed) throw new ChatGPTResponseError("ChatGPT's answer was cut off. Try again.");
    const trimmed = this.text.trim();
    if (!trimmed) throw new ChatGPTResponseError("The ChatGPT response was empty.");
    return trimmed;
  }
};

// packages/core/src/request-pacer.ts
var RequestPacer = class {
  foreground = 0;
  background = 0;
  waiters = [];
  /** Waits for a slot in `lane`. Pair every call with `finish(lane)`; `run` does both. */
  async start(lane, width = 1) {
    if (lane === "foreground") {
      this.foreground += 1;
      return;
    }
    const w = Math.max(1, Math.floor(width));
    if (!this.waiters.length && this.foreground === 0 && this.background < w) {
      this.background += 1;
      return;
    }
    await new Promise((resolve) => this.waiters.push({ width: w, resolve }));
  }
  finish(lane) {
    if (lane === "foreground") this.foreground = Math.max(0, this.foreground - 1);
    else this.background = Math.max(0, this.background - 1);
    this.resumeWaiting();
  }
  /** Runs `work` in `lane`, holding its slot until it settles. */
  async run(lane, work, width = 1) {
    await this.start(lane, width);
    try {
      return await work();
    } finally {
      this.finish(lane);
    }
  }
  get waitingInBackground() {
    return this.waiters.length;
  }
  get inFlightInBackground() {
    return this.background;
  }
  get inFlightInForeground() {
    return this.foreground;
  }
  /** Starts waiting background requests in order while their width allows. */
  resumeWaiting() {
    while (this.foreground === 0 && this.waiters.length && this.background < this.waiters[0].width) {
      const next = this.waiters.shift();
      this.background += 1;
      next.resolve();
    }
  }
};
var requestPacer = new RequestPacer();

// packages/core/src/model-names.ts
var WORD_FAMILIES = ["grok", "gemini", "gemma", "llama", "mistral", "qwen", "deepseek", "kimi"];
var CLAUDE_FAMILIES = ["opus", "sonnet", "haiku", "fable"];
var isDigits = (part) => /^\d+$/.test(part);
var isVersion = (part) => part.length <= 2 && isDigits(part);
var capitalized = (part) => part.slice(0, 1).toUpperCase() + part.slice(1);
function words(parts) {
  const out = [];
  let lastWasVersion = false;
  for (const part of parts) {
    if (isVersion(part) && lastWasVersion && out.length) out.push(`${out.pop()}.${part}`);
    else out.push(isVersion(part) ? part : capitalized(part));
    lastWasVersion = isVersion(part);
  }
  return out;
}
function friendlyModelName(id) {
  let name = id.trim();
  let tag = "";
  const colon = name.indexOf(":");
  if (colon >= 0) {
    const rest = name.slice(colon + 1);
    if (rest) tag = ` (${rest})`;
    name = name.slice(0, colon);
  }
  const slash = name.lastIndexOf("/");
  if (slash >= 0) name = name.slice(slash + 1);
  const parts = name.toLowerCase().split("-").filter((part) => part.length > 0);
  const last = parts[parts.length - 1];
  if (last !== void 0 && (last === "latest" || last.length === 8 && isDigits(last))) parts.pop();
  if (parts.length > 3) {
    const tail = parts.slice(-3);
    if (tail.map((part) => part.length).join() === "4,2,2" && tail.every(isDigits)) parts.splice(-3);
  }
  const first = parts[0];
  if (first === void 0) return id;
  if (first === "claude") {
    const familyIndex = parts.findIndex((part) => CLAUDE_FAMILIES.includes(part));
    if (familyIndex < 0) return id;
    const rest = parts.slice(1);
    const version = rest.filter(isVersion).join(".");
    const extra = rest.filter((part, offset) => offset + 1 !== familyIndex && !isVersion(part)).map(capitalized);
    return [capitalized(parts[familyIndex]), ...version ? [version] : [], ...extra].join(" ") + tag;
  }
  if (first === "gpt" && parts.length > 1) {
    let version = parts[1];
    let rest = parts.slice(2);
    if (isVersion(version) && rest[0] !== void 0 && isVersion(rest[0])) {
      version += `.${rest[0]}`;
      rest = rest.slice(1);
    }
    return [`GPT-${version}`, ...rest].join(" ") + tag;
  }
  if (WORD_FAMILIES.some((family) => first.startsWith(family))) return words(parts).join(" ") + tag;
  return id;
}

// packages/core/src/repetition.ts
function sentenceChunks(chars) {
  const chunks = [];
  let start = 0;
  let i = 0;
  const push = (end) => {
    chunks.push({ start, end, text: chars.slice(start, end).join("") });
    start = end;
    i = end;
  };
  while (i < chars.length) {
    const c = chars[i];
    if (c === "\n") {
      push(i + 1);
      continue;
    }
    if (c === "." || c === "!" || c === "?") {
      if (i + 1 < chars.length && chars[i + 1] === " ") {
        push(i + 2);
        continue;
      }
      if (i + 1 === chars.length) {
        push(i + 1);
        continue;
      }
    }
    i += 1;
  }
  if (start < chars.length) chunks.push({ start, end: chars.length, text: chars.slice(start).join("") });
  return chunks;
}
var normalize = (sentence) => sentence.trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ");
function trimTrailingSubstringLoop(chars) {
  const n = chars.length;
  if (n < 48) return void 0;
  const maxPeriod = Math.min(Math.floor(n / 4), 400);
  if (maxPeriod < 12) return void 0;
  const same = (a, b, length) => {
    for (let k = 0; k < length; k++) if (chars[a + k] !== chars[b + k]) return false;
    return true;
  };
  for (let period = 12; period <= maxPeriod; period++) {
    const tailStart = n - period * 4;
    if (tailStart < 0) break;
    if (chars.slice(tailStart, tailStart + period).every((c) => /\s/.test(c))) continue;
    let repeating = true;
    for (let k = 1; k < 4; k++) if (!same(tailStart, tailStart + k * period, period)) {
      repeating = false;
      break;
    }
    if (!repeating) continue;
    let loopStart = tailStart;
    while (loopStart - period >= 0 && same(loopStart - period, tailStart, period)) loopStart -= period;
    return chars.slice(0, loopStart + period).join("");
  }
  return void 0;
}
function trimDegenerateRepetition(text) {
  if (!text) return { text, wasDegenerate: false };
  const chars = Array.from(text);
  const looped = trimTrailingSubstringLoop(chars);
  if (looped) return { text: looped, wasDegenerate: true };
  const nonBlank = sentenceChunks(chars).filter((chunk) => normalize(chunk.text));
  if (nonBlank.length < 3) return { text, wasDegenerate: false };
  const normalized = nonBlank.map((chunk) => normalize(chunk.text));
  let runStart;
  for (let i = 0; i < normalized.length; ) {
    let j = i;
    while (j + 1 < normalized.length && normalized[j + 1] === normalized[i]) j += 1;
    if (j - i + 1 >= 3) {
      runStart = i;
      break;
    }
    i = j + 1;
  }
  if (runStart === void 0 && normalized.length >= 5) {
    for (let window2 = 5; window2 <= normalized.length; window2++) {
      const windowStart = normalized.length - window2;
      if (new Set(normalized.slice(windowStart)).size <= 2) {
        runStart = windowStart;
        break;
      }
    }
  }
  if (runStart === void 0) return { text, wasDegenerate: false };
  const firstOnly = chars.slice(0, nonBlank[0].end).join("");
  if (runStart === 0) return { text: firstOnly, wasDegenerate: true };
  const kept = chars.slice(0, nonBlank[runStart].start).join("").trim();
  return { text: kept || firstOnly, wasDegenerate: true };
}

// packages/core/src/link-health.ts
var PROBE_TIMEOUT_MS = 2500;
var DEGRADED_RTT_MS = 800;
var REPROBE_MS = 3e3;
var CONFIRM_REPROBE_MS = 1e3;
var LINK_STRIKES = 2;
var CHAT_HEDGE_BOUNDS = { min: 5e3, max: 3e4, initial: 12e3 };
var SUMMARY_HEDGE_BOUNDS = { min: 8e3, max: 45e3, initial: 2e4 };
function linkVerdict(rttMs, slowRadio = false) {
  if (rttMs === null || !Number.isFinite(rttMs) || rttMs > PROBE_TIMEOUT_MS) return "down";
  return rttMs > DEGRADED_RTT_MS || slowRadio ? "degraded" : "healthy";
}
function isBadProbe(rttMs, options = {}) {
  const verdict = linkVerdict(rttMs, options.slowRadio);
  return verdict === "down" || verdict === "degraded" && !options.steadyPath;
}
function adaptiveHedgeMs(recentAnswerMs, bounds = CHAT_HEDGE_BOUNDS) {
  if (recentAnswerMs.length < 5) return bounds.initial;
  const sorted = [...recentAnswerMs].sort((a, b) => a - b);
  const p90 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.9) - 1)];
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, p90 * 1.25)));
}
async function watchLink(probe, options = {}) {
  const wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let inARow = 0;
  while (!options.signal?.aborted) {
    const rtt = await probe().catch(() => null);
    if (options.signal?.aborted) return false;
    inARow = isBadProbe(rtt, { slowRadio: options.slowRadio?.(), steadyPath: options.steadyPath?.() }) ? inARow + 1 : 0;
    if (inARow >= LINK_STRIKES) return true;
    await wait(inARow > 0 ? CONFIRM_REPROBE_MS : REPROBE_MS);
  }
  return false;
}
function isLocalNetworkHost(host) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".local") || h.startsWith("127.") || h === "::1") return true;
  const parts = h.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return false;
  const [a, b] = parts.map(Number);
  return a === 10 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31 || a === 169 && b === 254;
}
var ProviderFailure = class extends Error {
  constructor(message) {
    super(message);
    this.name = "ProviderFailure";
  }
};
function providerFailureMessage(providerName, detail) {
  if (detail.timedOut) return `${providerName} took too long to answer. Your connection is fine; try again.`;
  return `${providerName} didn't answer${detail.reason ? ` (${detail.reason})` : ""}. Your connection is fine; try again.`;
}
async function runWithOfflineFallback(settings, options, request) {
  const route = options.route ?? "auto";
  let effective = settings;
  if (route !== "online" && (options.offline || route === "local") && options.needsConnection(settings)) {
    effective = options.reroute(settings) ?? settings;
  }
  try {
    return await request(effective);
  } catch (error) {
    if (route === "local" || !options.needsConnection(effective) || !options.isConnectivityError(error)) throw error;
    if (!options.isNoConnectionError?.(error) && await options.linkHealthy(effective)) {
      throw options.providerFailure?.(error, effective) ?? new ProviderFailure(providerFailureMessage("The provider", { timedOut: /timed? ?out/i.test(String(error?.message ?? error)), reason: error?.message }));
    }
    if (route === "online") {
      options.onUnreachable?.();
      throw error;
    }
    const local = options.reroute(effective);
    if (!local) throw error;
    options.onUnreachable?.();
    return request(local);
  }
}

// packages/core/src/sign-in-choice.ts
var KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;
function assertSignInChoiceOptions(options) {
  if (!Array.isArray(options) || options.length === 0) throw new TypeError("Sign-in choice needs at least one option.");
  const seen = /* @__PURE__ */ new Set();
  for (const option of options) {
    if (!option || typeof option.key !== "string" || !KEY.test(option.key)) throw new TypeError("Sign-in choice keys must match [a-z0-9][a-z0-9_-]{0,63}.");
    if (seen.has(option.key)) throw new TypeError(`Duplicate sign-in choice key: ${option.key}`);
    if (typeof option.label !== "string" || !option.label.trim()) throw new TypeError("Sign-in choice labels must not be empty.");
    seen.add(option.key);
  }
}
function resolveSignInChoice(options, saved, defaultKey) {
  assertSignInChoiceOptions(options);
  if (options.some((option) => option.key === saved)) return saved;
  return options.some((option) => option.key === defaultKey) ? defaultKey : options[0].key;
}
function createSignInChoiceStore(options) {
  const prefix = requireStoragePrefix(options.prefix);
  const storage = () => resolveStorage(options.storage).local;
  return {
    read: (providerId, choices, defaultKey) => resolveSignInChoice(choices, safeGet(storage(), prefix + providerId), defaultKey),
    write: (providerId, choices, key) => {
      assertSignInChoiceOptions(choices);
      if (!choices.some((option) => option.key === key)) throw new TypeError(`Unknown sign-in choice: ${key}`);
      safeSet(storage(), prefix + providerId, key);
    },
    clear: (providerId) => safeRemove(storage(), prefix + providerId)
  };
}

// packages/providers/src/sse.ts
function parseSseLine(rawLine) {
  const line = rawLine.trim();
  if (!line) return null;
  if (line.startsWith(":")) return { type: "comment", text: line.slice(1).trim() };
  if (!line.startsWith("data:")) return null;
  const data = line.slice("data:".length).trim();
  if (!data || data === "[DONE]") return null;
  return { type: "data", data };
}
async function* iterateSseEvents(reader, options = {}) {
  const decoder = options.decoder ?? new TextDecoder();
  let buffer = options.seed ?? "";
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const event = parseSseLine(line);
      if (event) yield event;
    }
    if (done) break;
  }
  if (buffer) {
    const event = parseSseLine(buffer);
    if (event) yield event;
  }
}

// packages/providers/src/endpoints.ts
var XAI_PLAN_BASE_URL = "https://cli-chat-proxy.grok.com/v1";
var endpointFetch = (endpoint) => endpoint.fetch ?? ((input, init) => fetch(input, init));
var PROVIDER_BASE_URLS = {
  openrouter: "https://openrouter.ai/api/v1",
  xai: "https://api.x.ai/v1",
  groq: "https://api.groq.com/openai/v1",
  // Hugging Face Inference Providers, OpenAI-compatible: GET /models, POST /chat/completions.
  // Billed against the caller's own HF account (free tier, PRO credits, then pay-as-you-go).
  huggingface: "https://router.huggingface.co/v1",
  // The Gemini API's OpenAI-compatible routes (GET /models, POST /chat/completions), billed to the key's
  // Google Cloud project. Answers a browser origin (CORS preflight measured 2026-12-16).
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai"
};
function endpointFor(provider, credential, options = {}) {
  switch (provider) {
    case "openrouter": {
      const referer = options.referer ?? (typeof window !== "undefined" ? window.location.origin : "");
      return {
        baseUrl: PROVIDER_BASE_URLS.openrouter,
        apiKey: credential,
        headers: { "HTTP-Referer": referer, ...options.appTitle ? { "X-OpenRouter-Title": options.appTitle } : {} },
        webSearch: "openrouter-plugin",
        busy: { name: "OpenRouter", credential: "api-key" }
      };
    }
    case "xai":
      return { baseUrl: PROVIDER_BASE_URLS.xai, apiKey: credential, webSearch: "xai-responses-web-search", busy: { name: "Grok", credential: options.credential ?? "api-key" } };
    case "groq":
      return { baseUrl: PROVIDER_BASE_URLS.groq, apiKey: credential, webSearch: "none", busy: { name: "Groq", credential: "api-key" } };
    case "huggingface":
      return { baseUrl: PROVIDER_BASE_URLS.huggingface, apiKey: credential, webSearch: "none", busy: { name: "Hugging Face", credential: "api-key" } };
    case "gemini":
      return { baseUrl: PROVIDER_BASE_URLS.gemini, apiKey: credential, webSearch: "none", busy: { name: "Gemini", credential: "api-key" } };
  }
}

// packages/providers/src/chat.ts
var ProviderRequestError = class extends Error {
  status;
  constructor(message, status) {
    super(message);
    this.name = "ProviderRequestError";
    this.status = status;
  }
};
var PROVIDER_ERROR_MESSAGES = {
  auth: "The provider did not accept this sign-in or key. Reconnect it, then try again.",
  quota: "The provider refused the request because of credits or rate limits. Check your account, or choose another provider.",
  aborted: "The request was cancelled.",
  unavailable: "The provider could not complete this request. Try again later."
};
function classifyProviderError(error) {
  const name = error && typeof error === "object" ? error.name : void 0;
  const status = error && typeof error === "object" ? error.status : void 0;
  const kind = name === "AbortError" || name === "TimeoutError" ? "aborted" : status === 401 || status === 403 ? "auth" : status === 402 || status === 429 ? "quota" : "unavailable";
  return { kind, message: PROVIDER_ERROR_MESSAGES[kind] };
}
function providerErrorText(payload) {
  if (!payload || typeof payload !== "object") return void 0;
  const error = payload.error;
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error && typeof error === "object") {
    const message = error.message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return void 0;
}
function redactProviderSecrets(text, secrets) {
  let safe = text;
  for (const secret of secrets) if (secret) safe = safe.split(secret).join("[redacted]");
  return safe;
}
function safeProviderErrorText(payload, credential) {
  const text = providerErrorText(payload);
  return text ? redactProviderSecrets(text, [credential]) : void 0;
}
var GENERIC_PROVIDER = { name: "The provider", credential: "api-key" };
async function sendProviderRequest(send, options) {
  const provider = options.provider ?? GENERIC_PROVIDER;
  let response;
  try {
    response = await sendRetryingWhenBusy(send, { provider, lane: options.lane, signal: options.signal });
  } catch (error) {
    if (error instanceof ProviderBusyError) throw new ProviderRequestError(redactProviderSecrets(error.message, options.secrets), 429);
    throw error;
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new ProviderRequestError(redactProviderSecrets(providerErrorMessage(provider, response.status, body, response.headers), options.secrets), response.status);
  }
  return response;
}
var count = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0;
async function* streamChatCompletions(endpoint, request) {
  const response = await sendProviderRequest(() => endpointFetch(endpoint)(`${endpoint.baseUrl}/chat/completions`, {
    method: "POST",
    signal: request.signal,
    redirect: "error",
    headers: { Authorization: `Bearer ${endpoint.apiKey}`, "Content-Type": "application/json", ...endpoint.headers },
    body: JSON.stringify({
      model: request.model,
      messages: request.messages,
      stream: true,
      stream_options: { include_usage: true },
      ...request.effort ? { reasoning_effort: request.effort } : {},
      ...request.webSearch && endpoint.webSearch === "openrouter-plugin" ? { plugins: [{ id: "web" }] } : {}
    })
  }), { provider: endpoint.busy, lane: request.lane, signal: request.signal, secrets: [endpoint.apiKey] });
  if (!response.body) throw new ProviderRequestError(`${(endpoint.busy ?? GENERIC_PROVIDER).name} sent an empty response. Try again.`, response.status);
  const seen = /* @__PURE__ */ new Set();
  const reader = response.body.getReader();
  try {
    for await (const event of iterateSseEvents(reader)) {
      if (event.type !== "data") continue;
      let chunk;
      try {
        chunk = JSON.parse(event.data);
      } catch {
        continue;
      }
      const error = safeProviderErrorText(chunk, endpoint.apiKey);
      if (error) throw new ProviderRequestError(error, 200);
      const delta = chunk.choices?.[0]?.delta;
      const reasoning = delta?.reasoning ?? delta?.reasoning_content;
      if (typeof reasoning === "string" && reasoning) yield { type: "reasoning", text: reasoning };
      if (typeof delta?.content === "string" && delta.content) yield { type: "text", text: delta.content };
      for (const source of sourcesFromAnnotations(delta?.annotations, seen)) yield { type: "source", source };
      if (chunk.usage) {
        yield { type: "usage", inputTokens: count(chunk.usage.prompt_tokens), outputTokens: count(chunk.usage.completion_tokens), costUsd: count(chunk.usage.cost) };
      }
    }
  } finally {
    await reader.cancel().catch(() => void 0);
    try {
      reader.releaseLock();
    } catch {
    }
  }
  yield { type: "done" };
}

// packages/providers/src/xai-responses.ts
function xaiResponsesUrl(endpoint) {
  return `${endpoint.baseUrl}/responses`;
}
function joinUserInput(...parts) {
  return parts.filter((part) => part.trim()).join("\n\n");
}
function buildXaiResponsesBody(options) {
  return {
    model: options.model,
    instructions: options.system,
    input: options.user,
    temperature: options.temperature,
    max_output_tokens: options.maxOutputTokens,
    ...options.structuredOutput ? { text: { format: { type: "json_object" } } } : {},
    // Both fields belong to the search request, so both are dropped together on a no-search retry.
    ...options.webSearch ? { tools: [{ type: "web_search" }], include: ["no_inline_citations"] } : {}
  };
}
var ORDINAL_TITLE = /^\[?\d+\]?$/;
function displayTitle(rawTitle, url) {
  const title = typeof rawTitle === "string" ? rawTitle.trim() : "";
  if (title && !ORDINAL_TITLE.test(title)) return title;
  try {
    return new URL(url).hostname.replace(/^www\./, "") || url;
  } catch {
    return url;
  }
}
function sourcesFromAnnotations(annotations, seen = /* @__PURE__ */ new Set()) {
  if (!Array.isArray(annotations)) return [];
  const sources = [];
  for (const item of annotations) {
    if (!item || typeof item !== "object") continue;
    const nested = item.url_citation;
    const flatUrl = item.url;
    const url = typeof nested?.url === "string" ? nested.url : typeof flatUrl === "string" ? flatUrl : void 0;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const rawTitle = typeof nested?.title === "string" ? nested.title : item.title;
    sources.push({ url, title: displayTitle(rawTitle, url) });
  }
  return sources;
}
function finiteCount(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0;
}
function usageFrom(raw) {
  if (!raw || typeof raw !== "object") return void 0;
  const usage = raw;
  const prompt_tokens = finiteCount(usage.input_tokens) ?? finiteCount(usage.prompt_tokens);
  const completion_tokens = finiteCount(usage.output_tokens) ?? finiteCount(usage.completion_tokens);
  const total_tokens = finiteCount(usage.total_tokens);
  if (prompt_tokens === void 0 && completion_tokens === void 0 && total_tokens === void 0) return void 0;
  return { prompt_tokens, completion_tokens, total_tokens };
}
function xaiResponsesErrorText(payload) {
  if (!payload || typeof payload !== "object") return void 0;
  const error = payload.error;
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error && typeof error === "object") {
    const message = error.message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return void 0;
}
function parseXaiResponsesPayload(payload) {
  const errorMessage = xaiResponsesErrorText(payload);
  const root = payload && typeof payload === "object" ? payload : {};
  const seen = /* @__PURE__ */ new Set();
  const sources = [];
  let text = "";
  const output = Array.isArray(root.output) ? root.output : [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const message = item;
    if (message.type !== "message" || !Array.isArray(message.content)) continue;
    for (const rawBlock of message.content) {
      if (!rawBlock || typeof rawBlock !== "object") continue;
      const block = rawBlock;
      if (block.type !== "output_text") continue;
      if (typeof block.text === "string") text += block.text;
      sources.push(...sourcesFromAnnotations(block.annotations, seen));
    }
  }
  if (!text && typeof root.output_text === "string") text = root.output_text;
  const truncated = root.status === "incomplete" && (root.incomplete_details?.reason === "max_output_tokens" || root.incomplete_details?.reason === void 0);
  return { text, sources, truncated, usage: usageFrom(root.usage), errorMessage };
}
function xaiSearchStep(item) {
  if (!item || typeof item !== "object" || item.type !== "web_search_call") return void 0;
  const action = item.action;
  const a = action && typeof action === "object" ? action : {};
  const query = typeof a.query === "string" && a.query.trim() ? a.query.trim().slice(0, 400) : void 0;
  const url = typeof a.url === "string" && /^https?:\/\//i.test(a.url) ? a.url : void 0;
  return { ...query ? { query } : {}, ...url ? { url } : {} };
}
function* finalEvents(payload, endpoint, seen, streamed = false) {
  const result = parseXaiResponsesPayload(payload);
  if (result.errorMessage) throw new ProviderRequestError(redactProviderSecrets(result.errorMessage, [endpoint.apiKey]), 200);
  for (const source of result.sources) if (!seen.has(source.url)) {
    seen.add(source.url);
    yield { type: "source", source };
  }
  if (result.text && !streamed) yield { type: "text", text: result.text };
  if (result.usage) yield { type: "usage", inputTokens: result.usage.prompt_tokens, outputTokens: result.usage.completion_tokens };
}
var RECOVERY_POLLS = 20;
var RECOVERY_INTERVAL_MS = 3e3;
var ID = /^[A-Za-z0-9_-]{1,200}$/;
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
}
async function recoverStoredResponse(endpoint, id, signal) {
  for (let poll = 0; poll < RECOVERY_POLLS; poll++) {
    signal?.throwIfAborted();
    let payload;
    try {
      const response = await endpointFetch(endpoint)(`${xaiResponsesUrl(endpoint)}/${id}`, {
        signal,
        redirect: "error",
        headers: { Authorization: `Bearer ${endpoint.apiKey}`, ...endpoint.headers }
      });
      if (!response.ok) return void 0;
      payload = await response.json();
    } catch (error) {
      if (signal?.aborted) throw error;
      return void 0;
    }
    const status = payload?.status;
    if (status === "completed" || status === "incomplete") return payload;
    if (status !== "in_progress" && status !== "queued") return void 0;
    await pause(RECOVERY_INTERVAL_MS, signal);
  }
  return void 0;
}
async function* streamXaiWebSearch(endpoint, request) {
  yield* streamXaiResponses(endpoint, request, true);
}
async function* streamXaiResponses(endpoint, request, search) {
  const response = await sendProviderRequest(() => endpointFetch(endpoint)(xaiResponsesUrl(endpoint), {
    method: "POST",
    signal: request.signal,
    redirect: "error",
    headers: { Authorization: `Bearer ${endpoint.apiKey}`, "Content-Type": "application/json", Accept: "text/event-stream", ...endpoint.headers },
    body: JSON.stringify({
      model: request.model,
      instructions: request.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n"),
      input: request.messages.filter((m) => m.role !== "system").map(({ role, content }) => ({ role, content })),
      ...search ? { tools: [{ type: "web_search" }], include: ["no_inline_citations"] } : {},
      ...request.effort ? { reasoning: { effort: request.effort } } : {},
      stream: true
    })
  }), { provider: endpoint.busy, lane: request.lane, signal: request.signal, secrets: [endpoint.apiKey] });
  const seen = /* @__PURE__ */ new Set();
  if (!response.ok || !response.body || !(response.headers.get("content-type") || "").includes("text/event-stream")) {
    const payload = await response.json().catch(() => void 0);
    if (!response.ok) {
      const text = xaiResponsesErrorText(payload);
      throw new ProviderRequestError(text ? redactProviderSecrets(text, [endpoint.apiKey]) : `The provider answered ${response.status}.`, response.status);
    }
    yield* finalEvents(payload, endpoint, seen);
    yield { type: "done" };
    return;
  }
  const reader = response.body.getReader();
  const steps = /* @__PURE__ */ new Map();
  let streamed = false;
  let responseId;
  let completed;
  try {
    for await (const event of iterateSseEvents(reader)) {
      if (event.type !== "data") continue;
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        continue;
      }
      if (!data || typeof data !== "object") continue;
      if (typeof data.response?.id === "string" && ID.test(data.response.id)) responseId = data.response.id;
      if (data.type === "error" || data.type === "response.failed") {
        const text = xaiResponsesErrorText(data) ?? xaiResponsesErrorText(data.response);
        throw new ProviderRequestError(text ? redactProviderSecrets(text, [endpoint.apiKey]) : "Grok stopped with an error.", 200);
      }
      if (data.type === "response.output_text.delta" && typeof data.delta === "string") {
        const delta = data.delta;
        if (delta) {
          streamed = true;
          yield { type: "text", text: delta };
        }
        continue;
      }
      if (data.type === "response.output_item.added" || data.type === "response.output_item.done") {
        const step = xaiSearchStep(data.item);
        if (step) {
          const id = typeof data.item.id === "string" ? data.item.id : `${steps.size}`;
          const key = `${step.query ?? ""}
${step.url ?? ""}`;
          const before = steps.get(id);
          if (before === void 0 || key !== before && key !== "\n") {
            steps.set(id, key);
            yield { type: "search", ...step };
          }
        }
      }
      if (data.type === "response.completed" || data.type === "response.incomplete") {
        completed = data.response;
        break;
      }
    }
  } catch (error) {
    if (request.signal?.aborted || error instanceof ProviderRequestError || !responseId || !search || streamed) throw error;
    completed = await recoverStoredResponse(endpoint, responseId, request.signal);
    if (!completed) throw error;
  } finally {
    await reader.cancel().catch(() => void 0);
    try {
      reader.releaseLock();
    } catch {
    }
  }
  if (!completed && responseId && search && !streamed) completed = await recoverStoredResponse(endpoint, responseId, request.signal);
  if (!completed) throw new ProviderRequestError(search ? "Grok ended the search without an answer. Try again." : "Grok's answer was cut off. Try again.", 200);
  yield* finalEvents(completed, endpoint, seen, streamed);
  yield { type: "done" };
}

// packages/providers/src/catalog.ts
var OpenRouterAuthenticationError = class extends ProviderRequestError {
  constructor(status = 401) {
    super("OpenRouter rejected this key. Reconnect your OpenRouter account.", status);
    this.name = "OpenRouterAuthenticationError";
  }
};
function rejectInvalidCredential(status) {
  if (status === 401 || status === 403) throw new OpenRouterAuthenticationError(status);
}
var API_ROOT = PROVIDER_BASE_URLS.openrouter;
function perMillion(value) {
  const perToken = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(perToken) && perToken >= 0 ? perToken * 1e6 : void 0;
}
function analysisFit(id, name) {
  const value = `${id} ${name}`.toLowerCase();
  if (/gpt-5\.[2-9]|claude.*(?:opus|sonnet).*4|gemini.*(?:3|3\.1).*pro|grok-4|sonar-pro|deep-research/.test(value)) return "recommended";
  if (/gpt-5|claude.*sonnet|gemini.*flash(?!.*lite)|o3|o4-mini|sonar/.test(value)) return "balanced";
  if (/lite|nano|haiku|flash-lite|\bfree\b/.test(value)) return "lightweight";
  return "standard";
}
function fitRank(fit) {
  return { recommended: 0, balanced: 1, standard: 2, lightweight: 3 }[fit];
}
async function readOpenRouterKeyInfo(key, signal) {
  const response = await fetch(`${API_ROOT}/key`, { signal, redirect: "error", headers: { Authorization: `Bearer ${key}` } });
  rejectInvalidCredential(response.status);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new ProviderRequestError(safeProviderErrorText(payload, key) || "OpenRouter rejected this key.", response.status);
  return payload.data ?? {};
}
async function listOpenRouterModels(key, signal) {
  const response = await fetch(`${API_ROOT}/models`, { signal, redirect: "error", headers: { Authorization: `Bearer ${key}` } });
  rejectInvalidCredential(response.status);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new ProviderRequestError(safeProviderErrorText(payload, key) || "Could not load OpenRouter models.", response.status);
  return (payload.data ?? []).filter((model) => model.id && model.supported_parameters?.includes("tools")).map((model) => {
    const name = model.name || model.id;
    return {
      id: model.id,
      name,
      analysisFit: analysisFit(model.id, name),
      promptPerMillion: perMillion(model.pricing?.prompt),
      completionPerMillion: perMillion(model.pricing?.completion),
      contextLength: typeof model.context_length === "number" && model.context_length > 0 ? model.context_length : void 0,
      reasoning: Boolean(model.supported_parameters?.includes("reasoning"))
    };
  }).sort((a, b) => fitRank(a.analysisFit) - fitRank(b.analysisFit) || a.name.localeCompare(b.name));
}
var NON_CHAT_MODEL_WORDS = /* @__PURE__ */ new Set(["imagine", "image", "video", "embed", "embedding", "tts", "whisper", "dall", "moderation", "transcribe", "sora", "realtime", "audio", "speech", "imagen", "banana", "veo", "lyria"]);
function isChatModel(id) {
  return !id.toLowerCase().split(/[^a-z0-9]+/).some((word) => NON_CHAT_MODEL_WORDS.has(word));
}
var DATED_SEGMENT = /(?:^|-)\d{4,8}(?:-|$)/;
function isVariantId(id) {
  if (DATED_SEGMENT.test(id)) return true;
  const parts = id.toLowerCase().split("-");
  const firstVersion = parts.findIndex((part) => /\d/.test(part));
  return firstVersion !== -1 && parts.slice(firstVersion + 1).some((part) => /^[a-z]+$/.test(part));
}
function versionOf(id) {
  return id.split("-").filter((part) => !/^\d{4,8}$/.test(part)).flatMap((part) => part.match(/\d+/g) ?? []).map(Number);
}
function compareVersionsDescending(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (b[i] ?? -1) - (a[i] ?? -1);
    if (diff !== 0) return diff;
  }
  return 0;
}
function newestFirst(models) {
  const createdAt = (model) => typeof model.created === "number" && Number.isFinite(model.created) ? model.created : -Infinity;
  return models.map((model, index) => ({ model, index, created: createdAt(model), variant: isVariantId(model.id) ? 1 : 0, version: versionOf(model.id) })).sort((a, b) => (a.created === b.created ? 0 : b.created > a.created ? 1 : -1) || a.variant - b.variant || compareVersionsDescending(a.version, b.version) || a.index - b.index).map((entry) => entry.model);
}
async function listModelsForEndpoint(endpoint, signal) {
  const response = await endpointFetch(endpoint)(`${endpoint.baseUrl}/models`, { signal, redirect: "error", headers: { Authorization: `Bearer ${endpoint.apiKey}`, ...endpoint.headers } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new ProviderRequestError(safeProviderErrorText(payload, endpoint.apiKey) || "Could not load models.", response.status);
  const seen = /* @__PURE__ */ new Set();
  return newestFirst((payload.data ?? []).filter((model) => {
    if (!model.id || !isChatModel(model.id) || seen.has(model.id)) return false;
    seen.add(model.id);
    return true;
  })).map((model) => ({ id: model.id, name: model.name && model.name !== model.id ? model.name : friendlyModelName(model.id), analysisFit: "standard", reasoning: false }));
}

// packages/providers/src/grok-sign-in.ts
var CREDENTIAL_PREFIX = "grok-subscription:";
var REQUEST_TIMEOUT_MS = 3e4;
var MAX_RESPONSE_BYTES = 64 * 1024;
var GrokAuthError = class extends Error {
  status;
  constructor(status = 502, message = "Grok sign-in could not be refreshed. Try again in a moment.") {
    super(message);
    this.status = status;
    this.name = "GrokAuthError";
  }
};
var GrokReconnectRequiredError = class extends Error {
  status = 401;
  constructor(message = "Your Grok sign-in expired. Connect it again.") {
    super(message);
    this.name = "GrokReconnectRequiredError";
  }
};
function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function validText(value, maxLength = 32768) {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength && !/[\s\u0000-\u001f\u007f]/.test(value);
}
function textToBase64url(text) {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function base64urlToText(value) {
  const encoded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(encoded + "=".repeat((4 - encoded.length % 4) % 4));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}
function linkedSignal(parent) {
  return AbortSignal.any([...parent ? [parent] : [], AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
}
function encodeGrokCredential(credential) {
  const normalized = {
    accessToken: credential.accessToken,
    ...credential.refreshToken ? { refreshToken: credential.refreshToken } : {},
    ...credential.idToken ? { idToken: credential.idToken } : {},
    expiresAt: credential.expiresAt,
    ...credential.label ? { label: credential.label } : {}
  };
  return `${CREDENTIAL_PREFIX}${textToBase64url(JSON.stringify(normalized))}`;
}
function decodeGrokCredential(value) {
  if (!value || !value.startsWith(CREDENTIAL_PREFIX)) return void 0;
  try {
    const payload = JSON.parse(base64urlToText(value.slice(CREDENTIAL_PREFIX.length)));
    if (!isRecord(payload) || !validText(payload.accessToken)) return void 0;
    if (typeof payload.expiresAt !== "number" || !Number.isFinite(payload.expiresAt)) return void 0;
    return {
      accessToken: payload.accessToken,
      ...validText(payload.refreshToken) ? { refreshToken: payload.refreshToken } : {},
      ...validText(payload.idToken) ? { idToken: payload.idToken } : {},
      expiresAt: payload.expiresAt,
      ...typeof payload.label === "string" && payload.label.length > 0 && payload.label.length <= 320 ? { label: payload.label } : {}
    };
  } catch {
    return void 0;
  }
}
function isGrokSubscriptionRecord(value) {
  return typeof value === "string" && value.startsWith(CREDENTIAL_PREFIX);
}
function grokNeedsRefresh(credential, now = Date.now()) {
  return credential.expiresAt - now <= XAI_REFRESH_WINDOW_MS;
}
function grokCredentialFromDeviceTokens(tokens, now = Date.now()) {
  const lifetime = typeof tokens.expiresIn === "number" && Number.isFinite(tokens.expiresIn) && tokens.expiresIn > 0 ? Math.min(tokens.expiresIn, 365 * 24 * 3600) : XAI_DEFAULT_LIFETIME_SECONDS;
  return encodeGrokCredential({
    accessToken: tokens.accessToken,
    ...tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {},
    ...tokens.idToken ? { idToken: tokens.idToken } : {},
    expiresAt: now + lifetime * 1e3
  });
}
function grokCredentialFromLegacy(accessToken, refresh) {
  if (!refresh?.refreshToken) return accessToken;
  return encodeGrokCredential({ accessToken, refreshToken: refresh.refreshToken, expiresAt: refresh.expiresAt ?? 0 });
}
function grokVaultBinding(vault, slot) {
  return {
    readCredential() {
      const token = vault.read(slot);
      if (!token || isGrokSubscriptionRecord(token)) return token;
      const refresh = vault.readRefresh(slot);
      return refresh ? grokCredentialFromLegacy(token, refresh) : token;
    },
    saveCredential(value) {
      const where = vault.persistence(slot);
      const credential = decodeGrokCredential(value);
      if (!credential) {
        vault.store(slot, value, where);
        return;
      }
      vault.store(slot, credential.accessToken, where);
      vault.storeRefresh(slot, credential.refreshToken ? { refreshToken: credential.refreshToken, expiresAt: credential.expiresAt } : null, where);
    }
  };
}
async function readJson(response) {
  if (!response.body) throw new GrokAuthError(response.status);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => void 0);
        throw new GrokAuthError(response.status);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new GrokAuthError(response.status);
  }
}
async function refreshGrokCredential(tokenFetch, current, signal, now = Date.now()) {
  if (!validText(current.refreshToken, 4096)) throw new GrokReconnectRequiredError();
  let response;
  try {
    response = await tokenFetch(XAI_TOKEN_URL, {
      method: "POST",
      headers: { ...XAI_FORM_HEADERS },
      body: xaiFormBody({ kind: "refresh_token", refreshToken: current.refreshToken }),
      redirect: "error",
      credentials: "omit",
      signal: linkedSignal(signal)
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new GrokAuthError();
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => void 0);
    if (classifyXaiRefreshFailure(response.status) === "reconnect") throw new GrokReconnectRequiredError();
    throw new GrokAuthError();
  }
  const tokens = parseXaiTokenResponse(await readJson(response), { previousRefreshToken: current.refreshToken, now });
  if (!tokens) throw new GrokAuthError();
  return encodeGrokCredential({ ...tokens, ...current.label ? { label: current.label } : {} });
}
function createGrokSubscription(options) {
  const refresher = createCredentialRefresher({
    lockName: `byos-grok-refresh:${options.namespace?.trim() || "default"}`,
    readCredential: () => options.readCredential(),
    saveCredential: (value) => options.saveCredential(value),
    reconnectError: () => new GrokReconnectRequiredError()
  });
  return {
    async accessToken(token, { force = false, signal } = {}) {
      if (!isGrokSubscriptionRecord(token)) return token;
      const current = decodeGrokCredential(token);
      if (!current) throw new GrokReconnectRequiredError();
      if (!force && !grokNeedsRefresh(current)) return current.accessToken;
      const expired = current.expiresAt <= Date.now();
      if (!current.refreshToken) {
        if (force || expired) throw new GrokReconnectRequiredError();
        return current.accessToken;
      }
      try {
        const value = await refresher.refreshed(token, () => refreshGrokCredential(options.tokenFetch, current, signal), signal);
        const next = decodeGrokCredential(value);
        if (!next) throw new GrokReconnectRequiredError();
        return next.accessToken;
      } catch (error) {
        if (error instanceof GrokAuthError && !force && !expired) return current.accessToken;
        throw error;
      }
    }
  };
}

// packages/providers/src/providers.ts
var toCatalog = (models) => models.map((model) => ({ id: model.id, name: model.name, ...model.analysisFit === "recommended" ? { recommended: true } : {} }));
function openrouter(options = {}) {
  return {
    id: "openrouter",
    displayName: "OpenRouter",
    // PKCE runs entirely in the browser: OpenRouter's key exchange answers CORS.
    signIn: [{ kind: "pkce", handshakeViaSite: false }],
    availability: () => ({ available: true }),
    // OpenRouter's `web` plugin, billed to the user's OpenRouter credits.
    webSearch: true,
    listModels: async (token, signal) => toCatalog(await listOpenRouterModels(token, signal)),
    stream: (token, request) => streamChatCompletions(endpointFor("openrouter", token, options), request)
  };
}
function grok(options = {}) {
  const subscription = options.subscription && createGrokSubscription(options.subscription);
  async function accessToken(token, force, signal) {
    if (subscription) return subscription.accessToken(token, { force, signal });
    if (!isGrokSubscriptionRecord(token)) return token;
    const current = decodeGrokCredential(token);
    if (!current || force || current.expiresAt <= Date.now()) throw new GrokReconnectRequiredError();
    return current.accessToken;
  }
  const endpoint = (token, key) => {
    const apiFetch = options.subscription?.apiFetch;
    if (!apiFetch || !isGrokSubscriptionRecord(token)) return endpointFor("xai", key);
    return { ...endpointFor("xai", key, { credential: "subscription" }), baseUrl: XAI_PLAN_BASE_URL, fetch: apiFetch };
  };
  const retryable = (error, token) => error instanceof ProviderRequestError && error.status === 401 && isGrokSubscriptionRecord(token);
  async function withRetry(token, signal, run) {
    const key = await accessToken(token, false, signal);
    try {
      return await run(key);
    } catch (error) {
      if (!retryable(error, token)) throw error;
      return run(await accessToken(options.subscription?.readCredential() || token, true, signal));
    }
  }
  return {
    id: "xai",
    displayName: "Grok",
    signIn: [
      // auth.x.ai sends no CORS headers, so the device-code start/poll needs the site's server once.
      ...options.deviceCodeViaSite === false ? [] : [{ kind: "device-code", handshakeViaSite: true }],
      { kind: "api-key", hint: "An xAI API key from console.x.ai" }
    ],
    availability: () => ({ available: true }),
    listModels: (token, signal) => withRetry(token, signal, async (key) => toCatalog(await listModelsForEndpoint(endpoint(token, key), signal))),
    // Grok searches only through /responses, so a webSearch request takes that path.
    webSearch: true,
    async *stream(token, request) {
      const run = (key2) => {
        const target = endpoint(token, key2);
        if (target.baseUrl === XAI_PLAN_BASE_URL) return streamXaiResponses(target, request, Boolean(request.webSearch));
        return request.webSearch ? streamXaiWebSearch(target, request) : streamChatCompletions(target, request);
      };
      const key = await accessToken(token, false, request.signal);
      let started = false;
      try {
        for await (const event of run(key)) {
          started = true;
          yield event;
        }
        return;
      } catch (error) {
        if (started || !retryable(error, token)) throw error;
      }
      const retryKey = await accessToken(options.subscription?.readCredential() || token, true, request.signal);
      yield* run(retryKey);
    }
  };
}
function groq() {
  return {
    id: "groq",
    displayName: "Groq",
    signIn: [{ kind: "api-key", hint: "A Groq API key from console.groq.com" }],
    availability: () => ({ available: true }),
    listModels: async (token, signal) => toCatalog(await listModelsForEndpoint(endpointFor("groq", token), signal)),
    stream: (token, request) => streamChatCompletions(endpointFor("groq", token), request)
  };
}
function huggingface(options = {}) {
  return {
    id: "huggingface",
    displayName: "Hugging Face",
    signIn: [
      ...options.clientId ? [{ kind: "pkce", handshakeViaSite: false }] : [],
      { kind: "api-key", hint: "A fine-grained access token from huggingface.co/settings/tokens" }
    ],
    availability: () => ({ available: true }),
    listModels: async (token, signal) => toCatalog(await listModelsForEndpoint(endpointFor("huggingface", token), signal)),
    stream: (token, request) => streamChatCompletions(endpointFor("huggingface", token), request)
  };
}

// packages/providers/src/claude-sign-in.ts
var PASTED_CODE_MESSAGES = {
  missing: "Paste the code Claude shows after Authorize.",
  "state-mismatch": "That code is from a different sign-in. Open Claude again, tap Authorize, and copy the new code.",
  "email-login-code": "That's the login code from Claude's email. Enter it on Claude's page, then tap Authorize and paste the code Claude shows."
};
var CREDENTIAL_PREFIX2 = "claude-subscription:";
var ATTEMPT_TTL_MS = 20 * 6e4;
var REQUEST_TIMEOUT_MS2 = 3e4;
var MAX_RESPONSE_BYTES2 = 64 * 1024;
var DEFAULT_LIFETIME_SECONDS = 8 * 3600;
var REFRESH_WINDOW_MS = 5 * 6e4;
var ClaudeAuthError = class extends Error {
  status;
  constructor(status = 502, message = "Claude sign-in could not be completed. Try connecting again.") {
    super(message);
    this.status = status;
    this.name = "ClaudeAuthError";
  }
};
var ClaudeReconnectRequiredError = class extends Error {
  status = 401;
  constructor(message = "Your Claude sign-in expired. Connect it again.") {
    super(message);
    this.name = "ClaudeReconnectRequiredError";
  }
};
function isRecord2(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function validText2(value, maxLength = 32768) {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength && !/[\s\u0000-\u001f\u007f]/.test(value);
}
function toBase64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function textToBase64url2(text) {
  return toBase64url(new TextEncoder().encode(text));
}
function base64urlToText2(value) {
  const encoded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(encoded + "=".repeat((4 - encoded.length % 4) % 4));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}
function linkedSignal2(parent) {
  return AbortSignal.any([...parent ? [parent] : [], AbortSignal.timeout(REQUEST_TIMEOUT_MS2)]);
}
function encodeClaudeCredential(credential) {
  return `${CREDENTIAL_PREFIX2}${textToBase64url2(JSON.stringify(credential))}`;
}
function decodeClaudeCredential(value) {
  if (!value || !value.startsWith(CREDENTIAL_PREFIX2)) return void 0;
  try {
    const payload = JSON.parse(base64urlToText2(value.slice(CREDENTIAL_PREFIX2.length)));
    if (!isRecord2(payload) || !validText2(payload.accessToken)) return void 0;
    if (typeof payload.expiresAt !== "number" || !Number.isFinite(payload.expiresAt)) return void 0;
    return {
      accessToken: payload.accessToken,
      ...validText2(payload.refreshToken) ? { refreshToken: payload.refreshToken } : {},
      expiresAt: payload.expiresAt,
      ...typeof payload.label === "string" && payload.label.length > 0 && payload.label.length <= 320 ? { label: payload.label } : {}
    };
  } catch {
    return void 0;
  }
}
function isClaudeSubscriptionRecord(value) {
  return typeof value === "string" && value.startsWith(CREDENTIAL_PREFIX2);
}
function claudeTokenRelayFetch(options) {
  const path = options.path;
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || /[?#\\]/.test(path) || path.includes("//")) {
    throw new TypeError("path must be a same-origin absolute path with safe segments.");
  }
  const segments = path.slice(1).split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || !/^[A-Za-z0-9._~-]+$/.test(segment))) {
    throw new TypeError("path must be a same-origin absolute path with safe segments.");
  }
  return (input, init) => {
    if (input !== CLAUDE_TOKEN_URL) return Promise.reject(new ClaudeAuthError());
    return fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: init.body,
      signal: init.signal,
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store"
    });
  };
}
async function postGrant(tokenFetch, body, signal) {
  return tokenFetch(CLAUDE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    credentials: "omit",
    signal: linkedSignal2(signal)
  });
}
async function readJsonObject(response) {
  if (!response.body) throw new ClaudeAuthError(response.status);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES2) {
        await reader.cancel().catch(() => void 0);
        throw new ClaudeAuthError(response.status);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ClaudeAuthError(response.status);
  }
  if (!isRecord2(payload)) throw new ClaudeAuthError(response.status);
  return payload;
}
function credentialFromTokens(value, previous, now = Date.now()) {
  if (!validText2(value.access_token)) throw new ClaudeAuthError();
  if (value.refresh_token !== void 0 && !validText2(value.refresh_token)) throw new ClaudeAuthError();
  const refreshToken = typeof value.refresh_token === "string" ? value.refresh_token : previous?.refreshToken;
  const expiresIn = typeof value.expires_in === "number" && Number.isFinite(value.expires_in) && value.expires_in > 0 ? Math.min(value.expires_in, 365 * 24 * 3600) : DEFAULT_LIFETIME_SECONDS;
  const account = value.account;
  const email = isRecord2(account) && typeof account.email_address === "string" && account.email_address.length > 0 && account.email_address.length <= 256 && !/[\u0000-\u001f\u007f]/.test(account.email_address) ? account.email_address : void 0;
  const label = email ?? previous?.label;
  return {
    accessToken: value.access_token,
    ...refreshToken ? { refreshToken } : {},
    expiresAt: now + expiresIn * 1e3,
    ...label ? { label } : {}
  };
}
async function beginClaudeSignIn(now = Date.now(), options = {}) {
  const verifier = toBase64url(crypto.getRandomValues(new Uint8Array(32)));
  const state = toBase64url(crypto.getRandomValues(new Uint8Array(32)));
  const attempt = { verifier, state, createdAt: now, ...options.keepUntilCancelled ? { keepUntilCancelled: true } : {} };
  return { url: await claudeSignInUrl(attempt), attempt };
}
async function claudeSignInUrl(attempt) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(attempt.verifier));
  return claudeAuthorizeUrl({ challenge: toBase64url(new Uint8Array(digest)), state: attempt.state, redirectUri: CLAUDE_PASTE_REDIRECT_URI, scope: CLAUDE_BROWSER_OAUTH_SCOPE });
}
var ATTEMPT_PREFIX = "claude-sign-in-attempt:";
function encodeClaudeSignInAttempt(attempt) {
  return `${ATTEMPT_PREFIX}${textToBase64url2(JSON.stringify(attempt))}`;
}
function decodeClaudeSignInAttempt(value) {
  if (!value || !value.startsWith(ATTEMPT_PREFIX) || value.length > 4096) return void 0;
  try {
    const payload = JSON.parse(base64urlToText2(value.slice(ATTEMPT_PREFIX.length)));
    if (!isRecord2(payload)) return void 0;
    const { verifier, state, createdAt, keepUntilCancelled } = payload;
    const pkceText = (text) => typeof text === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(text);
    if (!pkceText(verifier) || !pkceText(state)) return void 0;
    if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return void 0;
    return { verifier, state, createdAt, ...keepUntilCancelled === true ? { keepUntilCancelled: true } : {} };
  } catch {
    return void 0;
  }
}
async function completeClaudeSignIn(tokenFetch, attempt, pasted, signal, now = Date.now()) {
  if (!attempt.keepUntilCancelled && (now - attempt.createdAt > ATTEMPT_TTL_MS || now < attempt.createdAt)) {
    throw new ClaudeAuthError(400, "This sign-in expired. Start again.");
  }
  const read = readClaudePastedCode(pasted, attempt.state);
  if ("error" in read) throw new ClaudeAuthError(400, PASTED_CODE_MESSAGES[read.error]);
  const { code } = read;
  let response;
  try {
    response = await postGrant(tokenFetch, buildClaudeTokenRequest({
      kind: "authorization_code",
      code,
      state: attempt.state,
      verifier: attempt.verifier,
      redirectUri: CLAUDE_PASTE_REDIRECT_URI
    }), signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ClaudeAuthError();
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => void 0);
    throw new ClaudeAuthError(response.status);
  }
  return encodeClaudeCredential(credentialFromTokens(await readJsonObject(response), void 0, now));
}
function claudeNeedsRefresh(credential, now = Date.now()) {
  return credential.expiresAt - now <= REFRESH_WINDOW_MS;
}
async function refreshClaudeCredential(tokenFetch, current, signal) {
  if (!validText2(current.refreshToken, 4096)) throw new ClaudeReconnectRequiredError();
  let response;
  try {
    response = await postGrant(tokenFetch, buildClaudeTokenRequest({ kind: "refresh_token", refreshToken: current.refreshToken }), signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ClaudeAuthError();
  }
  if ([400, 401, 403].includes(response.status)) {
    await response.body?.cancel().catch(() => void 0);
    throw new ClaudeReconnectRequiredError();
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => void 0);
    throw new ClaudeAuthError();
  }
  return encodeClaudeCredential(credentialFromTokens(await readJsonObject(response), current));
}

// packages/providers/src/claude.ts
var ANTHROPIC_POLICY_URL = "https://code.claude.com/docs/en/legal-and-compliance";
var CLAUDE_PLAN_CREDITS_URL = "https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers";
var CLAUDE_API_KEY_SETUP = [
  { label: "Claim your Max or Team plan\u2019s API credits (optional)", url: "https://claude.ai/settings/billing" },
  { label: "Create an API key in Claude Console", url: "https://platform.claude.com/settings/keys" }
];
var CLAUDE_SUBSCRIPTIONS_PAUSED_NOTE = "This app has paused Claude subscription sign-in. Use an API key, or pick another service.";
var API = "https://api.anthropic.com/v1";
var ANTHROPIC_VERSION = "2023-06-01";
var EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];
var MAX_PAGES = 5;
function isClaudeSubscriptionCredential(raw) {
  const token = raw.trim();
  return Boolean(token) && !(token.startsWith("sk-ant-") && !token.startsWith("sk-ant-oat"));
}
function claudeCredentialAllowed(raw, subscriptionsPaused = false) {
  return !(subscriptionsPaused && isClaudeSubscriptionCredential(raw));
}
function headers(key, json, tunnelled = false) {
  const subscription = isClaudeSubscriptionCredential(key);
  return {
    ...subscription ? { Authorization: `Bearer ${key.trim()}`, "anthropic-beta": CLAUDE_OAUTH_BETA } : { "x-api-key": key },
    "anthropic-version": ANTHROPIC_VERSION,
    // Anthropic requires this opt-in for calls made straight from a browser page (not through a tunnel).
    ...tunnelled ? {} : { "anthropic-dangerous-direct-browser-access": "true" },
    ...json ? { "content-type": "application/json" } : {}
  };
}
var CLAUDE_BROWSER_ACCESS_RETRY_DELAYS_MS = [400, 1200, 3e3, 6e3];
var BROWSER_ACCESS_DENIED = "CORS requests are not allowed for this Organization";
var CLAUDE_BROWSER_ACCESS_DENIED_NOTE = "Anthropic is turning down calls from this web page for your Claude account. Disconnect Claude and connect it again; if it still happens, try again in a few minutes.";
var ClaudeBrowserAccessDeniedError = class extends ProviderRequestError {
  constructor(message = CLAUDE_BROWSER_ACCESS_DENIED_NOTE) {
    super(message, 401);
    this.name = "ClaudeBrowserAccessDeniedError";
  }
};
function isClaudeBrowserAccessDenied(status, payload) {
  if (status !== 401) return false;
  const message = payload?.error?.message;
  return typeof message === "string" && message.includes(BROWSER_ACCESS_DENIED);
}
function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
async function fetchClaudeRetryingBrowserAccess(send, signal, delays = CLAUDE_BROWSER_ACCESS_RETRY_DELAYS_MS) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await send();
    if (response.status !== 401) return response;
    const payload = await response.clone().json().catch(() => void 0);
    if (!isClaudeBrowserAccessDenied(response.status, payload)) return response;
    await response.body?.cancel().catch(() => void 0);
    if (attempt >= delays.length) throw new ClaudeBrowserAccessDeniedError();
    await abortableDelay(delays[attempt], signal);
  }
}
function parseAnthropicModels(rows) {
  if (!Array.isArray(rows)) return [];
  const models = [];
  for (const raw of rows) {
    if (!raw || typeof raw.id !== "string" || !raw.id.trim() || /\s/.test(raw.id)) continue;
    const effort = raw.capabilities?.effort;
    const efforts = effort && effort.supported === true ? EFFORT_ORDER.filter((level) => effort[level]?.supported === true) : [];
    models.push({
      id: raw.id,
      name: typeof raw.display_name === "string" && raw.display_name.trim() ? raw.display_name : friendlyModelName(raw.id),
      ...efforts.length ? { reasoningEfforts: efforts.map((level) => ({ effort: level })) } : {}
    });
  }
  return models;
}
function requireKey(key, paused) {
  if (!claudeCredentialAllowed(key, paused)) throw new ProviderRequestError(CLAUDE_SUBSCRIPTIONS_PAUSED_NOTE, 403);
}
async function listClaudeModels(key, signal, subscriptionsPaused = false, transport) {
  const send = transport ?? ((input, init) => fetch(input, init));
  requireKey(key, subscriptionsPaused);
  const models = [];
  let after = "";
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = `${API}/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ""}`;
    const response = await fetchClaudeRetryingBrowserAccess(() => send(url, { headers: headers(key, false, Boolean(transport)), signal, redirect: "error" }), signal);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new ProviderRequestError(safeProviderErrorText(payload, key) ?? `Claude model list failed (${response.status}).`, response.status);
    models.push(...parseAnthropicModels(payload.data));
    if (payload.has_more !== true || typeof payload.last_id !== "string") break;
    after = payload.last_id;
  }
  return models;
}
var CLAUDE_WEB_SEARCH_TOOL = "web_search_20250305";
function claudeWebSources(items, seen) {
  const sources = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const { type, url, title } = item;
    if (type !== "web_search_result" && type !== "web_search_result_location") continue;
    if (typeof url !== "string" || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    sources.push({ url, title: typeof title === "string" && title.trim() ? title.trim() : url });
  }
  return sources;
}
async function* streamClaude(key, request, subscriptionsPaused = false, transport) {
  const send = transport ?? ((input, init) => fetch(input, init));
  requireKey(key, subscriptionsPaused);
  const userSystem = request.messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
  const subscription = isClaudeSubscriptionCredential(key);
  const body = shapeClaudeBody({
    model: request.model,
    messages: request.messages.filter((message) => message.role !== "system").map(({ role, content }) => ({ role, content })),
    instructions: userSystem,
    subscription,
    maxTokens: 16e3,
    effort: request.effort,
    stream: true,
    // Anthropic's server-side search tool: Anthropic runs the searches and bills the key or plan.
    tools: request.webSearch ? [{ type: CLAUDE_WEB_SEARCH_TOOL, name: "web_search", max_uses: 5 }] : void 0
  });
  delete body.temperature;
  if (!request.effort) delete body.output_config;
  if (body.system === "") delete body.system;
  const response = await sendProviderRequest(() => fetchClaudeRetryingBrowserAccess(() => send(`${API}/messages`, {
    method: "POST",
    signal: request.signal,
    redirect: "error",
    headers: headers(key, true, Boolean(transport)),
    body: JSON.stringify(body)
  }), request.signal), {
    provider: { name: "Claude", credential: subscription ? "subscription" : "api-key", sharedLimitNote: subscription ? "Claude.ai and Claude Code count toward the same limit." : void 0 },
    lane: request.lane,
    signal: request.signal,
    secrets: [key]
  });
  if (!response.body) throw new ProviderRequestError("Claude sent an empty response. Try again.", response.status);
  let wroteText = false;
  let stopReason;
  let inputTokens;
  const seen = /* @__PURE__ */ new Set();
  const searches = /* @__PURE__ */ new Map();
  const reader = response.body.getReader();
  try {
    for await (const event of iterateSseEvents(reader)) {
      if (event.type !== "data") continue;
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        continue;
      }
      if (data.type === "error") throw new ProviderRequestError(safeProviderErrorText(data, key) ?? "Claude stopped with an error.", 200);
      if (data.type === "message_start" && typeof data.message?.usage?.input_tokens === "number") inputTokens = data.message.usage.input_tokens;
      if (data.type === "content_block_start" && data.content_block?.type === "server_tool_use" && data.content_block.name === "web_search") searches.set(data.index, "");
      if (data.type === "content_block_delta" && data.delta?.type === "input_json_delta" && searches.has(data.index) && typeof data.delta.partial_json === "string") {
        searches.set(data.index, (searches.get(data.index) ?? "") + data.delta.partial_json);
      }
      if (data.type === "content_block_stop" && searches.has(data.index)) {
        let query;
        try {
          query = JSON.parse(searches.get(data.index) || "{}").query;
        } catch {
        }
        searches.delete(data.index);
        yield typeof query === "string" && query.trim() ? { type: "search", query: query.trim().slice(0, 400) } : { type: "search" };
      }
      if (data.type === "content_block_start" && data.content_block?.type === "web_search_tool_result") {
        const results = data.content_block.content;
        if (Array.isArray(results)) for (const source of claudeWebSources(results, seen)) yield { type: "source", source };
      }
      if (data.type === "content_block_delta") {
        if (data.delta?.type === "text_delta" && typeof data.delta.text === "string") {
          if (data.delta.text) wroteText = true;
          yield { type: "text", text: data.delta.text };
        }
        if (data.delta?.type === "thinking_delta" && typeof data.delta.thinking === "string") yield { type: "reasoning", text: data.delta.thinking };
        if (data.delta?.type === "citations_delta") for (const source of claudeWebSources([data.delta.citation], seen)) yield { type: "source", source };
      }
      if (data.type === "message_delta" && typeof data.delta?.stop_reason === "string") stopReason = data.delta.stop_reason;
      if (data.type === "message_delta" && typeof data.usage?.output_tokens === "number") {
        yield { type: "usage", inputTokens, outputTokens: data.usage.output_tokens };
      }
    }
  } finally {
    await reader.cancel().catch(() => void 0);
    try {
      reader.releaseLock();
    } catch {
    }
  }
  if (!wroteText) throw new ProviderRequestError(claudeEmptyResponseMessage(stopReason), 200);
  yield { type: "done" };
}
var API_KEY_METHOD = {
  kind: "api-key",
  hint: "A Claude API key from platform.claude.com. Max and Team plans include monthly API credits for it.",
  setup: CLAUDE_API_KEY_SETUP
};
function claude(options = {}) {
  const paused = options.subscriptionsPaused ?? false;
  const subscription = options.subscription;
  const refresher = subscription && createCredentialRefresher({
    lockName: `byos-claude-refresh:${subscription.namespace?.trim() || "default"}`,
    readCredential: () => subscription.readCredential(),
    saveCredential: (value) => subscription.saveCredential(value),
    reconnectError: () => new ClaudeReconnectRequiredError()
  });
  const transportFor = (token) => subscription?.apiFetch && isClaudeSubscriptionRecord(token) ? subscription.apiFetch : void 0;
  async function accessToken(token, force, signal) {
    requireKey(token, paused);
    if (!isClaudeSubscriptionRecord(token)) return token;
    const current = decodeClaudeCredential(token);
    if (!current) throw new ClaudeReconnectRequiredError();
    const expired = current.expiresAt <= Date.now();
    if (!force && !claudeNeedsRefresh(current)) return current.accessToken;
    if (!subscription || !refresher || !current.refreshToken) {
      if (force || expired) throw new ClaudeReconnectRequiredError();
      return current.accessToken;
    }
    const value = await refresher.refreshed(token, () => refreshClaudeCredential(subscription.tokenFetch, current), signal);
    const next = decodeClaudeCredential(value);
    if (!next) throw new ClaudeReconnectRequiredError();
    return next.accessToken;
  }
  async function withRetry(token, signal, run) {
    const key = await accessToken(token, false, signal);
    try {
      return await run(key);
    } catch (error) {
      if (!(error instanceof ProviderRequestError) || error instanceof ClaudeBrowserAccessDeniedError || error.status !== 401 || !isClaudeSubscriptionRecord(token)) throw error;
      return run(await accessToken(subscription?.readCredential() || token, true, signal));
    }
  }
  return {
    id: "claude",
    displayName: "Claude",
    signIn: subscription && !paused ? [{ kind: "pkce", handshakeViaSite: true, completion: "paste-code" }, API_KEY_METHOD] : [API_KEY_METHOD],
    availability: () => ({ available: true }),
    webSearch: true,
    listModels: (token, signal) => withRetry(token, signal, (key) => listClaudeModels(key, signal, paused, transportFor(token))),
    async *stream(token, request) {
      const key = await accessToken(token, false, request.signal);
      const first = streamClaude(key, request, paused, transportFor(token));
      let started = false;
      try {
        for await (const event of first) {
          started = true;
          yield event;
        }
        return;
      } catch (error) {
        if (started || !(error instanceof ProviderRequestError) || error instanceof ClaudeBrowserAccessDeniedError || error.status !== 401 || !isClaudeSubscriptionRecord(token)) throw error;
      }
      const retryKey = await accessToken(subscription?.readCredential() || token, true, request.signal);
      yield* streamClaude(retryKey, request, paused, transportFor(token));
    }
  };
}

// packages/providers/src/gemini.ts
var GEMINI_API_KEY_URL = "https://aistudio.google.com/apikey";
var GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
var GEMINI_DEFAULT_IMAGE_MODEL = "gemini-3.1-flash-image";
var MAX_PAGES2 = 5;
var BUSY_PROVIDER = { name: "Gemini", credential: "api-key" };
var THINKING_EFFORTS = ["low", "medium", "high"];
var DECLINED_FINISH_REASONS = /* @__PURE__ */ new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"]);
var DECLINED_MESSAGE = "Gemini declined to answer this. Try rephrasing the question.";
var headers2 = (key, json) => ({
  "x-goog-api-key": key,
  ...json ? { "content-type": "application/json" } : {}
});
function geminiThinkingLevel(effort) {
  switch (effort) {
    case "minimal":
    case "low":
      return "LOW";
    case "medium":
      return "MEDIUM";
    case "high":
    case "xhigh":
    case "max":
    case "ultra":
      return "HIGH";
    default:
      return void 0;
  }
}
async function invalidKeyAs401(response) {
  if (response.status !== 400) return response;
  const text = await response.text().catch(() => "");
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
  }
  const details = payload?.error?.details;
  const invalid = Array.isArray(details) && details.some((detail) => {
    const reason = detail && typeof detail === "object" ? detail.reason : void 0;
    return typeof reason === "string" && /^API_KEY_/.test(reason);
  });
  return new Response(text, { status: invalid ? 401 : 400, headers: response.headers });
}
function modelPath(model) {
  const id = model.trim().replace(/^models\//, "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) throw new ProviderRequestError("Choose a Gemini model first.", 400);
  return `models/${encodeURIComponent(id)}`;
}
function versionOf2(id) {
  const match = /(\d+(?:\.\d+)*)/.exec(id);
  return match ? match[1].split(".").map(Number) : [];
}
var isPrerelease = (id) => /(?:^|-)(?:preview|exp|experimental)(?:-|$)/.test(id);
function sortGeminiModels(models) {
  return models.map((model, index) => ({ model, index, version: versionOf2(model.id), pre: isPrerelease(model.id) ? 1 : 0 })).sort((a, b) => {
    for (let i = 0; i < Math.max(a.version.length, b.version.length); i += 1) {
      const diff = (b.version[i] ?? -1) - (a.version[i] ?? -1);
      if (diff !== 0) return diff;
    }
    return a.pre - b.pre || a.index - b.index;
  }).map((entry) => entry.model);
}
function parseGeminiModels(rows, seen = /* @__PURE__ */ new Set()) {
  if (!Array.isArray(rows)) return [];
  const models = [];
  for (const raw of rows) {
    if (!raw || typeof raw.name !== "string") continue;
    const id = raw.name.replace(/^models\//, "");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) || seen.has(id) || !isChatModel(id)) continue;
    if (!Array.isArray(raw.supportedGenerationMethods) || !raw.supportedGenerationMethods.includes("generateContent")) continue;
    seen.add(id);
    models.push({
      id,
      name: typeof raw.displayName === "string" && raw.displayName.trim() ? raw.displayName.trim() : friendlyModelName(id),
      ...raw.thinking === true ? { reasoningEfforts: THINKING_EFFORTS.map((effort) => ({ effort })) } : {}
    });
  }
  return models;
}
async function listGeminiModels(key, signal) {
  const models = [];
  const seen = /* @__PURE__ */ new Set();
  let pageToken = "";
  for (let page = 0; page < MAX_PAGES2; page += 1) {
    const url = `${GEMINI_API_BASE_URL}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    const response = await sendProviderRequest(
      async () => invalidKeyAs401(await fetch(url, { headers: headers2(key, false), signal, redirect: "error" })),
      { provider: BUSY_PROVIDER, signal, secrets: [key] }
    );
    const payload = await response.json().catch(() => ({}));
    models.push(...parseGeminiModels(payload.models, seen));
    if (typeof payload.nextPageToken !== "string" || !payload.nextPageToken) break;
    pageToken = payload.nextPageToken;
  }
  return sortGeminiModels(models);
}
var count2 = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0;
async function* streamGemini(key, request) {
  const system = request.messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
  const level = geminiThinkingLevel(request.effort);
  const body = {
    contents: request.messages.filter((message) => message.role !== "system").map((message) => ({ role: message.role === "assistant" ? "model" : "user", parts: [{ text: message.content }] })),
    ...system ? { systemInstruction: { parts: [{ text: system }] } } : {},
    // Google's own search tool: Google runs the searches and bills the key.
    ...request.webSearch ? { tools: [{ googleSearch: {} }] } : {},
    ...level ? { generationConfig: { thinkingConfig: { thinkingLevel: level } } } : {}
  };
  const url = `${GEMINI_API_BASE_URL}/${modelPath(request.model)}:streamGenerateContent?alt=sse`;
  const response = await sendProviderRequest(
    async () => invalidKeyAs401(await fetch(url, { method: "POST", signal: request.signal, redirect: "error", headers: headers2(key, true), body: JSON.stringify(body) })),
    { provider: BUSY_PROVIDER, lane: request.lane, signal: request.signal, secrets: [key] }
  );
  if (!response.body) throw new ProviderRequestError("Gemini sent an empty response. Try again.", response.status);
  let wroteText = false;
  let declined = false;
  let usage;
  const queries = /* @__PURE__ */ new Set();
  const urls = /* @__PURE__ */ new Set();
  const reader = response.body.getReader();
  try {
    for await (const event of iterateSseEvents(reader)) {
      if (event.type !== "data") continue;
      let chunk;
      try {
        chunk = JSON.parse(event.data);
      } catch {
        continue;
      }
      if (chunk.error) throw new ProviderRequestError(safeProviderErrorText(chunk, key) ?? "Gemini stopped with an error.", 200);
      const blockReason = chunk.promptFeedback?.blockReason;
      if (typeof blockReason === "string" && blockReason && blockReason !== "BLOCK_REASON_UNSPECIFIED") declined = true;
      if (chunk.usageMetadata) usage = chunk.usageMetadata;
      const candidate = chunk.candidates?.[0];
      if (!candidate) continue;
      if (typeof candidate.finishReason === "string" && DECLINED_FINISH_REASONS.has(candidate.finishReason)) declined = true;
      for (const part of candidate.content?.parts ?? []) {
        if (typeof part?.text !== "string" || !part.text) continue;
        if (part.thought === true) {
          yield { type: "reasoning", text: part.text };
          continue;
        }
        wroteText = true;
        yield { type: "text", text: part.text };
      }
      const grounding = candidate.groundingMetadata;
      if (Array.isArray(grounding?.webSearchQueries)) {
        for (const query of grounding.webSearchQueries) {
          if (typeof query !== "string" || !query.trim() || queries.has(query)) continue;
          queries.add(query);
          yield { type: "search", query: query.trim().slice(0, 400) };
        }
      }
      if (Array.isArray(grounding?.groundingChunks)) {
        for (const item of grounding.groundingChunks) {
          const uri = item?.web?.uri;
          if (typeof uri !== "string" || !/^https?:\/\//i.test(uri) || urls.has(uri)) continue;
          urls.add(uri);
          const title = item?.web?.title;
          const source = { url: uri, title: typeof title === "string" && title.trim() ? title.trim() : uri };
          yield { type: "source", source };
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => void 0);
    try {
      reader.releaseLock();
    } catch {
    }
  }
  if (!wroteText) throw new ProviderRequestError(declined ? DECLINED_MESSAGE : emptyResponseMessage(BUSY_PROVIDER), 200);
  if (usage) {
    const candidates = count2(usage.candidatesTokenCount);
    const thoughts = count2(usage.thoughtsTokenCount);
    yield {
      type: "usage",
      inputTokens: count2(usage.promptTokenCount),
      outputTokens: candidates === void 0 && thoughts === void 0 ? void 0 : (candidates ?? 0) + (thoughts ?? 0)
    };
  }
  yield { type: "done" };
}
var API_KEY_METHOD2 = {
  kind: "api-key",
  hint: "A Gemini API key from Google AI Studio (aistudio.google.com)",
  setup: [{ label: "Create a Gemini API key", url: GEMINI_API_KEY_URL }]
};
function gemini() {
  return {
    id: "gemini",
    displayName: "Gemini",
    signIn: [API_KEY_METHOD2],
    availability: () => ({ available: true }),
    webSearch: true,
    listModels: (token, signal) => listGeminiModels(token, signal),
    stream: (token, request) => streamGemini(token, request)
  };
}
var bare = (id) => id.replace(/^models\//, "");
var IMAGE_MIME = /^image\/(png|jpeg|webp|gif)$/;
function finalGeminiImage(payload) {
  const parts = payload?.candidates?.[0]?.content?.parts;
  let found;
  for (const part of Array.isArray(parts) ? parts : []) {
    if (part?.thought === true) continue;
    const mime = part.inlineData?.mimeType ?? part.inline_data?.mime_type;
    const data = part.inlineData?.data ?? part.inline_data?.data;
    if (typeof mime === "string" && IMAGE_MIME.test(mime) && typeof data === "string" && /^[A-Za-z0-9+/=]+$/.test(data)) found = { mime, base64: data };
  }
  return found;
}
async function generateGeminiImages(apiKey, request) {
  const n = request.n ?? 1;
  if (!request.prompt.trim()) throw new TypeError("A prompt is required.");
  if (!Number.isInteger(n) || n < 1 || n > 4) throw new TypeError("n must be 1 to 4.");
  const model = bare(request.model ?? GEMINI_DEFAULT_IMAGE_MODEL);
  if (!/^[a-z0-9][a-z0-9.-]{0,99}$/.test(model)) throw new TypeError("Invalid model.");
  if (request.aspectRatio !== void 0 && !/^\d{1,2}:\d{1,2}$/.test(request.aspectRatio)) throw new TypeError("Invalid aspect ratio.");
  const send = request.fetch ?? ((input, init) => fetch(input, init));
  const body = JSON.stringify({
    contents: [{ parts: [{ text: request.prompt }] }],
    generationConfig: { responseModalities: ["IMAGE"], ...request.aspectRatio ? { imageConfig: { aspectRatio: request.aspectRatio } } : {} }
  });
  const images = [];
  for (let i = 0; i < n; i++) {
    const response = await sendProviderRequest(async () => invalidKeyAs401(await send(`${GEMINI_API_BASE_URL}/models/${model}:generateContent`, {
      method: "POST",
      signal: request.signal,
      redirect: "error",
      credentials: "omit",
      headers: headers2(apiKey, true),
      body
    })), { provider: BUSY_PROVIDER, signal: request.signal, secrets: [apiKey] });
    const image = finalGeminiImage(await response.json().catch(() => void 0));
    if (!image) throw new ProviderRequestError("Gemini answered without an image. Try a different prompt.", 502);
    images.push(image);
  }
  return images;
}

// packages/providers/src/openrouter-sign-in.ts
var DEFAULT_MESSAGES = {
  noAttempt: "This OpenRouter callback no longer matches a sign-in attempt. Retry connection.",
  expired: "The OpenRouter sign-in attempt expired. Retry connection.",
  unverifiable: "This OpenRouter callback could not be verified. Retry connection.",
  exchangeFailed: "OpenRouter could not finish the connection. Retry sign-in."
};
function toBase64Url(bytes) {
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function randomVerifier() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(64)));
}
async function challengeFor(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return toBase64Url(new Uint8Array(digest));
}
function createOpenRouterSignIn(options) {
  const KEY_STORAGE = options.keyStorageKey;
  const SESSION_ONLY = options.credentialPersistence === "session";
  const VERIFIER_STORAGE = options.transactionStorageKey;
  const HANDOFF_CHANNEL = options.handoffChannel;
  const HANDOFF_FALLBACK_KEY = options.handoffFallbackKey;
  const PKCE_TTL_MS = options.ttlMs ?? 20 * 60 * 1e3;
  const API_ROOT2 = options.apiRoot ?? "https://openrouter.ai/api/v1";
  const AUTH_URL = options.authUrl ?? "https://openrouter.ai/auth";
  const DEFAULT_RETURN_ROUTE = options.defaultReturnRoute ?? "";
  const RESYNC_EVENTS = options.resyncEvents ?? [];
  const messages = { ...DEFAULT_MESSAGES, ...options.messages };
  let oauthExchangeCode;
  let oauthExchangePromise;
  function storePkceTransaction(transaction) {
    const serialized = JSON.stringify(transaction);
    sessionStorage.setItem(VERIFIER_STORAGE, serialized);
    localStorage.setItem(VERIFIER_STORAGE, serialized);
  }
  function clearPkceTransaction() {
    sessionStorage.removeItem(VERIFIER_STORAGE);
    localStorage.removeItem(VERIFIER_STORAGE);
  }
  function parseStoredTransaction() {
    const raw = sessionStorage.getItem(VERIFIER_STORAGE) || localStorage.getItem(VERIFIER_STORAGE);
    if (!raw) return void 0;
    try {
      const transaction = JSON.parse(raw);
      if (typeof transaction.verifier !== "string" || !transaction.verifier) return void 0;
      if (typeof transaction.createdAt !== "number" || Date.now() - transaction.createdAt > PKCE_TTL_MS) return void 0;
      return transaction;
    } catch {
      return void 0;
    }
  }
  function readPkceVerifier() {
    const raw = sessionStorage.getItem(VERIFIER_STORAGE) || localStorage.getItem(VERIFIER_STORAGE);
    if (!raw) throw new Error(messages.noAttempt);
    try {
      const transaction = JSON.parse(raw);
      if (typeof transaction.verifier !== "string" || !transaction.verifier) throw new Error("invalid");
      if (typeof transaction.createdAt !== "number" || Date.now() - transaction.createdAt > PKCE_TTL_MS) {
        clearPkceTransaction();
        throw new Error("expired");
      }
      return transaction.verifier;
    } catch (error) {
      if (!raw.startsWith("{") && raw.length >= 43) return raw;
      if (error instanceof Error && error.message === "expired") {
        throw new Error(messages.expired);
      }
      clearPkceTransaction();
      throw new Error(messages.unverifiable);
    }
  }
  function peekReturnRoute() {
    const transaction = parseStoredTransaction();
    return typeof transaction?.returnRoute === "string" ? transaction.returnRoute : void 0;
  }
  function getStoredKey() {
    if (SESSION_ONLY) {
      const key = sessionStorage.getItem(KEY_STORAGE) ?? localStorage.getItem(KEY_STORAGE) ?? "";
      if (key) sessionStorage.setItem(KEY_STORAGE, key);
      localStorage.removeItem(KEY_STORAGE);
      return key;
    }
    const browserKey = localStorage.getItem(KEY_STORAGE);
    if (browserKey !== null) {
      sessionStorage.removeItem(KEY_STORAGE);
      return browserKey;
    }
    const sessionKey = sessionStorage.getItem(KEY_STORAGE) || "";
    if (sessionKey) storeKey(sessionKey);
    return sessionKey;
  }
  function storeKey(key) {
    if (SESSION_ONLY) {
      sessionStorage.setItem(KEY_STORAGE, key);
      localStorage.removeItem(KEY_STORAGE);
      return;
    }
    sessionStorage.removeItem(KEY_STORAGE);
    localStorage.setItem(KEY_STORAGE, key);
  }
  function clearKey() {
    sessionStorage.removeItem(KEY_STORAGE);
    if (SESSION_ONLY) localStorage.removeItem(KEY_STORAGE);
    else localStorage.setItem(KEY_STORAGE, "");
  }
  async function begin() {
    const verifier = randomVerifier();
    const challenge = await challengeFor(verifier);
    const returnRoute = window.location.hash || DEFAULT_RETURN_ROUTE;
    storePkceTransaction({ verifier, createdAt: Date.now(), returnRoute });
    const callbackUrl = new URL(`${window.location.origin}${window.location.pathname}`);
    const authUrl = new URL(AUTH_URL);
    authUrl.searchParams.set("callback_url", callbackUrl.toString());
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    window.location.assign(authUrl.toString());
  }
  async function complete(code) {
    if (oauthExchangeCode === code && oauthExchangePromise) return oauthExchangePromise;
    oauthExchangeCode = code;
    oauthExchangePromise = (async () => {
      const verifier = readPkceVerifier();
      const response = await fetch(`${API_ROOT2}/auth/keys`, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.key) {
        if (response.status === 400 || response.status === 403) clearPkceTransaction();
        const message = providerErrorText(payload) || messages.exchangeFailed;
        throw new Error(redactProviderSecrets(message, [code, verifier]));
      }
      clearPkceTransaction();
      storeKey(payload.key);
      return payload.key;
    })();
    return oauthExchangePromise;
  }
  function broadcast(result) {
    if (result.type === "connected") storeKey(result.key);
    const signal = result.type === "connected" ? { type: "connected" } : result;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel(HANDOFF_CHANNEL);
        channel.postMessage(signal);
        channel.close();
      }
    } catch {
    }
    try {
      localStorage.setItem(HANDOFF_FALLBACK_KEY, JSON.stringify({ ...signal, at: Date.now() }));
      localStorage.removeItem(HANDOFF_FALLBACK_KEY);
    } catch {
    }
  }
  function listen(onResult) {
    const teardown = [];
    let lastKey = getStoredKey();
    const syncConnection = () => {
      const key = getStoredKey();
      if (key === lastKey) return;
      lastKey = key;
      onResult(key ? { type: "connected", key } : { type: "disconnected" });
    };
    const receiveSignal = (value) => {
      if (!value || typeof value !== "object") return;
      const signal = value;
      if (signal.type === "error" && typeof signal.message === "string") {
        onResult({ type: "error", message: signal.message });
      } else if (signal.type === "connected" || signal.type === "disconnected") {
        syncConnection();
      }
    };
    try {
      if (typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel(HANDOFF_CHANNEL);
        channel.onmessage = (event) => receiveSignal(event.data);
        teardown.push(() => channel.close());
      }
    } catch {
    }
    const onStorage = (event) => {
      if (event.key === KEY_STORAGE || event.key === null) {
        syncConnection();
        return;
      }
      if (event.key !== HANDOFF_FALLBACK_KEY || !event.newValue) return;
      try {
        receiveSignal(JSON.parse(event.newValue));
      } catch {
      }
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", syncConnection);
    window.addEventListener("pageshow", syncConnection);
    RESYNC_EVENTS.forEach((name) => window.addEventListener(name, syncConnection));
    teardown.push(() => window.removeEventListener("storage", onStorage));
    teardown.push(() => window.removeEventListener("focus", syncConnection));
    teardown.push(() => window.removeEventListener("pageshow", syncConnection));
    RESYNC_EVENTS.forEach((name) => teardown.push(() => window.removeEventListener(name, syncConnection)));
    return () => teardown.forEach((fn) => fn());
  }
  return {
    begin,
    complete,
    peekReturnRoute,
    getStoredKey,
    storeKey,
    clearKey,
    broadcast,
    listen,
    /** Exposed so a site can test its return-route handling without a real redirect. */
    storePkceTransaction
  };
}

// packages/providers/src/huggingface-sign-in.ts
var DEFAULT_MESSAGES2 = {
  noAttempt: "This Hugging Face callback no longer matches a sign-in attempt. Retry connection.",
  expired: "The Hugging Face sign-in attempt expired. Retry connection.",
  stateMismatch: "This Hugging Face callback could not be verified. Retry connection.",
  exchangeFailed: "Hugging Face could not finish the connection. Retry sign-in.",
  tokenExpired: "Your Hugging Face sign-in expired. Sign in again."
};
function toBase64Url2(bytes) {
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function randomVerifier2() {
  return toBase64Url2(crypto.getRandomValues(new Uint8Array(64)));
}
function randomState() {
  return toBase64Url2(crypto.getRandomValues(new Uint8Array(32)));
}
async function challengeFor2(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return toBase64Url2(new Uint8Array(digest));
}
function createHuggingFaceSignIn(options) {
  const TOKEN_STORAGE = options.tokenStorageKey;
  const TRANSACTION_STORAGE = options.transactionStorageKey;
  const HANDOFF_CHANNEL = options.handoffChannel;
  const HANDOFF_FALLBACK_KEY = options.handoffFallbackKey;
  const PKCE_TTL_MS = options.ttlMs ?? 20 * 60 * 1e3;
  const AUTH_URL = options.authUrl ?? "https://huggingface.co/oauth/authorize";
  const TOKEN_URL = options.tokenUrl ?? "https://huggingface.co/oauth/token";
  const SCOPES = options.scopes ?? "openid profile inference-api";
  const DEFAULT_RETURN_ROUTE = options.defaultReturnRoute ?? "";
  const RESYNC_EVENTS = options.resyncEvents ?? [];
  const messages = { ...DEFAULT_MESSAGES2, ...options.messages };
  let oauthExchangeCode;
  let oauthExchangePromise;
  function storeTransaction(transaction) {
    const serialized = JSON.stringify(transaction);
    sessionStorage.setItem(TRANSACTION_STORAGE, serialized);
    localStorage.setItem(TRANSACTION_STORAGE, serialized);
  }
  function clearTransaction() {
    sessionStorage.removeItem(TRANSACTION_STORAGE);
    localStorage.removeItem(TRANSACTION_STORAGE);
  }
  function parseStoredTransaction() {
    const raw = sessionStorage.getItem(TRANSACTION_STORAGE) || localStorage.getItem(TRANSACTION_STORAGE);
    if (!raw) return void 0;
    try {
      const transaction = JSON.parse(raw);
      if (typeof transaction.verifier !== "string" || !transaction.verifier) return void 0;
      if (typeof transaction.createdAt !== "number" || Date.now() - transaction.createdAt > PKCE_TTL_MS) return void 0;
      return transaction;
    } catch {
      return void 0;
    }
  }
  function peekReturnRoute() {
    const transaction = parseStoredTransaction();
    return typeof transaction?.returnRoute === "string" ? transaction.returnRoute : void 0;
  }
  function readTransaction(state) {
    const raw = sessionStorage.getItem(TRANSACTION_STORAGE) || localStorage.getItem(TRANSACTION_STORAGE);
    if (!raw) throw new Error(messages.noAttempt);
    let transaction;
    try {
      transaction = JSON.parse(raw);
    } catch {
      clearTransaction();
      throw new Error(messages.noAttempt);
    }
    if (typeof transaction.verifier !== "string" || !transaction.verifier || typeof transaction.state !== "string" || !transaction.state) {
      clearTransaction();
      throw new Error(messages.noAttempt);
    }
    if (typeof transaction.createdAt !== "number" || Date.now() - transaction.createdAt > PKCE_TTL_MS) {
      clearTransaction();
      throw new Error(messages.expired);
    }
    if (transaction.state !== state) {
      clearTransaction();
      throw new Error(messages.stateMismatch);
    }
    return transaction;
  }
  function getStoredToken() {
    const raw = localStorage.getItem(TOKEN_STORAGE);
    if (!raw) return null;
    try {
      const record = JSON.parse(raw);
      if (typeof record.accessToken !== "string" || !record.accessToken || typeof record.expiresAt !== "number") return null;
      return { accessToken: record.accessToken, expiresAt: record.expiresAt, refreshToken: typeof record.refreshToken === "string" ? record.refreshToken : void 0 };
    } catch {
      return null;
    }
  }
  function getUsableStoredToken() {
    const token = getStoredToken();
    if (!token) return null;
    if (Date.now() < token.expiresAt) return token;
    return token.refreshToken ? token : null;
  }
  function storeToken(token) {
    localStorage.setItem(TOKEN_STORAGE, JSON.stringify(token));
  }
  function clearToken() {
    localStorage.removeItem(TOKEN_STORAGE);
  }
  async function begin() {
    const verifier = randomVerifier2();
    const challenge = await challengeFor2(verifier);
    const state = randomState();
    const returnRoute = window.location.hash || DEFAULT_RETURN_ROUTE;
    storeTransaction({ verifier, state, createdAt: Date.now(), returnRoute });
    const authUrl = new URL(AUTH_URL);
    authUrl.searchParams.set("client_id", options.clientId);
    authUrl.searchParams.set("redirect_uri", options.redirectUri);
    authUrl.searchParams.set("scope", SCOPES);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    window.location.assign(authUrl.toString());
  }
  async function buildAuthorizeUrl(state, challenge) {
    const authUrl = new URL(AUTH_URL);
    authUrl.searchParams.set("client_id", options.clientId);
    authUrl.searchParams.set("redirect_uri", options.redirectUri);
    authUrl.searchParams.set("scope", SCOPES);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    return authUrl.toString();
  }
  async function exchangeToken(body, secrets = []) {
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.access_token) {
      throw new Error(redactProviderSecrets(payload.error_description || payload.error || messages.exchangeFailed, secrets));
    }
    const expiresAt = Date.now() + (typeof payload.expires_in === "number" ? payload.expires_in : 3600) * 1e3;
    return { accessToken: payload.access_token, expiresAt, refreshToken: payload.refresh_token };
  }
  async function complete(code, state) {
    if (oauthExchangeCode === code && oauthExchangePromise) return oauthExchangePromise;
    oauthExchangeCode = code;
    oauthExchangePromise = (async () => {
      const transaction = readTransaction(state);
      const token = await exchangeToken(new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: options.redirectUri,
        client_id: options.clientId,
        code_verifier: transaction.verifier
      }), [code, transaction.verifier]);
      clearTransaction();
      storeToken(token);
      return token;
    })();
    return oauthExchangePromise;
  }
  async function refresh() {
    const current = getStoredToken();
    if (!current?.refreshToken) {
      clearToken();
      throw new Error(messages.tokenExpired);
    }
    try {
      const token = await exchangeToken(new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: current.refreshToken,
        client_id: options.clientId
      }), [current.refreshToken]);
      storeToken(token);
      return token;
    } catch (error) {
      clearToken();
      throw error instanceof Error ? error : new Error(messages.tokenExpired);
    }
  }
  function broadcast(result) {
    if (result.type === "connected") storeToken(result.token);
    const signal = result.type === "connected" ? { type: "connected" } : result;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel(HANDOFF_CHANNEL);
        channel.postMessage(signal);
        channel.close();
      }
    } catch {
    }
    try {
      localStorage.setItem(HANDOFF_FALLBACK_KEY, JSON.stringify({ ...signal, at: Date.now() }));
      localStorage.removeItem(HANDOFF_FALLBACK_KEY);
    } catch {
    }
  }
  function listen(onResult) {
    const teardown = [];
    let lastToken = getStoredToken()?.accessToken ?? "";
    const syncConnection = () => {
      const token = getStoredToken();
      const accessToken = token?.accessToken ?? "";
      if (accessToken === lastToken) return;
      lastToken = accessToken;
      onResult(token ? { type: "connected", token } : { type: "disconnected" });
    };
    const receiveSignal = (value) => {
      if (!value || typeof value !== "object") return;
      const signal = value;
      if (signal.type === "error" && typeof signal.message === "string") {
        onResult({ type: "error", message: signal.message });
      } else if (signal.type === "connected" || signal.type === "disconnected") {
        syncConnection();
      }
    };
    try {
      if (typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel(HANDOFF_CHANNEL);
        channel.onmessage = (event) => receiveSignal(event.data);
        teardown.push(() => channel.close());
      }
    } catch {
    }
    const onStorage = (event) => {
      if (event.key === TOKEN_STORAGE || event.key === null) {
        syncConnection();
        return;
      }
      if (event.key !== HANDOFF_FALLBACK_KEY || !event.newValue) return;
      try {
        receiveSignal(JSON.parse(event.newValue));
      } catch {
      }
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", syncConnection);
    window.addEventListener("pageshow", syncConnection);
    RESYNC_EVENTS.forEach((name) => window.addEventListener(name, syncConnection));
    teardown.push(() => window.removeEventListener("storage", onStorage));
    teardown.push(() => window.removeEventListener("focus", syncConnection));
    teardown.push(() => window.removeEventListener("pageshow", syncConnection));
    RESYNC_EVENTS.forEach((name) => teardown.push(() => window.removeEventListener(name, syncConnection)));
    return () => teardown.forEach((fn) => fn());
  }
  return {
    begin,
    complete,
    refresh,
    peekReturnRoute,
    getStoredToken,
    getUsableStoredToken,
    storeToken,
    clearToken,
    broadcast,
    listen,
    /** Exposed so a site (or a test) can build/verify the authorize URL and PKCE machinery without a
     * real redirect. */
    storeTransaction,
    buildAuthorizeUrl,
    challengeFor: challengeFor2
  };
}

// packages/providers/src/order.ts
var DEFAULT_SERVICE_ORDER = ["claude", "chatgpt", "grok", "gemini", "openrouter", "groq", "huggingface"];
var NOT_RECOMMENDED_REASON = {};
function orderServices(items, keyOf, order = DEFAULT_SERVICE_ORDER) {
  const rank = (item) => {
    const key = keyOf(item);
    const index = key ? order.indexOf(key) : -1;
    return index === -1 ? order.length : index;
  };
  return items.map((item, index) => ({ item, index })).sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index).map((entry) => entry.item);
}

// packages/providers/src/on-device.ts
var ON_DEVICE_PROVIDERS = [
  {
    id: "local",
    displayName: "Local (Embedded)",
    description: "Run AI locally with llama.cpp \u2014 no server needed",
    execution: "on-device"
  },
  {
    id: "mlx",
    displayName: "On-device (MLX)",
    description: "Run a downloaded MLX model on-device. Offline. iOS/macOS only.",
    execution: "on-device"
  },
  {
    id: "foundation-models",
    displayName: "Apple Intelligence",
    description: "Apple's on-device model. Requires macOS 26+ or iOS 26+ on Apple Intelligence hardware.",
    execution: "on-device"
  }
];
var RUNTIME_UNAVAILABLE = "This provider requires a native on-device runtime.";
var BINDING_UNAVAILABLE = "This native runtime does not support this provider.";
var BRIDGE_UNAVAILABLE = "The native provider is not connected.";
var PROVIDER_UNAVAILABLE = "The on-device provider is unavailable.";
var ABORTED = "The operation was aborted.";
function isAbortError(error) {
  try {
    return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
  } catch {
    return false;
  }
}
function abortError() {
  return new DOMException(ABORTED, "AbortError");
}
function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}
function safeBridgeCall(operation) {
  try {
    return operation();
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new Error(PROVIDER_UNAVAILABLE);
  }
}
function safeBridgePromise(operation) {
  try {
    return operation().catch((error) => {
      if (isAbortError(error)) throw abortError();
      throw new Error(PROVIDER_UNAVAILABLE);
    });
  } catch (error) {
    if (isAbortError(error)) throw abortError();
    throw new Error(PROVIDER_UNAVAILABLE);
  }
}
function bridgeReadiness(bridge) {
  if (!bridge) return { available: false, reason: BRIDGE_UNAVAILABLE };
  try {
    return safeBridgeCall(() => bridge.availability());
  } catch {
    return { available: false, reason: PROVIDER_UNAVAILABLE };
  }
}
function makeAbortRace(signal) {
  if (!signal) return void 0;
  let rejectAbort;
  const promise = new Promise((_resolve, reject) => {
    rejectAbort = reject;
  });
  void promise.catch(() => {
  });
  const onAbort = () => rejectAbort(abortError());
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  return { promise, cancel: () => signal.removeEventListener("abort", onAbort) };
}
async function* guardedStream(request, availability, requireReady) {
  const signal = request.signal;
  throwIfAborted(signal);
  const ready = availability();
  if (!ready.available) throw new Error(ready.reason);
  let iterator;
  let returned = false;
  const returnIterator = async (wait) => {
    if (returned || !iterator?.return) return;
    returned = true;
    try {
      const closing = Promise.resolve(iterator.return());
      if (wait) await closing;
      else void closing.catch(() => {
      });
    } catch {
    }
  };
  const abortRace = makeAbortRace(signal);
  let wasAborted = false;
  try {
    throwIfAborted(signal);
    const liveBridge = requireReady(signal);
    const source = safeBridgeCall(() => liveBridge.stream(request));
    iterator = source[Symbol.asyncIterator]();
    throwIfAborted(signal);
    while (true) {
      throwIfAborted(signal);
      const next = safeBridgePromise(() => Promise.resolve(iterator.next()));
      const result = abortRace ? await Promise.race([next, abortRace.promise]) : await next;
      if (result.done) return;
      yield result.value;
    }
  } catch (error) {
    if (isAbortError(error)) {
      wasAborted = true;
      await returnIterator(false);
      throw abortError();
    }
    throw new Error(PROVIDER_UNAVAILABLE);
  } finally {
    abortRace?.cancel();
    await returnIterator(!wasAborted);
  }
}
function onDeviceProvidersFor(runtime) {
  if (runtime.kind !== "native") return [];
  return ON_DEVICE_PROVIDERS.filter((provider) => runtime.supportedProviders.includes(provider.id));
}
function createOnDeviceProvider(id, options) {
  const metadata = ON_DEVICE_PROVIDERS.find((provider) => provider.id === id);
  const runtimeSupported = options.runtime.kind === "native" && options.runtime.supportedProviders.includes(id);
  const availability = () => {
    if (options.runtime.kind !== "native") return { available: false, reason: RUNTIME_UNAVAILABLE };
    if (!runtimeSupported) return { available: false, reason: BINDING_UNAVAILABLE };
    return bridgeReadiness(options.bridge);
  };
  const requireReady = (signal) => {
    throwIfAborted(signal);
    const state = availability();
    if (!state.available) throw new Error(state.reason);
    return options.bridge;
  };
  return {
    id,
    displayName: metadata.displayName,
    signIn: [],
    availability,
    async listModels(signal) {
      const bridge = requireReady(signal);
      throwIfAborted(signal);
      return safeBridgePromise(() => bridge.listModels(signal));
    },
    stream(request) {
      return guardedStream(request, availability, requireReady);
    }
  };
}
export {
  ANTHROPIC_POLICY_URL,
  BUSY_POLICY,
  BusyCooldowns,
  CHAT_HEDGE_BOUNDS,
  CLAUDE_API_KEY_SETUP,
  CLAUDE_AUTHORIZE_URL,
  CLAUDE_BROWSER_ACCESS_DENIED_NOTE,
  CLAUDE_BROWSER_ACCESS_RETRY_DELAYS_MS,
  CLAUDE_BROWSER_OAUTH_SCOPE,
  CLAUDE_CODE_SYSTEM_PREFIX,
  CLAUDE_DEFAULT_TEMPERATURE,
  CLAUDE_OAUTH_BETA,
  CLAUDE_OAUTH_CLIENT_ID,
  CLAUDE_OAUTH_SCOPE,
  CLAUDE_PASTE_REDIRECT_URI,
  CLAUDE_PLAN_CREDITS_URL,
  CLAUDE_SUBSCRIPTIONS_PAUSED_NOTE,
  CLAUDE_THINKING_MAX_TOKENS_FLOOR,
  CLAUDE_TOKEN_URL,
  CLAUDE_WEB_SEARCH_TOOL,
  CODEX_ACCOUNT_CATALOG_URL,
  CODEX_CLIENT_VERSION,
  CONFIRM_REPROBE_MS,
  CREDENTIAL_MODES,
  ChatGPTResponseError,
  ChatGPTResponsesStream,
  ClaudeAuthError,
  ClaudeBrowserAccessDeniedError,
  ClaudeReconnectRequiredError,
  CredentialModeError,
  DEFAULT_CREDENTIAL_MODE,
  DEFAULT_SERVICE_ORDER,
  DEGRADED_RTT_MS,
  GEMINI_API_BASE_URL,
  GEMINI_API_KEY_URL,
  GEMINI_DEFAULT_IMAGE_MODEL,
  GrokAuthError,
  GrokReconnectRequiredError,
  LINK_STRIKES,
  NOT_RECOMMENDED_REASON,
  ON_DEVICE_PROVIDERS,
  OpenRouterAuthenticationError,
  PROBE_TIMEOUT_MS,
  PROVIDER_BASE_URLS,
  ProviderBusyError,
  ProviderFailure,
  ProviderRequestError,
  REPROBE_MS,
  RequestPacer,
  SUMMARY_HEDGE_BOUNDS,
  XAI_DEFAULT_LIFETIME_SECONDS,
  XAI_DEVICE_CODE_CONFIG,
  XAI_DEVICE_CODE_GRANT,
  XAI_DEVICE_CODE_URL,
  XAI_DEVICE_DEFAULT_EXPIRES_SECONDS,
  XAI_DEVICE_MAX_WAIT_SECONDS,
  XAI_FORM_HEADERS,
  XAI_OAUTH_CLIENT_ID,
  XAI_OAUTH_SCOPE,
  XAI_PLAN_BASE_URL,
  XAI_REFRESH_WINDOW_MS,
  XAI_SLOW_DOWN_SECONDS,
  XAI_TOKEN_URL,
  adaptiveHedgeMs,
  allowsCredentialKind,
  allowsSignInMethod,
  assertCredentialAllowed,
  assertSignInChoiceOptions,
  beginClaudeSignIn,
  buildClaudeTokenRequest,
  buildXaiResponsesBody,
  busyCooldowns,
  busySignal,
  busyWaitSeconds,
  chatGPTFriendlyError,
  chatGPTOutputText,
  chatGPTResponsesInput,
  classifyClaudeRefreshFailure,
  classifyProviderError,
  classifyXaiPollError,
  classifyXaiRefreshFailure,
  claude,
  claudeAcceptsTemperature,
  claudeAuthorizeUrl,
  claudeCodeChallenge,
  claudeCredentialAllowed,
  claudeEmptyResponseMessage,
  claudeModelVersion,
  claudeNeedsRefresh,
  claudeSignInUrl,
  claudeSystem,
  claudeThinksByDefault,
  claudeTokenRelayFetch,
  completeClaudeSignIn,
  createCredentialRefresher,
  createCredentialVault,
  createEffortStore,
  createGrokSubscription,
  createHuggingFaceSignIn,
  createModelCatalogCache,
  createOnDeviceProvider,
  createOpenRouterSignIn,
  createSignInChoiceStore,
  credentialKind,
  decideBusy,
  decodeClaudeCredential,
  decodeClaudeSignInAttempt,
  decodeGrokCredential,
  emptyResponseMessage,
  encodeClaudeCredential,
  encodeClaudeSignInAttempt,
  encodeGrokCredential,
  endpointFetch,
  endpointFor,
  fetchClaudeRetryingBrowserAccess,
  filterClaudeTokenResponse,
  finalGeminiImage,
  formatReset,
  friendlyModelName,
  gemini,
  geminiThinkingLevel,
  generateGeminiImages,
  grok,
  grokCredentialFromDeviceTokens,
  grokCredentialFromLegacy,
  grokNeedsRefresh,
  grokVaultBinding,
  groq,
  huggingface,
  isBadProbe,
  isChatModel,
  isClaudeBrowserAccessDenied,
  isClaudeSubscriptionCredential,
  isClaudeSubscriptionRecord,
  isCredentialMode,
  isGrokSubscriptionRecord,
  isInformativeErrorDetail,
  isLocalNetworkHost,
  isLostConnection,
  isReasoningEffort,
  isRefusal429,
  isUsableModelId,
  iterateSseEvents,
  joinUserInput,
  linkVerdict,
  listClaudeModels,
  listGeminiModels,
  listModelsForEndpoint,
  listOpenRouterModels,
  onDeviceProvidersFor,
  openrouter,
  orderServices,
  overloadedMessage,
  parseAnthropicModels,
  parseClaudePastedCode,
  parseCredentialMode,
  parseGeminiModels,
  parseModelCatalog,
  parseSseLine,
  parseXaiDeviceStart,
  parseXaiResponsesPayload,
  parseXaiTokenResponse,
  pickerModels,
  providerErrorEnvelope,
  providerErrorMessage,
  providerErrorText,
  providerFailureMessage,
  providersForCredentialMode,
  rateLimitMessage,
  readClaudePastedCode,
  readOpenRouterKeyInfo,
  reasoningEffortOptions,
  redactProviderSecrets,
  refreshClaudeCredential,
  refreshGrokCredential,
  requestPacer,
  requireStoragePrefix,
  resolveSignInChoice,
  resolveStorage,
  retryingLostConnection,
  runWithOfflineFallback,
  safeGet,
  safeProviderErrorText,
  safeRemove,
  safeSet,
  sendProviderRequest,
  sendRetryingWhenBusy,
  shapeChatGPTBody,
  shapeClaudeBody,
  signInMethodsFor,
  sourcesFromAnnotations,
  streamChatCompletions,
  streamClaude,
  streamGemini,
  streamXaiResponses,
  streamXaiWebSearch,
  tokenNeedsRefresh,
  trimDegenerateRepetition,
  validateClaudeTokenRequest,
  watchLink,
  xaiFormBody,
  xaiResponsesErrorText,
  xaiResponsesUrl,
  xaiSearchStep,
  xaiTokenRequestFields,
  xaiTokenUrl
};
