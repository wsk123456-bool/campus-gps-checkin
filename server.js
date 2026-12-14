"use strict";

const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { URL } = require("node:url");

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(path.join(__dirname, ".env"));

if (Number(process.versions.node.split(".")[0]) < 18) {
  console.error("需要 Node.js 18 或更高版本。");
  process.exit(1);
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const TIME_ZONE = process.env.TIME_ZONE || "Asia/Shanghai";
const PUBLIC_DIR = path.join(__dirname, "public");
const MOCK_MODE = String(process.env.MOCK_MODE || "false").toLowerCase() === "true";

const CENTER_LAT = Number(process.env.CENTER_LAT || 31.2304);
const CENTER_LNG = Number(process.env.CENTER_LNG || 121.4737);
const ALLOWED_RADIUS_METERS = Number(process.env.ALLOWED_RADIUS_METERS || 100);
const CHECKIN_START = process.env.CHECKIN_START || "07:30";
const CHECKIN_END = process.env.CHECKIN_END || "09:00";
const MAX_GPS_ACCURACY_METERS = Number(process.env.MAX_GPS_ACCURACY_METERS || 200);
const ALLOW_MANUAL = String(process.env.ALLOW_MANUAL || "true").toLowerCase() === "true";

const FEISHU_APP_ID = process.env.FEISHU_APP_ID || "";
const FEISHU_APP_SECRET = process.env.FEISHU_APP_SECRET || "";
const FEISHU_APP_TOKEN = process.env.FEISHU_APP_TOKEN || "";
const FEISHU_TABLE_ID = process.env.FEISHU_TABLE_ID || "";
const FEISHU_BASE_URL = process.env.FEISHU_BASE_URL || "https://open.feishu.cn";

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || (MOCK_MODE ? "demo1234" : "");
const SESSION_SECRET =
  process.env.SESSION_SECRET || (MOCK_MODE ? "mock-session-secret-change-before-production" : "");
const SESSION_TTL_SECONDS = Number(process.env.SESSION_TTL_SECONDS || 8 * 60 * 60);

const FIELD_NAMES = {
  date: process.env.FEISHU_FIELD_DATE || "日期",
  checkinTime: process.env.FEISHU_FIELD_CHECKIN_TIME || "签到时间",
  studentId: process.env.FEISHU_FIELD_STUDENT_ID || "学号",
  name: process.env.FEISHU_FIELD_NAME || "姓名",
  latitude: process.env.FEISHU_FIELD_LATITUDE || "纬度",
  longitude: process.env.FEISHU_FIELD_LONGITUDE || "经度",
  accuracy: process.env.FEISHU_FIELD_ACCURACY || "定位精度米",
  distance: process.env.FEISHU_FIELD_DISTANCE || "距中心米",
  status: process.env.FEISHU_FIELD_STATUS || "状态",
  note: process.env.FEISHU_FIELD_NOTE || "备注",
  device: process.env.FEISHU_FIELD_DEVICE || "设备信息",
};

if (!Number.isFinite(CENTER_LAT) || CENTER_LAT < -90 || CENTER_LAT > 90) {
  throw new Error("CENTER_LAT 必须是 -90 到 90 之间的数字");
}
if (!Number.isFinite(CENTER_LNG) || CENTER_LNG < -180 || CENTER_LNG > 180) {
  throw new Error("CENTER_LNG 必须是 -180 到 180 之间的数字");
}
if (!Number.isFinite(ALLOWED_RADIUS_METERS) || ALLOWED_RADIUS_METERS <= 0) {
  throw new Error("ALLOWED_RADIUS_METERS 必须大于 0");
}
if (!/^\d{2}:\d{2}$/.test(CHECKIN_START) || !/^\d{2}:\d{2}$/.test(CHECKIN_END)) {
  throw new Error("CHECKIN_START 和 CHECKIN_END 必须使用 HH:mm 格式");
}
if (CHECKIN_START >= CHECKIN_END) {
  throw new Error("当前版本要求 CHECKIN_START 早于 CHECKIN_END，不支持跨午夜签到");
}
if (!ADMIN_PASSWORD) {
  throw new Error("请设置 ADMIN_PASSWORD");
}
if (!SESSION_SECRET || SESSION_SECRET.length < 16) {
  throw new Error("请设置至少 16 个字符的 SESSION_SECRET");
}
if (
  !MOCK_MODE &&
  (!FEISHU_APP_ID || !FEISHU_APP_SECRET || !FEISHU_APP_TOKEN || !FEISHU_TABLE_ID)
) {
  throw new Error(
    "非 mock 模式必须配置 FEISHU_APP_ID、FEISHU_APP_SECRET、FEISHU_APP_TOKEN、FEISHU_TABLE_ID"
  );
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const mockRecords = [];
let tenantTokenCache = { token: "", expiresAt: 0 };
const rateBuckets = new Map();
const checkinLocks = new Set();

function setSecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader(
    "Permissions-Policy",
    "geolocation=(self), camera=(), microphone=()"
  );
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self' blob:",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; ")
  );
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function getClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return req.socket.remoteAddress || "unknown";
}

function checkRateLimit(key, limit, windowMs) {
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    throw new HttpError(429, "RATE_LIMITED", "请求太频繁，请稍后再试");
  }
}

async function readJsonBody(req) {
  const maxBytes = 100 * 1024;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new HttpError(413, "BODY_TOO_LARGE", "请求内容过大");
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "INVALID_JSON", "请求格式不正确");
  }
}

function shanghaiNow(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = {};
  for (const part of parts) {
    if (part.type !== "literal") values[part.type] = part.value;
  }
  const day = `${values.year}-${values.month}-${values.day}`;
  const time = `${values.hour}:${values.minute}:${values.second}`;
  const minute = `${values.hour}:${values.minute}`;
  return {
    date: day,
    time,
    minute,
    isOpen: minute >= CHECKIN_START && minute <= CHECKIN_END,
  };
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const earthRadius = 6371000;
  const toRad = (value) => (value * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return 2 * earthRadius * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function publicConfig() {
  const now = shanghaiNow();
  return {
    center: {
      latitude: CENTER_LAT,
      longitude: CENTER_LNG,
      radiusMeters: ALLOWED_RADIUS_METERS,
    },
    time: {
      timeZone: TIME_ZONE,
      start: CHECKIN_START,
      end: CHECKIN_END,
      now: now.time,
      today: now.date,
      isOpen: now.isOpen,
    },
    allowManual: ALLOW_MANUAL,
    maxGpsAccuracyMeters: MAX_GPS_ACCURACY_METERS,
    serverEpochMs: Date.now(),
    mockMode: MOCK_MODE,
  };
}

function fieldText(value) {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (item && typeof item === "object") {
          return fieldText(item.text ?? item.name ?? "");
        }
        return fieldText(item);
      })
      .join("");
  }
  if (typeof value === "object") {
    return fieldText(value.text ?? value.name ?? value.link ?? "");
  }
  return String(value);
}

function normalizeRecord(item) {
  const fields = item.fields || {};
  return {
    recordId: item.record_id || item.recordId || "",
    date: fieldText(fields[FIELD_NAMES.date]),
    checkinTime: fieldText(fields[FIELD_NAMES.checkinTime]),
    studentId: fieldText(fields[FIELD_NAMES.studentId]),
    name: fieldText(fields[FIELD_NAMES.name]),
    latitude: fieldText(fields[FIELD_NAMES.latitude]),
    longitude: fieldText(fields[FIELD_NAMES.longitude]),
    accuracy: fieldText(fields[FIELD_NAMES.accuracy]),
    distance: fieldText(fields[FIELD_NAMES.distance]),
    status: fieldText(fields[FIELD_NAMES.status]),
    note: fieldText(fields[FIELD_NAMES.note]),
    device: fieldText(fields[FIELD_NAMES.device]),
  };
}

async function getTenantAccessToken() {
  if (tenantTokenCache.token && tenantTokenCache.expiresAt > Date.now() + 60000) {
    return tenantTokenCache.token;
  }
  const response = await fetch(
    `${FEISHU_BASE_URL}/open-apis/auth/v3/tenant_access_token/internal`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        app_id: FEISHU_APP_ID,
        app_secret: FEISHU_APP_SECRET,
      }),
    }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.code !== 0 || !payload.tenant_access_token) {
    console.error("飞书 tenant_access_token 获取失败:", payload.code, payload.msg);
    throw new HttpError(502, "FEISHU_AUTH_FAILED", "飞书授权失败，请检查应用凭证和权限");
  }
  tenantTokenCache = {
    token: payload.tenant_access_token,
    expiresAt: Date.now() + Number(payload.expire || 7200) * 1000,
  };
  return tenantTokenCache.token;
}

async function feishuRequest(pathname, options = {}) {
  const token = await getTenantAccessToken();
  const response = await fetch(`${FEISHU_BASE_URL}${pathname}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.code !== 0) {
    console.error("飞书接口错误:", pathname, response.status, payload.code, payload.msg);
    throw new HttpError(502, "FEISHU_API_FAILED", "读取或写入飞书表格失败");
  }
  return payload.data || {};
}

async function listAllRecords() {
  if (MOCK_MODE) return mockRecords.map((record) => ({ ...record }));

  const app = encodeURIComponent(FEISHU_APP_TOKEN);
  const table = encodeURIComponent(FEISHU_TABLE_ID);
  const items = [];
  let pageToken = "";
  do {
    const query = new URLSearchParams({ page_size: "500" });
    if (pageToken) query.set("page_token", pageToken);
    const data = await feishuRequest(
      `/open-apis/bitable/v1/apps/${app}/tables/${table}/records?${query}`
    );
    items.push(...(data.items || []));
    pageToken = data.has_more ? data.page_token || "" : "";
  } while (pageToken);
  return items.map(normalizeRecord);
}

async function createRecord(record) {
  if (MOCK_MODE) {
    const saved = {
      ...record,
      recordId: crypto.randomUUID(),
    };
    mockRecords.push(saved);
    return saved.recordId;
  }

  const app = encodeURIComponent(FEISHU_APP_TOKEN);
  const table = encodeURIComponent(FEISHU_TABLE_ID);
  const data = await feishuRequest(
    `/open-apis/bitable/v1/apps/${app}/tables/${table}/records`,
    {
      method: "POST",
      body: JSON.stringify({
        fields: {
          [FIELD_NAMES.date]: record.date,
          [FIELD_NAMES.checkinTime]: record.checkinTime,
          [FIELD_NAMES.studentId]: record.studentId,
          [FIELD_NAMES.name]: record.name,
          [FIELD_NAMES.latitude]: record.latitude,
          [FIELD_NAMES.longitude]: record.longitude,
          [FIELD_NAMES.accuracy]: record.accuracy,
          [FIELD_NAMES.distance]: record.distance,
          [FIELD_NAMES.status]: record.status,
          [FIELD_NAMES.note]: record.note,
          [FIELD_NAMES.device]: record.device,
        },
      }),
    }
  );
  return data.record?.record_id || "";
}

function sameStudentId(left, right) {
  return String(left || "").trim().toLowerCase() === String(right || "").trim().toLowerCase();
}

function cleanText(value, maxLength) {
  return String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, maxLength);
}

function hashPassword(value) {
  return crypto.createHash("sha256").update(String(value)).digest();
}

function safePasswordEqual(input, expected) {
  const left = hashPassword(input);
  const right = hashPassword(expected);
  return crypto.timingSafeEqual(left, right);
}

function sign(value) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(value).digest("base64url");
}

function createAdminToken() {
  const payload = Buffer.from(
    JSON.stringify({ exp: Date.now() + SESSION_TTL_SECONDS * 1000 }),
    "utf8"
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function verifyAdminToken(token) {
  if (!token || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const expected = sign(parts[0]);
  const left = Buffer.from(parts[1]);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    return Number(payload.exp) > Date.now();
  } catch {
    return false;
  }
}

function requireAdmin(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!verifyAdminToken(token)) {
    throw new HttpError(401, "UNAUTHORIZED", "管理员登录已过期，请重新登录");
  }
}

async function handleCheckin(req, res) {
  checkRateLimit(`checkin:${getClientIp(req)}`, 20, 10 * 60 * 1000);
  const body = await readJsonBody(req);
  const studentId = cleanText(body.studentId, 40);
  const name = cleanText(body.name, 40);
  const note = cleanText(body.note, 300);
  const manual = Boolean(body.manual);
  const hasLatitude =
    body.latitude !== null && body.latitude !== undefined && body.latitude !== "";
  const hasLongitude =
    body.longitude !== null && body.longitude !== undefined && body.longitude !== "";
  const hasAccuracy =
    body.accuracy !== null && body.accuracy !== undefined && body.accuracy !== "";
  const latitude = hasLatitude ? Number(body.latitude) : Number.NaN;
  const longitude = hasLongitude ? Number(body.longitude) : Number.NaN;
  const accuracy = hasAccuracy ? Number(body.accuracy) : Number.NaN;

  if (studentId.length < 3 || !name || name.length < 2) {
    throw new HttpError(400, "INVALID_IDENTITY", "请填写正确的学号和姓名");
  }

  const now = shanghaiNow();
  if (!now.isOpen) {
    throw new HttpError(
      403,
      "OUTSIDE_CHECKIN_TIME",
      `当前不在签到时段（${CHECKIN_START}-${CHECKIN_END}）`
    );
  }

  if (manual && !ALLOW_MANUAL) {
    throw new HttpError(403, "MANUAL_DISABLED", "当前未开放手动报备");
  }

  let distance = null;
  let status = "正常";
  const locationValid =
    Number.isFinite(latitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    Number.isFinite(longitude) &&
    longitude >= -180 &&
    longitude <= 180;
  if (locationValid) {
    distance = haversineMeters(CENTER_LAT, CENTER_LNG, latitude, longitude);
  }

  if (manual) {
    if (!note) {
      throw new HttpError(400, "MANUAL_NOTE_REQUIRED", "手动报备必须填写说明");
    }
    status = "手动报备";
  } else {
    if (!locationValid) {
      throw new HttpError(400, "LOCATION_REQUIRED", "没有有效定位，请重新定位或手动报备");
    }
    if (distance > ALLOWED_RADIUS_METERS) {
      throw new HttpError(
        403,
        "OUTSIDE_RADIUS",
        `当前位置距签到中心约 ${Math.round(distance)} 米，超过允许范围`
      );
    }
  }

  const lockKey = `${now.date}:${studentId.toLowerCase()}`;
  if (checkinLocks.has(lockKey)) {
    throw new HttpError(429, "CHECKIN_IN_PROGRESS", "正在处理这条签到，请勿重复提交");
  }
  checkinLocks.add(lockKey);

  try {
    const records = await listAllRecords();
    const duplicate = records.some(
      (record) => record.date === now.date && sameStudentId(record.studentId, studentId)
    );
    if (duplicate) {
      throw new HttpError(409, "ALREADY_CHECKED_IN", "这个学号今天已经签到过了");
    }

    const record = {
      date: now.date,
      checkinTime: now.time,
      studentId,
      name,
      latitude: Number.isFinite(latitude) ? latitude.toFixed(6) : "",
      longitude: Number.isFinite(longitude) ? longitude.toFixed(6) : "",
      accuracy: Number.isFinite(accuracy) ? String(Math.round(accuracy)) : "",
      distance: distance === null ? "" : String(Math.round(distance)),
      status,
      note,
      device: cleanText(req.headers["user-agent"], 220),
    };
    const recordId = await createRecord(record);
    sendJson(res, 201, {
      ok: true,
      message: manual ? "手动报备已提交" : "签到成功",
      record: { ...record, recordId },
    });
  } finally {
    checkinLocks.delete(lockKey);
  }
}

async function handleAdminLogin(req, res) {
  const ip = getClientIp(req);
  checkRateLimit(`admin-login:${ip}`, 10, 10 * 60 * 1000);
  const body = await readJsonBody(req);
  if (!safePasswordEqual(body.password || "", ADMIN_PASSWORD)) {
    throw new HttpError(401, "WRONG_PASSWORD", "管理员密码不正确");
  }
  sendJson(res, 200, {
    ok: true,
    token: createAdminToken(),
    expiresIn: SESSION_TTL_SECONDS,
  });
}

async function handleAdminRecords(req, res, url) {
  requireAdmin(req);
  const date = (url.searchParams.get("date") || "").trim();
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new HttpError(400, "INVALID_DATE", "日期格式必须是 YYYY-MM-DD");
  }
  const records = await listAllRecords();
  const filtered = records
    .filter((record) => !date || record.date === date)
    .sort((a, b) =>
      `${b.date} ${b.checkinTime}`.localeCompare(`${a.date} ${a.checkinTime}`)
    );
  sendJson(res, 200, {
    ok: true,
    date: date || "",
    count: filtered.length,
    normal: filtered.filter((record) => record.status === "正常").length,
    manual: filtered.filter((record) => record.status === "手动报备").length,
    records: filtered,
  });
}

function contentType(file) {
  const ext = path.extname(file).toLowerCase();
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".ico": "image/x-icon",
    }[ext] || "application/octet-stream"
  );
}

async function serveStatic(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    throw new HttpError(405, "METHOD_NOT_ALLOWED", "不支持的请求方法");
  }
  let relative = decodeURIComponent(url.pathname);
  if (relative === "/") relative = "/index.html";
  if (relative === "/admin" || relative === "/admin/") relative = "/admin.html";
  const file = path.resolve(PUBLIC_DIR, `.${relative}`);
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
    throw new HttpError(404, "NOT_FOUND", "页面不存在");
  }
  if (path.basename(file).startsWith(".")) {
    throw new HttpError(404, "NOT_FOUND", "页面不存在");
  }

  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    throw new HttpError(404, "NOT_FOUND", "页面不存在");
  }
  if (!stat.isFile()) throw new HttpError(404, "NOT_FOUND", "页面不存在");

  const isHtml = file.endsWith(".html");
  res.setHeader("Content-Type", contentType(file));
  res.setHeader(
    "Cache-Control",
    isHtml ? "no-store" : "public, max-age=300, must-revalidate"
  );
  res.setHeader("Content-Length", stat.size);
  if (req.method === "HEAD") {
    res.writeHead(200);
    res.end();
    return;
  }
  res.writeHead(200);
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  setSecurityHeaders(res);
  try {
    const requestUrl = String(req.url || "/").startsWith("/.netlify/functions/api")
      ? String(req.url).replace("/.netlify/functions/api", "/api")
      : req.url;
    const url = new URL(requestUrl, `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && url.pathname === "/api/config") {
      return sendJson(res, 200, publicConfig());
    }
    if (req.method === "POST" && url.pathname === "/api/checkin") {
      return await handleCheckin(req, res);
    }
    if (req.method === "POST" && url.pathname === "/api/admin/login") {
      return await handleAdminLogin(req, res);
    }
    if (req.method === "GET" && url.pathname === "/api/admin/records") {
      return await handleAdminRecords(req, res, url);
    }
    return await serveStatic(req, res, url);
  } catch (error) {
    if (!(error instanceof HttpError)) {
      console.error("服务器错误:", error);
    }
    if (!res.headersSent) {
      sendJson(
        res,
        error instanceof HttpError ? error.status : 500,
        {
          ok: false,
          code: error instanceof HttpError ? error.code : "INTERNAL_ERROR",
          message:
            error instanceof HttpError ? error.message : "服务器暂时出错，请稍后再试",
        }
      );
    } else {
      res.end();
    }
  }
});

server.on("clientError", (_error, socket) => {
  socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`签到系统已启动: http://localhost:${PORT}`);
    console.log(`管理员页面: http://localhost:${PORT}/admin.html`);
    console.log(`模式: ${MOCK_MODE ? "mock 本地演示" : "飞书多维表格"}`);
    if (MOCK_MODE) {
      console.log(`mock 管理员密码: ${ADMIN_PASSWORD}`);
      console.log("mock 数据只保存在内存中，服务重启后会清空。");
    }
  });
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

module.exports = { server };
