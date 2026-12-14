"use strict";

const TOKEN_KEY = "campus-checkin-admin-token";

const elements = {
  loginCard: document.getElementById("loginCard"),
  loginForm: document.getElementById("loginForm"),
  adminPassword: document.getElementById("adminPassword"),
  loginMessage: document.getElementById("loginMessage"),
  dashboard: document.getElementById("dashboard"),
  createTaskForm: document.getElementById("createTaskForm"),
  taskNameInput: document.getElementById("taskNameInput"),
  taskStartInput: document.getElementById("taskStartInput"),
  taskEndInput: document.getElementById("taskEndInput"),
  taskRadiusInput: document.getElementById("taskRadiusInput"),
  adminLocateButton: document.getElementById("adminLocateButton"),
  adminLocationStatus: document.getElementById("adminLocationStatus"),
  adminLocationHelp: document.getElementById("adminLocationHelp"),
  adminOpenBrowserButton: document.getElementById("adminOpenBrowserButton"),
  adminCopyLinkButton: document.getElementById("adminCopyLinkButton"),
  adminCopyMessage: document.getElementById("adminCopyMessage"),
  createTaskMessage: document.getElementById("createTaskMessage"),
  taskOverviewBody: document.getElementById("taskOverviewBody"),
  taskSelect: document.getElementById("taskSelect"),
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
  tasks: [],
  selectedTaskId: "",
  records: [],
  loadingRecords: false,
  adminPosition: null,
  locatingAdmin: false,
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

function authHeaders() {
  return { Authorization: `Bearer ${state.token}` };
}

function showLogin(message = "") {
  state.token = "";
  state.tasks = [];
  state.records = [];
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

function setAdminLocationStatus(text, type = "") {
  elements.adminLocationStatus.textContent = text;
  elements.adminLocationStatus.className = `picker-status${type ? ` ${type}` : ""}`;
}

function showAdminLocationHelp() {
  elements.adminLocationHelp.hidden = false;
  elements.adminCopyMessage.textContent = "";
}

function hideAdminLocationHelp() {
  elements.adminLocationHelp.hidden = true;
}

async function copyAdminUrl() {
  const url = window.location.href;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(url);
    } else {
      const temp = document.createElement("textarea");
      temp.value = url;
      temp.setAttribute("readonly", "");
      temp.style.position = "fixed";
      temp.style.opacity = "0";
      document.body.appendChild(temp);
      temp.select();
      document.execCommand("copy");
      temp.remove();
    }
    elements.adminCopyMessage.textContent = "网址已复制，请到系统浏览器或 Chrome 粘贴打开";
  } catch {
    elements.adminCopyMessage.textContent = "复制失败，请分享当前页面后复制链接";
  }
}

function tryOpenSystemBrowser() {
  if (!/Android/i.test(navigator.userAgent || "")) {
    elements.adminCopyMessage.textContent = "请复制网址到 Chrome 或系统浏览器打开";
    return;
  }
  const target = `${window.location.host}${window.location.pathname}${window.location.search}${window.location.hash}`;
  window.location.href = `intent://${target}#Intent;scheme=https;end`;
}

function locateAdminPosition() {
  if (state.locatingAdmin) return;
  if (!navigator.geolocation) {
    state.adminPosition = null;
    setAdminLocationStatus("当前浏览器不支持定位，请使用手机系统浏览器或 Chrome。", "error");
    showAdminLocationHelp();
    return;
  }
  const localHost = ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname);
  const secure =
    Boolean(window.isSecureContext) ||
    window.location.protocol === "https:" ||
    localHost;
  if (!secure) {
    state.adminPosition = null;
    setAdminLocationStatus("管理员定位需要 HTTPS。", "error");
    showAdminLocationHelp();
    return;
  }
  state.locatingAdmin = true;
  elements.adminLocateButton.disabled = true;
  elements.adminLocateButton.textContent = "正在识别管理员位置...";
  setAdminLocationStatus("请允许定位，并确认你正站在学生应签到的位置。");
  navigator.geolocation.getCurrentPosition(
    (position) => {
      state.locatingAdmin = false;
      elements.adminLocateButton.disabled = false;
      elements.adminLocateButton.textContent = "重新识别管理员当前位置";
      hideAdminLocationHelp();
      state.adminPosition = {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: Number(position.coords.accuracy || 0),
      };
      setAdminLocationStatus(
        `已识别当前位置，精度约 ${Math.round(state.adminPosition.accuracy)} 米。新建任务会以这里为签到中心。`,
        "success"
      );
    },
    (error) => {
      state.locatingAdmin = false;
      state.adminPosition = null;
      elements.adminLocateButton.disabled = false;
      elements.adminLocateButton.textContent = "识别管理员当前位置";
      let text = "定位失败，请重试。";
      if (error && error.code === 1) {
        text = "定位权限被拒绝。请允许浏览器使用位置，或复制网址到系统浏览器操作。";
      } else if (error && error.code === 3) {
        text = "定位超时，请到开阔处重新识别。";
      }
      setAdminLocationStatus(text, "error");
      showAdminLocationHelp();
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 }
  );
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
    locateAdminPosition();
    await loadTasks();
  } catch (error) {
    setMessage(elements.loginMessage, error.message, "error");
  } finally {
    hideLoading();
  }
}

function renderTaskOptions() {
  elements.taskSelect.textContent = "";
  if (state.tasks.length === 0) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "还没有签到任务";
    elements.taskSelect.appendChild(option);
    return;
  }
  for (const task of state.tasks) {
    const option = document.createElement("option");
    option.value = task.id;
    option.textContent = `${task.name}（${task.recordCount || 0} 人）`;
    elements.taskSelect.appendChild(option);
  }
  elements.taskSelect.value = state.selectedTaskId;
}

function renderTaskOverview() {
  elements.taskOverviewBody.textContent = "";
  for (const task of state.tasks) {
    const row = document.createElement("tr");
    [
      task.name,
      `${task.startTime}-${task.endTime}`,
      `${task.radiusMeters} 米`,
      `${task.recordCount || 0} 人`,
    ].forEach((value) => {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.appendChild(cell);
    });
    elements.taskOverviewBody.appendChild(row);
  }
}

async function loadTasks() {
  const payload = await fetchJson("/api/admin/tasks", {
    headers: authHeaders(),
  });
  state.tasks = payload.tasks || [];
  if (!state.tasks.some((task) => task.id === state.selectedTaskId)) {
    state.selectedTaskId = state.tasks[0] ? state.tasks[0].id : "";
  }
  renderTaskOverview();
  renderTaskOptions();
  await loadRecords();
}

async function createTask(event) {
  event.preventDefault();
  if (!state.adminPosition) {
    setMessage(
      elements.createTaskMessage,
      "请先点击“识别管理员当前位置”，成功后才能创建签到任务。",
      "error"
    );
    setAdminLocationStatus("还没有取得管理员位置，请先允许定位。", "error");
    return;
  }
  const payload = {
    name: elements.taskNameInput.value.trim(),
    startTime: elements.taskStartInput.value,
    endTime: elements.taskEndInput.value,
    latitude: state.adminPosition.latitude,
    longitude: state.adminPosition.longitude,
    radiusMeters: Number(elements.taskRadiusInput.value),
  };
  setMessage(elements.createTaskMessage, "");
  showLoading("正在创建签到任务...");
  try {
    const result = await fetchJson("/api/admin/tasks", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    const optimisticTask = { ...result.task, recordCount: 0 };
    state.tasks = [
      optimisticTask,
      ...state.tasks.filter((task) => task.id !== optimisticTask.id),
    ];
    state.selectedTaskId = result.task.id;
    elements.taskNameInput.value = "";
    state.records = [];
    renderTaskOverview();
    renderTaskOptions();
    renderStats();
    renderRecords();
    setMessage(
      elements.createTaskMessage,
      `已创建“${result.task.name}”。演示存储同步到学生页可能需要约 30 秒。`,
      "success"
    );
    setMessage(elements.adminMessage, `已切换到新任务“${result.task.name}”。`, "success");
    window.setTimeout(() => {
      loadTasks().catch(() => {});
    }, 35000);
  } catch (error) {
    if (error.status === 401) {
      showLogin("管理员登录已过期，请重新登录。");
    } else {
      setMessage(elements.createTaskMessage, error.message, "error");
    }
  } finally {
    hideLoading();
  }
}

async function loadRecords() {
  if (!state.token || state.loadingRecords) return;
  if (!state.selectedTaskId) {
    state.records = [];
    renderStats();
    renderRecords();
    setMessage(elements.adminMessage, "请先创建一个签到任务。", "warning");
    return;
  }
  state.loadingRecords = true;
  setMessage(elements.adminMessage, "正在读取当前任务的签到名单...");
  showLoading("正在读取当前任务的签到名单...");
  try {
    const params = new URLSearchParams({ taskId: state.selectedTaskId });
    if (elements.dateFilter.value) params.set("date", elements.dateFilter.value);
    const payload = await fetchJson(`/api/admin/records?${params}`, {
      headers: authHeaders(),
    });
    state.records = payload.records || [];
    renderStats(payload);
    renderRecords();
    const taskName = payload.task ? payload.task.name : "当前任务";
    setMessage(
      elements.adminMessage,
      `已加载“${taskName}”的 ${state.records.length} 条签到记录。`,
      "success"
    );
  } catch (error) {
    if (error.status === 401) {
      showLogin("管理员登录已过期，请重新登录。");
    } else {
      setMessage(elements.adminMessage, error.message, "error");
    }
  } finally {
    state.loadingRecords = false;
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
    row.appendChild(createCell(record.taskName));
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
    setMessage(elements.adminMessage, "当前任务没有可导出的记录。", "warning");
    return;
  }
  const task = state.tasks.find((item) => item.id === state.selectedTaskId);
  const headers = [
    "签到任务",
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
        record.taskName,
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
  link.download = `${task ? task.name : "签到任务"}_${elements.dateFilter.value || "全部日期"}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  setMessage(elements.adminMessage, `已导出 ${records.length} 条记录。`, "success");
}

function logout() {
  showLogin("");
}

elements.loginForm.addEventListener("submit", login);
elements.adminLocateButton.addEventListener("click", locateAdminPosition);
elements.adminCopyLinkButton.addEventListener("click", copyAdminUrl);
elements.adminOpenBrowserButton.addEventListener("click", tryOpenSystemBrowser);
elements.createTaskForm.addEventListener("submit", createTask);
elements.reloadButton.addEventListener("click", loadRecords);
elements.exportButton.addEventListener("click", exportCsv);
elements.logoutButton.addEventListener("click", logout);
elements.searchInput.addEventListener("input", renderRecords);
elements.taskSelect.addEventListener("change", () => {
  state.selectedTaskId = elements.taskSelect.value;
  elements.searchInput.value = "";
  loadRecords();
});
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
  if (!elements.dateFilter.value) elements.dateFilter.value = todayString();
  if (state.token) {
    showDashboard();
    locateAdminPosition();
    try {
      await loadTasks();
    } catch (error) {
      if (error.status === 401) showLogin("管理员登录已过期，请重新登录。");
      else setMessage(elements.adminMessage, error.message, "error");
    }
  } else {
    showLogin("");
  }
})();
