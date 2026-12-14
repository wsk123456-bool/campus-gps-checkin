"use strict";

const TOKEN_KEY = "campus-checkin-admin-token";

const elements = {
  loginCard: document.getElementById("loginCard"),
  loginForm: document.getElementById("loginForm"),
  adminPassword: document.getElementById("adminPassword"),
  loginMessage: document.getElementById("loginMessage"),
  dashboard: document.getElementById("dashboard"),
  dateFilter: document.getElementById("dateFilter"),
  searchInput: document.getElementById("searchInput"),
  reloadButton: document.getElementById("reloadButton"),
  allButton: document.getElementById("allButton"),
  exportButton: document.getElementById("exportButton"),
  logoutButton: document.getElementById("logoutButton"),
  adminMessage: document.getElementById("adminMessage"),
  recordsBody: document.getElementById("recordsBody"),
  emptyState: document.getElementById("emptyState"),
  statCount: document.getElementById("statCount"),
  statNormal: document.getElementById("statNormal"),
  statManual: document.getElementById("statManual"),
  loadingOverlay: document.getElementById("loadingOverlay"),
  loadingText: document.getElementById("loadingText"),
};

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || "",
  records: [],
  loading: false,
};

class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function showLoading(text) {
  elements.loadingText.textContent = text || "正在加载...";
  elements.loadingOverlay.hidden = false;
}

function hideLoading() {
  elements.loadingOverlay.hidden = true;
}

function setMessage(element, text, type = "") {
  element.textContent = text;
  element.className = `message${type ? ` ${type}` : ""}`;
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json; charset=utf-8" } : {}),
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    throw new ApiError(
      payload.message || "请求失败",
      response.status,
      payload.code || "REQUEST_FAILED"
    );
  }
  return payload;
}

function showLogin(message = "") {
  state.token = "";
  sessionStorage.removeItem(TOKEN_KEY);
  elements.dashboard.hidden = true;
  elements.loginCard.hidden = false;
  setMessage(elements.loginMessage, message, message ? "error" : "");
  elements.adminPassword.focus();
}

function showDashboard() {
  elements.loginCard.hidden = true;
  elements.dashboard.hidden = false;
}

function todayString() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = {};
  for (const part of parts) {
    if (part.type !== "literal") values[part.type] = part.value;
  }
  return `${values.year}-${values.month}-${values.day}`;
}

async function login(event) {
  event.preventDefault();
  const password = elements.adminPassword.value;
  if (!password) return;
  showLoading("正在验证管理员密码...");
  try {
    const payload = await fetchJson("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    });
    state.token = payload.token;
    sessionStorage.setItem(TOKEN_KEY, payload.token);
    elements.adminPassword.value = "";
    setMessage(elements.loginMessage, "");
    showDashboard();
    await loadRecords();
  } catch (error) {
    setMessage(elements.loginMessage, error.message, "error");
  } finally {
    hideLoading();
  }
}

async function loadRecords() {
  if (!state.token || state.loading) return;
  state.loading = true;
  setMessage(elements.adminMessage, "正在读取签到记录...");
  showLoading("正在读取签到记录...");
  try {
    const date = elements.dateFilter.value;
    const query = date ? `?date=${encodeURIComponent(date)}` : "";
    const payload = await fetchJson(`/api/admin/records${query}`, {
      headers: { Authorization: `Bearer ${state.token}` },
    });
    state.records = payload.records || [];
    renderStats(payload);
    renderRecords();
    setMessage(
      elements.adminMessage,
      date ? `已加载 ${date} 的记录。` : "已加载全部日期的记录。",
      "success"
    );
  } catch (error) {
    if (error.status === 401) {
      showLogin("管理员登录已过期，请重新登录。");
    } else {
      setMessage(elements.adminMessage, error.message, "error");
    }
  } finally {
    state.loading = false;
    hideLoading();
  }
}

function visibleRecords() {
  const keyword = elements.searchInput.value.trim().toLowerCase();
  if (!keyword) return state.records;
  return state.records.filter(
    (record) =>
      record.studentId.toLowerCase().includes(keyword) ||
      record.name.toLowerCase().includes(keyword)
  );
}

function renderStats(payload = {}) {
  elements.statCount.textContent = String(payload.count ?? state.records.length);
  elements.statNormal.textContent = String(
    payload.normal ??
      state.records.filter((record) => record.status === "正常").length
  );
  elements.statManual.textContent = String(
    payload.manual ??
      state.records.filter((record) => record.status === "手动报备").length
  );
}

function createCell(text) {
  const cell = document.createElement("td");
  cell.textContent = text || "-";
  return cell;
}

function renderRecords() {
  const records = visibleRecords();
  elements.recordsBody.textContent = "";
  elements.emptyState.hidden = records.length > 0;

  const fragment = document.createDocumentFragment();
  for (const record of records) {
    const row = document.createElement("tr");
    row.appendChild(createCell(record.date));
    row.appendChild(createCell(record.checkinTime));
    row.appendChild(createCell(record.studentId));
    row.appendChild(createCell(record.name));

    const statusCell = document.createElement("td");
    const tag = document.createElement("span");
    const manual = record.status === "手动报备";
    tag.className = `tag ${manual ? "manual" : "normal"}`;
    tag.textContent = manual ? "手动报备" : "正常";
    statusCell.appendChild(tag);
    row.appendChild(statusCell);

    row.appendChild(createCell(record.latitude));
    row.appendChild(createCell(record.longitude));
    row.appendChild(createCell(record.accuracy ? `${record.accuracy} 米` : ""));
    row.appendChild(createCell(record.distance ? `${record.distance} 米` : ""));
    row.appendChild(createCell(record.note));
    fragment.appendChild(row);
  }
  elements.recordsBody.appendChild(fragment);
}

function csvCell(value) {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function exportCsv() {
  const records = visibleRecords();
  if (records.length === 0) {
    setMessage(elements.adminMessage, "当前没有可导出的记录。", "warning");
    return;
  }
  const headers = [
    "日期",
    "签到时间",
    "学号",
    "姓名",
    "状态",
    "纬度",
    "经度",
    "定位精度米",
    "距中心米",
    "备注",
    "设备信息",
  ];
  const lines = [headers.map(csvCell).join(",")];
  for (const record of records) {
    lines.push(
      [
        record.date,
        record.checkinTime,
        record.studentId,
        record.name,
        record.status,
        record.latitude,
        record.longitude,
        record.accuracy,
        record.distance,
        record.note,
        record.device,
      ]
        .map(csvCell)
        .join(",")
    );
  }
  const blob = new Blob(["\ufeff", lines.join("\r\n")], {
    type: "text/csv;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `签到记录_${elements.dateFilter.value || "全部日期"}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  setMessage(elements.adminMessage, `已导出 ${records.length} 条记录。`, "success");
}

function logout() {
  showLogin("");
  elements.adminPassword.focus();
}

elements.loginForm.addEventListener("submit", login);
elements.reloadButton.addEventListener("click", loadRecords);
elements.exportButton.addEventListener("click", exportCsv);
elements.logoutButton.addEventListener("click", logout);
elements.searchInput.addEventListener("input", renderRecords);

elements.allButton.addEventListener("click", () => {
  elements.dateFilter.value = "";
  elements.searchInput.value = "";
  loadRecords();
});

elements.dateFilter.addEventListener("change", () => {
  elements.searchInput.value = "";
  loadRecords();
});

(async () => {
  if (!elements.dateFilter.value) {
    elements.dateFilter.value = todayString();
  }
  if (state.token) {
    showDashboard();
    await loadRecords();
  } else {
    showLogin("");
  }
})();
