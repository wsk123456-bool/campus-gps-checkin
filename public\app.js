"use strict";

const elements = {
  timeBadge: document.getElementById("timeBadge"),
  serverDate: document.getElementById("serverDate"),
  serverClock: document.getElementById("serverClock"),
  timeRange: document.getElementById("timeRange"),
  timeZoneText: document.getElementById("timeZoneText"),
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
  position: null,
  distance: null,
  serverEpochMs: 0,
  clientEpochAtSync: 0,
  locating: false,
  submitting: false,
  checkedIn: false,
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
  if (!state.config) return { open: false, date: "--", time: "--:--:--", minute: "--:--" };
  const parts = zonedParts(currentServerDate());
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}:${parts.second}`;
  const minute = `${parts.hour}:${parts.minute}`;
  const open =
    minute >= state.config.time.start && minute <= state.config.time.end;
  return { open, date, time, minute };
}

function renderClockAndStatus() {
  if (!state.config) return;
  const current = liveStatus();
  elements.serverDate.textContent = current.date;
  elements.serverClock.textContent = current.time;
  elements.timeBadge.textContent = current.open ? "签到已开放" : "当前不在签到时段";
  elements.timeBadge.className = `status-pill ${current.open ? "is-open" : "is-closed"}`;
  elements.submitButton.disabled = !current.open || state.submitting || state.checkedIn;
}

function renderConfig() {
  const { center, time, allowManual } = state.config;
  elements.centerText.textContent =
    `${center.latitude.toFixed(6)}, ${center.longitude.toFixed(6)}`;
  elements.radiusText.textContent = `允许半径 ${center.radiusMeters} 米`;
  elements.timeRange.textContent = `${time.start} - ${time.end}`;
  elements.timeZoneText.textContent = time.timeZone;
  elements.manualToggle.disabled = !allowManual;
  renderClockAndStatus();
}

async function loadConfig({ initial = false } = {}) {
  if (initial) showLoading("正在读取签到设置...");
  try {
    const config = await fetchJson("/api/config");
    state.config = config;
    state.serverEpochMs = Number(config.serverEpochMs) || Date.now();
    state.clientEpochAtSync = Date.now();
    renderConfig();
    if (state.position) renderLocation();
  } catch (error) {
    setMessage(elements.locationMessage, error.message, "error");
    elements.timeBadge.textContent = "无法读取配置";
    elements.timeBadge.className = "status-pill is-closed";
  } finally {
    if (initial) hideLoading();
  }
}

function locationErrorMessage(error) {
  if (!error) return "定位失败，请重试或手动报备";
  if (error.code === 1) return "定位权限被拒绝。请在浏览器或微信设置中允许位置权限";
  if (error.code === 2) return "暂时无法获取位置，请到开阔处重试";
  if (error.code === 3) return "定位超时，请重试或手动报备";
  return "定位失败，请重试或手动报备";
}

function enableManual(reason) {
  elements.manualToggle.checked = true;
  elements.manualPanel.hidden = false;
  setMessage(elements.locationMessage, reason, "warning");
}

function renderLocation() {
  if (!state.config || !state.position) return;
  const { latitude, longitude, accuracy } = state.position;
  const center = state.config.center;
  const distance = haversineMeters(
    latitude,
    longitude,
    center.latitude,
    center.longitude
  );
  state.distance = distance;
  elements.latitude.textContent = latitude.toFixed(6);
  elements.longitude.textContent = longitude.toFixed(6);
  elements.accuracy.textContent = `${Math.round(accuracy)} 米`;
  elements.distance.textContent = `${Math.round(distance)} 米`;

  if (distance <= center.radiusMeters) {
    setMessage(
      elements.locationMessage,
      `当前位置在签到范围内，距中心约 ${Math.round(distance)} 米。`,
      "success"
    );
  } else {
    setMessage(
      elements.locationMessage,
      `当前位置超过允许范围约 ${Math.round(distance - center.radiusMeters)} 米，可以手动报备。`,
      "error"
    );
    enableManual("当前定位超出签到范围，请填写报备说明。");
  }

  if (
    Number.isFinite(state.config.maxGpsAccuracyMeters) &&
    accuracy > state.config.maxGpsAccuracyMeters
  ) {
    setMessage(
      elements.locationMessage,
      `当前定位精度约 ${Math.round(accuracy)} 米，误差较大。建议刷新定位或手动报备。`,
      "warning"
    );
  }
}

function locatePosition() {
  if (state.locating) return;
  if (!state.config) {
    setMessage(elements.locationMessage, "签到配置尚未加载，请稍后重试", "error");
    return;
  }
  if (!navigator.geolocation) {
    enableManual("当前浏览器不支持定位，请填写手动报备说明。");
    return;
  }
  const host = window.location.hostname;
  const local =
    host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (!window.isSecureContext && !local) {
    enableManual("定位需要 HTTPS。请使用学校提供的 HTTPS 地址，或填写手动报备。");
    return;
  }

  state.locating = true;
  elements.locateButton.disabled = true;
  elements.locateButton.textContent = "正在定位...";
  setMessage(elements.locationMessage, "正在请求浏览器定位，请允许微信获取位置。");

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
    },
    {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 30000,
    }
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
  if (!state.config) {
    setResult("签到配置还没有加载完成，请稍后重试。", "error");
    return;
  }
  const current = liveStatus();
  if (!current.open) {
    setResult(`当前不在签到时段（${state.config.time.start}-${state.config.time.end}）`, "error");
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
    setResult("请先获取定位，或勾选手动报备并填写说明。", "error");
    return;
  }
  if (!manual && state.distance > state.config.center.radiusMeters) {
    enableManual("当前位置不在允许范围内，请填写手动报备说明。");
    setResult("当前位置超出签到范围，请改用手动报备。", "error");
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
  showLoading("正在提交签到，请勿关闭页面...");

  try {
    const payload = await fetchJson("/api/checkin", {
      method: "POST",
      body: JSON.stringify({
        studentId: identity.studentId,
        name: identity.name,
        latitude: state.position ? state.position.latitude : null,
        longitude: state.position ? state.position.longitude : null,
        accuracy: state.position ? state.position.accuracy : null,
        manual,
        note: manual ? note : "",
      }),
    });
    const record = payload.record || {};
    setResult(
      `${payload.message}。时间 ${record.checkinTime || current.time}，状态：${record.status || "正常"}。`,
      "success"
    );
    state.checkedIn = true;
    elements.submitButton.textContent = "今天已签到";
    elements.submitButton.disabled = true;
  } catch (error) {
    setResult(error.message, "error");
    elements.submitButton.textContent = "提交签到";
  } finally {
    state.submitting = false;
    hideLoading();
    elements.submitButton.disabled =
      !liveStatus().open || state.submitting || state.checkedIn;
  }
}

elements.locateButton.addEventListener("click", locatePosition);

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
  await loadConfig({ initial: true });
  renderClockAndStatus();
  if (state.config) {
    window.setTimeout(locatePosition, 350);
  }
})();
