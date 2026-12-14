"use strict";

const crypto = require("node:crypto");

const MOCK_MODE = String(process.env.MOCK_MODE || "false").toLowerCase() === "true";

const FEISHU_APP_ID = process.env.FEISHU_APP_ID || "";
const FEISHU_APP_SECRET = process.env.FEISHU_APP_SECRET || "";
const FEISHU_APP_TOKEN = process.env.FEISHU_APP_TOKEN || "";
const FEISHU_TABLE_ID = process.env.FEISHU_TABLE_ID || "";
const FEISHU_TASK_TABLE_ID = process.env.FEISHU_TASK_TABLE_ID || "";
const FEISHU_BASE_URL = process.env.FEISHU_BASE_URL || "https://open.feishu.cn";

const RECORD_FIELDS = {
  taskId: process.env.FEISHU_FIELD_TASK_ID || "任务ID",
  taskName: process.env.FEISHU_FIELD_TASK_NAME || "任务名称",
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

const TASK_FIELDS = {
  id: process.env.FEISHU_TASK_FIELD_ID || "任务ID",
  name: process.env.FEISHU_TASK_FIELD_NAME || "任务名称",
  startTime: process.env.FEISHU_TASK_FIELD_START || "开始时间",
  endTime: process.env.FEISHU_TASK_FIELD_END || "结束时间",
  latitude: process.env.FEISHU_TASK_FIELD_LATITUDE || "中心纬度",
  longitude: process.env.FEISHU_TASK_FIELD_LONGITUDE || "中心经度",
  radius: process.env.FEISHU_TASK_FIELD_RADIUS || "允许半径米",
  createdAt: process.env.FEISHU_TASK_FIELD_CREATED_AT || "创建时间",
};

const memory = {
  tasks: [],
  records: [],
  claims: new Set(),
};

let tenantTokenCache = { token: "", expiresAt: 0 };
let blobStore;
let blobStoreChecked = false;

function resetBlobContext() {
  blobStore = undefined;
  blobStoreChecked = false;
}

function storageError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function getBlobStore() {
  if (!MOCK_MODE) return null;
  if (blobStoreChecked) return blobStore;
  blobStoreChecked = true;
  const configured =
    globalThis.netlifyBlobsContext ||
    process.env.NETLIFY_BLOBS_CONTEXT ||
    process.env.NETLIFY === "true";
  if (!configured) {
    blobStore = null;
    return blobStore;
  }
  try {
    const { getStore } = require("@netlify/blobs");
    blobStore = getStore({
      name: process.env.BLOB_STORE_NAME || "campus-checkin-data",
    });
  } catch (error) {
    console.warn("Netlify Blobs 不可用，退回本进程内存存储:", error.message);
    blobStore = null;
  }
  return blobStore;
}

function blobAvailable() {
  return Boolean(getBlobStore());
}

function studentKey(studentId) {
  return encodeURIComponent(String(studentId).trim().toLowerCase());
}

function recordKey(taskId, studentId) {
  return `record/${taskId}/${studentKey(studentId)}`;
}

function claimKey(taskId, studentId) {
  return `${taskId}:${String(studentId).trim().toLowerCase()}`;
}

function generateTaskId() {
  return `task_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

function cleanTask(task) {
  let startAt = String(task.startAt || "");
  let endAt = String(task.endAt || "");
  if ((!startAt || !endAt) && task.startTime && task.endTime && task.createdAt) {
    const created = new Date(task.createdAt);
    if (!Number.isNaN(created.getTime())) {
      const day = new Intl.DateTimeFormat("en-CA", {
        timeZone: process.env.TIME_ZONE || "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(created);
      startAt = `${day}T${String(task.startTime)}`;
      endAt = `${day}T${String(task.endTime)}`;
    }
  }
  return {
    id: String(task.id || ""),
    name: String(task.name || ""),
    startAt,
    endAt,
    latitude: Number(task.latitude),
    longitude: Number(task.longitude),
    radiusMeters: Number(task.radiusMeters),
    createdAt: String(task.createdAt || ""),
    storageRecordId: String(task.storageRecordId || ""),
  };
}

function fieldText(value) {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) {
    return value
      .map((item) =>
        item && typeof item === "object"
          ? fieldText(item.text ?? item.name ?? "")
          : fieldText(item)
      )
      .join("");
  }
  if (typeof value === "object") {
    return fieldText(value.text ?? value.name ?? value.link ?? "");
  }
  return String(value);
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
      signal: AbortSignal.timeout(15000),
    }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.code !== 0 || !payload.tenant_access_token) {
    console.error("飞书 tenant_access_token 获取失败:", payload.code, payload.msg);
    throw storageError(502, "FEISHU_AUTH_FAILED", "飞书授权失败，请检查应用凭证和权限");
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
    signal: AbortSignal.timeout(15000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.code !== 0) {
    console.error("飞书接口错误:", pathname, response.status, payload.code, payload.msg);
    throw storageError(502, "FEISHU_API_FAILED", "读取或写入飞书表格失败");
  }
  return payload.data || {};
}

async function listFeishuRecords(tableId) {
  const app = encodeURIComponent(FEISHU_APP_TOKEN);
  const table = encodeURIComponent(tableId);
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
  return items;
}

async function createFeishuRecord(tableId, fields) {
  const app = encodeURIComponent(FEISHU_APP_TOKEN);
  const table = encodeURIComponent(tableId);
  const data = await feishuRequest(
    `/open-apis/bitable/v1/apps/${app}/tables/${table}/records`,
    {
      method: "POST",
      body: JSON.stringify({ fields }),
    }
  );
  return data.record?.record_id || "";
}

async function deleteFeishuRecord(tableId, recordId) {
  const app = encodeURIComponent(FEISHU_APP_TOKEN);
  const table = encodeURIComponent(tableId);
  const record = encodeURIComponent(recordId);
  await feishuRequest(
    `/open-apis/bitable/v1/apps/${app}/tables/${table}/records/${record}`,
    { method: "DELETE" }
  );
}

function normalizeFeishuTask(item) {
  const fields = item.fields || {};
  return cleanTask({
    id: fieldText(fields[TASK_FIELDS.id]),
    name: fieldText(fields[TASK_FIELDS.name]),
    startAt: fieldText(fields[TASK_FIELDS.startTime]),
    endAt: fieldText(fields[TASK_FIELDS.endTime]),
    latitude: fieldText(fields[TASK_FIELDS.latitude]),
    longitude: fieldText(fields[TASK_FIELDS.longitude]),
    radiusMeters: fieldText(fields[TASK_FIELDS.radius]),
    createdAt: fieldText(fields[TASK_FIELDS.createdAt]),
    storageRecordId: item.record_id || "",
  });
}

function normalizeFeishuRecord(item, fallbackTaskName = "") {
  const fields = item.fields || {};
  return {
    recordId: item.record_id || "",
    taskId: fieldText(fields[RECORD_FIELDS.taskId]),
    taskName: fieldText(fields[RECORD_FIELDS.taskName]) || fallbackTaskName,
    date: fieldText(fields[RECORD_FIELDS.date]),
    checkinTime: fieldText(fields[RECORD_FIELDS.checkinTime]),
    studentId: fieldText(fields[RECORD_FIELDS.studentId]),
    name: fieldText(fields[RECORD_FIELDS.name]),
    latitude: fieldText(fields[RECORD_FIELDS.latitude]),
    longitude: fieldText(fields[RECORD_FIELDS.longitude]),
    accuracy: fieldText(fields[RECORD_FIELDS.accuracy]),
    distance: fieldText(fields[RECORD_FIELDS.distance]),
    status: fieldText(fields[RECORD_FIELDS.status]),
    note: fieldText(fields[RECORD_FIELDS.note]),
    device: fieldText(fields[RECORD_FIELDS.device]),
  };
}

async function listTasks() {
  let tasks;
  const store = getBlobStore();
  if (store) {
    const result = await store.list({ prefix: "task/" });
    tasks = [];
    for (const blob of result.blobs || []) {
      const task = await store.get(blob.key, { type: "json" });
      if (task) tasks.push(cleanTask(task));
    }
  } else if (MOCK_MODE) {
    tasks = memory.tasks.map((task) => ({ ...task }));
  } else {
    tasks = (await listFeishuRecords(FEISHU_TASK_TABLE_ID)).map(normalizeFeishuTask);
  }
  return tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function getTask(taskId) {
  const tasks = await listTasks();
  return tasks.find((task) => task.id === taskId) || null;
}

async function createTask(input) {
  const task = cleanTask({
    ...input,
    id: generateTaskId(),
    createdAt: new Date().toISOString(),
  });
  const store = getBlobStore();
  if (store) {
    await store.setJSON(`task/${task.id}`, task, { onlyIfNew: true });
  } else if (MOCK_MODE) {
    memory.tasks.push(task);
  } else {
    await createFeishuRecord(FEISHU_TASK_TABLE_ID, {
      [TASK_FIELDS.id]: task.id,
      [TASK_FIELDS.name]: task.name,
      [TASK_FIELDS.startTime]: task.startAt,
      [TASK_FIELDS.endTime]: task.endAt,
      [TASK_FIELDS.latitude]: String(task.latitude),
      [TASK_FIELDS.longitude]: String(task.longitude),
      [TASK_FIELDS.radius]: String(task.radiusMeters),
      [TASK_FIELDS.createdAt]: task.createdAt,
    });
    const saved = await listTasks();
    const persisted = saved.find((item) => item.id === task.id);
    if (persisted) task.storageRecordId = persisted.storageRecordId;
  }
  return task;
}

async function deleteTask(taskId) {
  const task = await getTask(taskId);
  if (!task) return false;
  const store = getBlobStore();
  if (store) {
    const recordList = await store.list({ prefix: `record/${taskId}/` });
    for (const blob of recordList.blobs || []) {
      await store.delete(blob.key);
    }
    const claimList = await store.list({ prefix: `claim/${taskId}/` });
    for (const blob of claimList.blobs || []) {
      await store.delete(blob.key);
    }
    await store.delete(`task/${taskId}`);
    return true;
  }
  if (MOCK_MODE) {
    memory.tasks = memory.tasks.filter((item) => item.id !== taskId);
    memory.records = memory.records.filter((record) => record.taskId !== taskId);
    for (const key of [...memory.claims]) {
      if (key.startsWith(`${taskId}:`)) memory.claims.delete(key);
    }
    return true;
  }

  const records = await listFeishuRecords(FEISHU_TABLE_ID);
  for (const item of records) {
    const normalized = normalizeFeishuRecord(item);
    if (normalized.taskId === taskId && normalized.recordId) {
      await deleteFeishuRecord(FEISHU_TABLE_ID, normalized.recordId);
    }
  }
  if (task.storageRecordId) {
    await deleteFeishuRecord(FEISHU_TASK_TABLE_ID, task.storageRecordId);
  }
  return true;
}

async function listRecords(taskId) {
  let records;
  const store = getBlobStore();
  if (store) {
    const result = await store.list({ prefix: `record/${taskId}/` });
    records = [];
    for (const blob of result.blobs || []) {
      const record = await store.get(blob.key, { type: "json" });
      if (record) records.push(record);
    }
  } else if (MOCK_MODE) {
    records = memory.records
      .filter((record) => record.taskId === taskId)
      .map((record) => ({ ...record }));
  } else {
    const task = await getTask(taskId);
    records = (await listFeishuRecords(FEISHU_TABLE_ID))
      .map((item) => normalizeFeishuRecord(item, task ? task.name : ""))
      .filter((record) => record.taskId === taskId);
  }
  return records.sort((a, b) =>
    `${b.date} ${b.checkinTime}`.localeCompare(`${a.date} ${a.checkinTime}`)
  );
}

async function hasCheckedIn(taskId, studentId) {
  const normalized = String(studentId).trim().toLowerCase();
  const store = getBlobStore();
  if (store) {
    const existing = await store.get(recordKey(taskId, studentId), {
      type: "json",
    });
    return Boolean(existing);
  }
  if (MOCK_MODE) {
    return memory.records.some(
      (record) =>
        record.taskId === taskId &&
        String(record.studentId).trim().toLowerCase() === normalized
    );
  }
  return (await listRecords(taskId)).some(
    (record) => String(record.studentId).trim().toLowerCase() === normalized
  );
}

async function claimCheckin(taskId, studentId) {
  const key = claimKey(taskId, studentId);
  const store = getBlobStore();
  if (store) {
    const result = await store.setJSON(`claim/${taskId}/${studentKey(studentId)}`, {
      createdAt: new Date().toISOString(),
    }, {
      onlyIfNew: true,
    });
    return result.modified;
  }
  if (memory.claims.has(key)) return false;
  memory.claims.add(key);
  return true;
}

async function releaseClaim(taskId, studentId) {
  const key = claimKey(taskId, studentId);
  const store = getBlobStore();
  if (store) {
    await store.delete(`claim/${taskId}/${studentKey(studentId)}`);
  } else {
    memory.claims.delete(key);
  }
}

async function createCheckin(record) {
  const store = getBlobStore();
  if (store) {
    const key = recordKey(record.taskId, record.studentId);
    const result = await store.setJSON(key, record, { onlyIfNew: true });
    if (!result.modified) {
      throw storageError(409, "ALREADY_CHECKED_IN", "这个学号在该任务中已经签到过了");
    }
    return { ...record, recordId: key };
  }
  if (MOCK_MODE) {
    if (await hasCheckedIn(record.taskId, record.studentId)) {
      throw storageError(409, "ALREADY_CHECKED_IN", "这个学号在该任务中已经签到过了");
    }
    const saved = {
      ...record,
      recordId: crypto.randomUUID(),
    };
    memory.records.push(saved);
    return saved;
  }
  const recordId = await createFeishuRecord(FEISHU_TABLE_ID, {
    [RECORD_FIELDS.taskId]: record.taskId,
    [RECORD_FIELDS.taskName]: record.taskName,
    [RECORD_FIELDS.date]: record.date,
    [RECORD_FIELDS.checkinTime]: record.checkinTime,
    [RECORD_FIELDS.studentId]: record.studentId,
    [RECORD_FIELDS.name]: record.name,
    [RECORD_FIELDS.latitude]: record.latitude,
    [RECORD_FIELDS.longitude]: record.longitude,
    [RECORD_FIELDS.accuracy]: record.accuracy,
    [RECORD_FIELDS.distance]: record.distance,
    [RECORD_FIELDS.status]: record.status,
    [RECORD_FIELDS.note]: record.note,
    [RECORD_FIELDS.device]: record.device,
  });
  return { ...record, recordId };
}

module.exports = {
  MOCK_MODE,
  resetBlobContext,
  blobAvailable,
  listTasks,
  getTask,
  createTask,
  deleteTask,
  listRecords,
  hasCheckedIn,
  claimCheckin,
  releaseClaim,
  createCheckin,
};
