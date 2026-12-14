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

const storage = require("./storage");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const TIME_ZONE = process.env.TIME_ZONE || "Asia/Shanghai";
const PUBLIC_DIR = path.join(__dirname, "public");
const MOCK_MODE = storage.MOCK_MODE;
const MAX_GPS_ACCURACY_METERS = Number(process.env.MAX_GPS_ACCURACY_METERS || 200);
const ALLOW_MANUAL = String(process.env.ALLOW_MANUAL || "true").toLowerCase() === "true";

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || (MOCK_MODE ? "demo1234" : "");
const SESSION_SECRET =
  process.env.SESSION_SECRET || (MOCK_MODE ? "mock-session-secret-change-before-production" : "");
const SESSION_TTL_SECONDS = Number(process.env.SESSION_TTL_SECONDS || 8 * 60 * 60);

if (!ADMIN_PASSWORD) throw new Error("请设置 ADMIN_PASSWORD");
if (!SESSION_SECRET || SESSION_SECRET.length < 16) {
  throw new Error("请设置至少 16 个字符的 SESSION_SECRET");
}
if (
  !MOCK_MODE &&
  (!process.env.FEISHU_APP_ID ||
    !process.env.FEISHU_APP_SECRET ||
    !process.env.FEISHU_APP_TOKEN ||
    !process.env.FEISHU_TABLE_ID ||
    !process.env.FEISHU_TASK_TABLE_ID)
) {
  throw new Error(
    "非 mock 模式必须配置飞书 App 凭证、签到记录表 ID、任务表 ID"
  );
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const rateBuckets = new Map();

function setSecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "geolocation=(self), camera=(), microphone=()");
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

function zonedNow(date = new Date()) {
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
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour}:${values.minute}:${values.second}`,
    minute: `${values.hour}:${values.minute}`,
    localMinute: `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`,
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

function taskState(task, localMinute) {
  if (localMinute < task.startAt) return "not_started";
  if (localMinute > task.endAt) return "ended";
  return "open";
}

function publicTask(task, now) {
  const state = taskState(task, now.localMinute);
  return {
    id: task.id,
    name: task.name,
    startAt: task.startAt,
    endAt: task.endAt,
    center: {
      latitude: task.latitude,
      longitude: task.longitude,
      radiusMeters: task.radiusMeters,
    },
    state,
    isOpen: state === "open",
    createdAt: task.createdAt,
  };
}

function adminTask(task, recordCount) {
  return {
    id: task.id,
    name: task.name,
    startAt: task.startAt,
    endAt: task.endAt,
    latitude: task.latitude,
    longitude: task.longitude,
    radiusMeters: task.radiusMeters,
    createdAt: task.createdAt,
    recordCount,
  };
}

async function publicConfig() {
  const now = zonedNow();
  const tasks = await storage.listTasks();
  return {
    tasks: tasks.map((task) => publicTask(task, now)),
    time: {
      timeZone: TIME_ZONE,
      now: now.time,
      today: now.date,
    },
    allowManual: ALLOW_MANUAL,
    maxGpsAccuracyMeters: MAX_GPS_ACCURACY_METERS,
    serverEpochMs: Date.now(),
    mockMode: MOCK_MODE,
    storageMode: MOCK_MODE
      ? storage.blobAvailable()
        ? "netlify-blobs"
        : "memory"
      : "feishu",
  };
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
  return crypto.timingSafeEqual(hashPassword(input), hashPassword(expected));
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

function validateTaskInput(body) {
  const name = cleanText(body.name, 50);
  const startAt = cleanText(body.startAt, 16);
  const endAt = cleanText(body.endAt, 16);
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  const radiusMeters = Number(body.radiusMeters);
  if (name.length < 1) throw new HttpError(400, "INVALID_TASK_NAME", "请填写签到任务名称");
  const dateTimePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
  if (
    !dateTimePattern.test(startAt) ||
    !dateTimePattern.test(endAt) ||
    startAt >= endAt
  ) {
    throw new HttpError(
      400,
      "INVALID_TIME_RANGE",
      "签到起止时间格式不正确，且结束时间必须晚于开始时间"
    );
  }
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw new HttpError(400, "INVALID_LATITUDE", "中心纬度必须在 -90 到 90 之间");
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new HttpError(400, "INVALID_LONGITUDE", "中心经度必须在 -180 到 180 之间");
  }
  if (latitude === 0 && longitude === 0) {
    throw new HttpError(
      400,
      "INVALID_CENTER",
      "中心坐标不能是 0,0，请填写实际签到地点的经纬度"
    );
  }
  if (!Number.isFinite(radiusMeters) || radiusMeters < 1 || radiusMeters > 5000) {
    throw new HttpError(400, "INVALID_RADIUS", "允许半径必须在 1 到 5000 米之间");
  }
  return { name, startAt, endAt, latitude, longitude, radiusMeters };
}

async function handleCheckin(req, res) {
  checkRateLimit(`checkin:${getClientIp(req)}`, 30, 10 * 60 * 1000);
  const body = await readJsonBody(req);
  const taskId = cleanText(body.taskId, 80);
  const studentId = cleanText(body.studentId, 40);
  const name = cleanText(body.name, 40);
  const note = cleanText(body.note, 300);
  const manual = Boolean(body.manual);

  if (!taskId) throw new HttpError(400, "TASK_REQUIRED", "请选择一个签到任务");
  if (studentId.length < 3 || name.length < 2) {
    throw new HttpError(400, "INVALID_IDENTITY", "请填写正确的学号和姓名");
  }

  const task = await storage.getTask(taskId);
  if (!task) throw new HttpError(404, "TASK_NOT_FOUND", "这个签到任务不存在");

  const now = zonedNow();
  const currentTaskState = taskState(task, now.localMinute);
  if (currentTaskState === "not_started") {
    throw new HttpError(
      403,
      "TASK_NOT_STARTED",
      "签到时间未开放，请到任务开始时间后再签到"
    );
  }
  if (currentTaskState === "ended") {
    throw new HttpError(
      403,
      "TASK_ENDED",
      "该签到任务已经到期结束，不能再提交签到"
    );
  }
  if (manual && !ALLOW_MANUAL) {
    throw new HttpError(403, "MANUAL_DISABLED", "当前未开放手动报备");
  }

  const hasLatitude =
    body.latitude !== null && body.latitude !== undefined && body.latitude !== "";
  const hasLongitude =
    body.longitude !== null && body.longitude !== undefined && body.longitude !== "";
  const hasAccuracy =
    body.accuracy !== null && body.accuracy !== undefined && body.accuracy !== "";
  const latitude = hasLatitude ? Number(body.latitude) : Number.NaN;
  const longitude = hasLongitude ? Number(body.longitude) : Number.NaN;
  const accuracy = hasAccuracy ? Number(body.accuracy) : Number.NaN;
  const locationValid =
    Number.isFinite(latitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    Number.isFinite(longitude) &&
    longitude >= -180 &&
    longitude <= 180;
  let distance = locationValid
    ? haversineMeters(task.latitude, task.longitude, latitude, longitude)
    : null;
  let status = "正常";

  if (manual) {
    if (!note) throw new HttpError(400, "MANUAL_NOTE_REQUIRED", "手动报备必须填写说明");
    status = "手动报备";
  } else {
    if (!locationValid) {
      throw new HttpError(400, "LOCATION_REQUIRED", "定位获取失败，请重试或手动报备");
    }
    if (distance > task.radiusMeters) {
      throw new HttpError(
        403,
        "OUTSIDE_RADIUS",
        `位置不符：距任务中心约 ${Math.round(distance)} 米，范围是 ${task.radiusMeters} 米`
      );
    }
  }

  const claimed = await storage.claimCheckin(task.id, studentId);
  if (!claimed) {
    throw new HttpError(409, "ALREADY_CHECKED_IN", "这个学号在该任务中已经签到过了");
  }

  try {
    if (await storage.hasCheckedIn(task.id, studentId)) {
      throw new HttpError(409, "ALREADY_CHECKED_IN", "这个学号在该任务中已经签到过了");
    }
    const recordId = await storage.createCheckin({
      taskId: task.id,
      taskName: task.name,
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
    });
    sendJson(res, 201, {
      ok: true,
      message: manual ? "手动报备已提交" : "签到成功",
      record: { ...recordId, taskId: task.id, taskName: task.name },
    });
  } catch (error) {
    await storage.releaseClaim(task.id, studentId);
    if (error.status === 409) {
      throw new HttpError(409, "ALREADY_CHECKED_IN", "这个学号在该任务中已经签到过了");
    }
    throw error;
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

async function handleAdminTasks(req, res) {
  requireAdmin(req);
  if (req.method === "GET") {
    const tasks = await storage.listTasks();
    const withCounts = [];
    for (const task of tasks) {
      const records = await storage.listRecords(task.id);
      withCounts.push(adminTask(task, records.length));
    }
    return sendJson(res, 200, { ok: true, tasks: withCounts });
  }
  if (req.method === "DELETE") {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const taskId = (url.searchParams.get("taskId") || "").trim();
    if (!taskId) throw new HttpError(400, "TASK_REQUIRED", "请选择要删除的签到任务");
    const deleted = await storage.deleteTask(taskId);
    if (!deleted) throw new HttpError(404, "TASK_NOT_FOUND", "签到任务不存在");
    return sendJson(res, 200, {
      ok: true,
      message: "签到任务及其全部签到记录已删除",
    });
  }
  const body = await readJsonBody(req);
  const input = validateTaskInput(body);
  const task = await storage.createTask(input);
  return sendJson(res, 201, {
    ok: true,
    message: "签到任务创建成功",
    task: adminTask(task, 0),
  });
}

async function handleAdminRecords(req, res, url) {
  requireAdmin(req);
  const taskId = (url.searchParams.get("taskId") || "").trim();
  const date = (url.searchParams.get("date") || "").trim();
  if (!taskId) throw new HttpError(400, "TASK_REQUIRED", "请先选择签到任务");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new HttpError(400, "INVALID_DATE", "日期格式必须是 YYYY-MM-DD");
  }
  const task = await storage.getTask(taskId);
  if (!task) throw new HttpError(404, "TASK_NOT_FOUND", "签到任务不存在");
  const records = (await storage.listRecords(taskId)).filter(
    (record) => !date || record.date === date
  );
  sendJson(res, 200, {
    ok: true,
    task: adminTask(task, records.length),
    date: date || "",
    count: records.length,
    normal: records.filter((record) => record.status === "正常").length,
    manual: records.filter((record) => record.status === "手动报备").length,
    records,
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
  res.setHeader("Content-Type", contentType(file));
  res.setHeader(
    "Cache-Control",
    file.endsWith(".html") ? "no-store" : "public, max-age=300, must-revalidate"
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
    const rawUrl = String(req.url || "/");
    const requestUrl = rawUrl.startsWith("/.netlify/functions/api")
      ? rawUrl.replace("/.netlify/functions/api", "/api")
      : rawUrl;
    const url = new URL(requestUrl, `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && url.pathname === "/api/config") {
      return sendJson(res, 200, await publicConfig());
    }
    if (req.method === "POST" && url.pathname === "/api/checkin") {
      return await handleCheckin(req, res);
    }
    if (req.method === "POST" && url.pathname === "/api/admin/login") {
      return await handleAdminLogin(req, res);
    }
    if (
      (req.method === "GET" ||
        req.method === "POST" ||
        req.method === "DELETE") &&
      url.pathname === "/api/admin/tasks"
    ) {
      return await handleAdminTasks(req, res);
    }
    if (req.method === "GET" && url.pathname === "/api/admin/records") {
      return await handleAdminRecords(req, res, url);
    }
    return await serveStatic(req, res, url);
  } catch (error) {
    let status = error.status || 500;
    let code = error.code || "INTERNAL_ERROR";
    let message = status ? error.message : "服务器暂时出错，请稍后再试";
    if (
      status === 401 &&
      code !== "UNAUTHORIZED" &&
      code !== "WRONG_PASSWORD"
    ) {
      console.error("存储服务认证错误:", error.message);
      status = 502;
      code = "STORAGE_UNAVAILABLE";
      message = "签到存储服务暂时不可用，请稍后再试";
    } else if (!error.status) {
      console.error("服务器错误:", error);
    }
    if (!res.headersSent) {
      sendJson(res, status, {
        ok: false,
        code,
        message,
      });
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
      console.log("直接运行时 mock 数据只保存在内存中。");
    }
  });
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

module.exports = { server };
