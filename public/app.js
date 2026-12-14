"use strict";

const elements = {
  timeBadge: document.getElementById("timeBadge"),
  serverDate: document.getElementById("serverDate"),
  serverClock: document.getElementById("serverClock"),
  timeZoneText: document.getElementById("timeZoneText"),
  taskList: document.getElementById("taskList"),
  selectedTaskName: document.getElementById("selectedTaskName"),
  taskTimeRange: document.getElementById("taskTimeRange"),
  studentId: document.getElementById("studentId"),
  studentName: document.getElementById("studentName"),
  latitude: document.getElementById("latitude"),
  longitude: document.getElementById("longitude"),
  accuracy: document.getElementById("accuracy"),
  distance: document.getElementById("distance"),
  centerText: document.getElementById("centerText"),
  radiusText: document.getElementById("radiusText"),
  locationMessage: document.getElementById("locationMessage"),
  locateButton: document.getElementById("locateButton"),
  locationHelp: document.getElementById("locationHelp"),
  locationHelpText: document.getElementById("locationHelpText"),
  copyLinkButton: document.getElementById("copyLinkButton"),
  copyMessage: document.getElementById("copyMessage"),
  manualToggle: document.getElementById("manualToggle"),
  manualPanel: document.getElementById("manualPanel"),
  manualNote: document.getElementById("manualNote"),
  submitButton: document.getElementById("submitButton"),
  resultBox: document.getElementById("resultBox"),
  loadingOverlay: document.getElementById("loadingOverlay"),
  loadingText: document.getElementById("loadingText"),
};

const state = {
  config: null,
  tasks: [],
  selectedTaskId: "",
  checkedInTaskIds: new Set(),
  position: null,
  distance: null,
  serverEpochMs: 0,
  clientEpochAtSync: 0,
  locating: false,
  submitting: false,
};

class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function showLoading(text) {
  elements.loadingText.textContent = text || "正在处理，请稍候...";
  elements.loadingOverlay.hidden = false;
}

function hideLoading() {
  elements.loadingOverlay.hidden = true;
}

function setMessage(element, text, type = "") {
  element.textContent = text;
  element.className = `message${type ? ` ${type}` : ""}`;
}

function setResult(text, type) {
  elements.resultBox.textContent = text;
  elements.resultBox.className = `result-box ${type}`;
  elements.resultBox.hidden = false;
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
      payload.message || "请求失败，请稍后再试",
      response.status,
      payload.code || "REQUEST_FAILED"
    );
  }
  return payload;
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const radius = 6371000;
  const rad = (value) => (value * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * radius * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function zonedParts(date) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: state.config ? state.config.time.timeZone : "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const values = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") values[part.type] = part.value;
  }
  return values;
}

function currentServerDate() {
  if (!state.serverEpochMs) return new Date();
  return new Date(state.serverEpochMs + (Date.now() - state.clientEpochAtSync));
}

function liveStatus() {
  if (!state.config) {
    return {
      date: "--",
      time: "--:--:--",
      minute: "--:--",
      localMinute: "--",
    };
  }
  const parts = zonedParts(currentServerDate());
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}:${parts.second}`,
    minute: `${parts.hour}:${parts.minute}`,
    localMinute: `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`,
  };
}

function taskIsOpen(task, minute) {
  return minute >= task.startAt && minute <= task.endAt;
}

function getTaskState(task, minute) {
  if (minute < task.startAt) return "not_started";
  if (minute > task.endAt) return "ended";
  return "open";
}

function formatTaskRange(task) {
  const start = task.startAt.replace("T", " ");
  const end =
    task.endAt.slice(0, 10) === task.startAt.slice(0, 10)
      ? task.endAt.slice(11)
      : task.endAt.replace("T", " ");
  return `${start} 至 ${end}`;
}

function selectedTask() {
  return state.tasks.find((task) => task.id === state.selectedTaskId) || null;
}

function updateTaskCard(button, task, minute) {
  const taskState = getTaskState(task, minute);
  const checked = state.checkedInTaskIds.has(task.id);
  const status = button.querySelector("[data-role='status']");
  const label = checked
    ? "已签到"
    : taskState === "open"
      ? "进行中"
      : taskState === "ended"
        ? "已结束"
        : "未开始";
  status.textContent = label;
  status.className = `task-status ${
    checked ? "done" : taskState === "open" ? "open" : "closed"
  }`;
  button.classList.toggle("selected", task.id === state.selectedTaskId);
  button.classList.toggle("done", checked);
}

function createTaskCard(task, minute) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "task-option";
  button.dataset.taskId = task.id;

  const top = document.createElement("span");
  top.className = "task-option-top";
  const name = document.createElement("strong");
  name.textContent = task.name;
  const status = document.createElement("span");
  status.className = "task-status";
  status.dataset.role = "status";
  top.appendChild(name);
  top.appendChild(status);

  const detail = document.createElement("span");
  detail.className = "task-option-detail";
  detail.textContent = `${formatTaskRange(task)} · 半径 ${task.center.radiusMeters} 米`;

  button.appendChild(top);
  button.appendChild(detail);
  button.addEventListener("click", () => selectTask(task.id));
  updateTaskCard(button, task, minute);
  return button;
}

function renderTaskList() {
  elements.taskList.textContent = "";
  if (state.tasks.length === 0) {
    const empty = document.createElement("p");
    empty.className = "field-hint";
    empty.textContent = "管理员还没有发布签到任务。";
    elements.taskList.appendChild(empty);
    return;
  }
  const current = liveStatus();
  for (const task of state.tasks) {
    elements.taskList.appendChild(createTaskCard(task, current.localMinute));
  }
}

function renderSelectedTask() {
  const task = selectedTask();
  const current = liveStatus();
  const cards = elements.taskList.querySelectorAll(".task-option");
  for (const card of cards) {
    const item = state.tasks.find((entry) => entry.id === card.dataset.taskId);
    if (item) updateTaskCard(card, item, current.localMinute);
  }

  if (!task) {
    elements.selectedTaskName.textContent = "尚未选择";
    elements.taskTimeRange.textContent = "--:-- - --:--";
    elements.centerText.textContent = "请先选择任务";
    elements.radiusText.textContent = "允许半径 -- 米";
    return;
  }

  elements.selectedTaskName.textContent = task.name;
  elements.taskTimeRange.textContent = formatTaskRange(task);
  elements.centerText.textContent = "以管理员设置的签到位置为中心";
  elements.radiusText.textContent = `允许半径 ${task.center.radiusMeters} 米`;
}

function renderClockAndStatus() {
  if (!state.config) return;
  const current = liveStatus();
  elements.serverDate.textContent = current.date;
  elements.serverClock.textContent = current.time;
  const openCount = state.tasks.filter((task) =>
    taskIsOpen(task, current.localMinute)
  ).length;
  elements.timeBadge.textContent =
    state.tasks.length === 0
      ? "暂无签到任务"
      : openCount > 0
        ? `${openCount} 个任务可签到`
        : "当前没有开放任务";
  elements.timeBadge.className = `status-pill ${
    openCount > 0 ? "is-open" : "is-closed"
  }`;
  renderSelectedTask();
  const task = selectedTask();
  const available =
    task &&
    taskIsOpen(task, current.localMinute) &&
    !state.checkedInTaskIds.has(task.id);
  elements.submitButton.disabled = !available || state.submitting;
  elements.submitButton.textContent = state.submitting
    ? "正在提交..."
    : task && state.checkedInTaskIds.has(task.id)
      ? "这个任务已签到"
      : "提交当前任务签到";
}

function renderLocation() {
  const task = selectedTask();
  if (!state.config || !state.position || !task) return;
  const { latitude, longitude, accuracy } = state.position;
  const distance = haversineMeters(
    latitude,
    longitude,
    task.center.latitude,
    task.center.longitude
  );
  state.distance = distance;
  elements.latitude.textContent = latitude.toFixed(6);
  elements.longitude.textContent = longitude.toFixed(6);
  elements.accuracy.textContent = `${Math.round(accuracy)} 米`;
  elements.distance.textContent = `${Math.round(distance)} 米`;

  if (distance <= task.center.radiusMeters) {
    setMessage(
      elements.locationMessage,
      `位置符合“${task.name}”的范围，距中心约 ${Math.round(distance)} 米。`,
      "success"
    );
  } else {
    enableManual(
      `位置不符：“${task.name}”距当前点约 ${Math.round(distance)} 米，允许范围是 ${task.center.radiusMeters} 米。`
    );
  }

  if (accuracy > state.config.maxGpsAccuracyMeters) {
    setMessage(
      elements.locationMessage,
      `定位精度约 ${Math.round(accuracy)} 米，误差较大，建议重新定位或手动报备。`,
      "warning"
    );
  }
}

function selectTask(taskId) {
  if (state.selectedTaskId === taskId) return;
  state.selectedTaskId = taskId;
  state.distance = null;
  elements.resultBox.hidden = true;
  elements.manualToggle.checked = false;
  elements.manualPanel.hidden = true;
  elements.manualNote.value = "";
  renderSelectedTask();
  renderClockAndStatus();
  if (state.position) renderLocation();
  else {
    elements.latitude.textContent = "--";
    elements.longitude.textContent = "--";
    elements.accuracy.textContent = "--";
    elements.distance.textContent = "--";
    setMessage(elements.locationMessage, "请获取当前位置，再提交这个任务。");
  }
}

function renderConfig() {
  elements.timeZoneText.textContent = state.config.time.timeZone;
  elements.manualToggle.disabled = !state.config.allowManual;
  renderTaskList();
  renderSelectedTask();
  renderClockAndStatus();
}

async function loadConfig({ initial = false, preserveSelection = true } = {}) {
  if (initial) showLoading("正在读取签到任务...");
  try {
    const config = await fetchJson("/api/config");
    state.config = config;
    state.tasks = config.tasks || [];
    state.serverEpochMs = Number(config.serverEpochMs) || Date.now();
    state.clientEpochAtSync = Date.now();
    const current = liveStatus();
    const stillExists =
      preserveSelection &&
      state.tasks.some((task) => task.id === state.selectedTaskId);
    if (!stillExists) {
      const firstOpen = state.tasks.find((task) =>
        taskIsOpen(task, current.localMinute)
      );
      state.selectedTaskId = (firstOpen || state.tasks[0] || {}).id || "";
    }
    renderConfig();
    if (state.position) renderLocation();
  } catch (error) {
    setMessage(elements.locationMessage, error.message, "error");
    elements.timeBadge.textContent = "无法读取任务";
  } finally {
    if (initial) hideLoading();
  }
}

function locationErrorMessage(error) {
  if (!error) return "定位获取失败，请重试或手动报备";
  if (error.code === 1) return "定位权限被拒绝，请在 QQ 或浏览器中允许位置权限";
  if (error.code === 2) return "定位失败：暂时无法获取当前位置";
  if (error.code === 3) return "定位超时：请到开阔处重试或手动报备";
  return "定位获取失败，请重试或手动报备";
}

function enableManual(reason) {
  elements.manualToggle.checked = true;
  elements.manualPanel.hidden = false;
  setMessage(elements.locationMessage, reason, "warning");
}

function showLocationHelp(message) {
  elements.locationHelp.hidden = false;
  if (message) elements.locationHelpText.textContent = message;
  elements.copyMessage.textContent = "";
}

function hideLocationHelp() {
  elements.locationHelp.hidden = true;
}

async function copyCurrentUrl() {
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
    elements.copyMessage.textContent = "网址已复制，请到系统浏览器粘贴打开";
  } catch {
    elements.copyMessage.textContent = "复制失败，请长按地址栏或分享页面后复制链接";
  }
}

function locatePosition() {
  if (state.locating) return;
  if (!state.config) {
    setMessage(elements.locationMessage, "任务尚未加载，请稍后重试", "error");
    return;
  }
  if (!navigator.geolocation) {
    enableManual("当前浏览器不支持定位，请填写手动报备说明。");
    return;
  }
  const host = window.location.hostname;
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  const secure =
    Boolean(window.isSecureContext) ||
    window.location.protocol === "https:" ||
    local;
  if (!secure) {
    enableManual("定位需要 HTTPS，请填写手动报备说明。");
    return;
  }

  state.locating = true;
  elements.locateButton.disabled = true;
  elements.locateButton.textContent = "正在定位...";
  setMessage(elements.locationMessage, "正在请求定位，请在 QQ 中允许获取位置。");
  navigator.geolocation.getCurrentPosition(
    (position) => {
      state.position = {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: Number(position.coords.accuracy || 0),
        timestamp: position.timestamp,
      };
      state.locating = false;
      elements.locateButton.disabled = false;
      elements.locateButton.textContent = "重新获取当前位置";
      hideLocationHelp();
      renderLocation();
    },
    (error) => {
      state.position = null;
      state.distance = null;
      state.locating = false;
      elements.locateButton.disabled = false;
      elements.locateButton.textContent = "重新获取当前位置";
      elements.latitude.textContent = "--";
      elements.longitude.textContent = "--";
      elements.accuracy.textContent = "--";
      elements.distance.textContent = "--";
      enableManual(locationErrorMessage(error));
      if (error && error.code === 1) {
        showLocationHelp(
          "QQ 或浏览器已经拒绝网页定位。请先允许 QQ 使用手机位置；如果仍被拒绝，请复制网址到系统浏览器或 Chrome 打开。"
        );
      } else if (error && (error.code === 2 || error.code === 3)) {
        showLocationHelp(
          "当前没有取得有效位置。可以刷新定位、换到窗边或开阔处，也可以复制网址到系统浏览器再试。"
        );
      }
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
  );
}

function validateForm() {
  const studentId = elements.studentId.value.trim();
  const name = elements.studentName.value.trim();
  if (studentId.length < 3) {
    elements.studentId.focus();
    throw new Error("请填写正确的学号");
  }
  if (name.length < 2) {
    elements.studentName.focus();
    throw new Error("请填写正确的姓名");
  }
  return { studentId, name };
}

async function submitCheckin() {
  if (state.submitting) return;
  elements.resultBox.hidden = true;
  const task = selectedTask();
  if (!task) {
    setResult("请先选择签到任务。", "error");
    return;
  }
  const current = liveStatus();
  const currentTaskState = getTaskState(task, current.localMinute);
  if (currentTaskState === "not_started") {
    setResult(`“${task.name}”的签到时间还未开放。`, "error");
    return;
  }
  if (currentTaskState === "ended") {
    setResult(`“${task.name}”已经到期结束，不能再提交签到。`, "error");
    return;
  }

  let identity;
  try {
    identity = validateForm();
  } catch (error) {
    setResult(error.message, "error");
    return;
  }

  const manual = elements.manualToggle.checked;
  const note = elements.manualNote.value.trim();
  if (!manual && !state.position) {
    enableManual("还没有有效定位，请先获取位置，或者填写手动报备说明。");
    setResult("定位获取失败：请先重新定位，或填写手动报备说明。", "error");
    return;
  }
  if (!manual && state.distance > task.center.radiusMeters) {
    enableManual("当前位置不在任务范围内，请填写手动报备说明。");
    setResult("位置不符：当前不在该任务允许的范围内。", "error");
    return;
  }
  if (manual && !note) {
    elements.manualNote.focus();
    setResult("手动报备必须填写说明。", "error");
    return;
  }

  state.submitting = true;
  elements.submitButton.disabled = true;
  elements.submitButton.textContent = "正在提交...";
  showLoading("正在提交当前任务签到...");
  try {
    const payload = await fetchJson("/api/checkin", {
      method: "POST",
      body: JSON.stringify({
        taskId: task.id,
        studentId: identity.studentId,
        name: identity.name,
        latitude: state.position ? state.position.latitude : null,
        longitude: state.position ? state.position.longitude : null,
        accuracy: state.position ? state.position.accuracy : null,
        manual,
        note: manual ? note : "",
      }),
    });
    state.checkedInTaskIds.add(task.id);
    const record = payload.record || {};
    setResult(
      `${payload.message}。任务：${record.taskName || task.name}；时间：${record.checkinTime || current.time}；状态：${record.status || "正常"}。`,
      "success"
    );
  } catch (error) {
    setResult(error.message, "error");
  } finally {
    state.submitting = false;
    hideLoading();
    renderClockAndStatus();
  }
}

elements.locateButton.addEventListener("click", locatePosition);
elements.copyLinkButton.addEventListener("click", copyCurrentUrl);
elements.manualToggle.addEventListener("change", () => {
  elements.manualPanel.hidden = !elements.manualToggle.checked;
  if (elements.manualToggle.checked) elements.manualNote.focus();
});
elements.submitButton.addEventListener("click", submitCheckin);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) loadConfig();
});

setInterval(renderClockAndStatus, 1000);
setInterval(() => loadConfig(), 5 * 60 * 1000);

(async () => {
  await loadConfig({ initial: true, preserveSelection: false });
  renderClockAndStatus();
  if (state.config) window.setTimeout(locatePosition, 350);
})();
