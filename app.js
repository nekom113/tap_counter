"use strict";

const $ = id => document.getElementById(id);
const data = CounterData;
const legacyPage = $("legacy");
const heart = $("heart");
const modal = $("importModal");
let state;
let source;
let savedTotal = 0;
let sortedRecords = [];
let readOnly = false;
let press = null;
let toastTimer;
let pendingImport;
let readingFile;

function toast(message) {
  const box = $("toast");
  box.textContent = message;
  box.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove("show"), 2600);
}

function setStatus(message, error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("err", error);
}

function warn(message) {
  $("warning").textContent = message;
  $("warning").hidden = !message;
}

function syncExportButton() {
  const button = $("exportTxt");
  const empty = !readOnly && !state.records.length;
  if (legacyPage) {
    button.hidden = !source || empty;
    if (readOnly) button.textContent = "Выгрузить исходные данные";
    return;
  }
  button.disabled = !source || empty;
  button.textContent = readOnly ? "Выгрузить исходные данные" : "Поделиться историей (TXT)";
}

// Снимок хранит только данные счётчика. Старые настройки Диска в него не попадают.
function load() {
  cancelPress();
  if (modal?.open) modal.close();
  readOnly = false;
  source = null;
  let next = data.makeState(0, []);
  try {
    localStorage.removeItem("heart_counter_yd_token");
    localStorage.removeItem("heart_counter_yd_path");
    source = data.snapshot(localStorage);
    next = data.readState(source);
    warn("");
  } catch {
    readOnly = true;
    warn(source
      ? "Данные повреждены. Перед очисткой выгрузите исходные данные." + (legacyPage ? "" : " Кнопка находится в разделе «Статистика».")
      : "Хранилище недоступно. Разрешите браузеру сохранять данные и обновите страницу.");
  }
  if (!readOnly && source.raw === null && (source.records !== null || source.current !== null)) {
    try {
      source = data.writeState(localStorage, next);
      data.removeLegacy(localStorage);
    } catch {
      warn("Не удалось завершить перенос. Сохраните копию TXT и проверьте свободное место.");
    }
  }
  state = next;
  if (legacyPage) {
    syncExportButton();
    return;
  }
  heart.disabled = $("saveBtn").disabled = $("openImport").disabled = readOnly;
  $("clearBtn").disabled = !source;
  syncExportButton();
  updateCounter();
  if ($("statsPage").classList.contains("active")) renderTable();
}

function refreshIfChanged() {
  if (!source) return true;
  try {
    const latest = data.snapshot(localStorage);
    if (latest.raw === source.raw && latest.current === source.current &&
        latest.records === source.records) return false;
  } catch {
    warn("Не удалось проверить сохранённые данные. Изменения не записаны.");
    return true;
  }
  load();
  toast("Данные обновлены в другой вкладке");
  return true;
}

// В одной записи меняются и история, и текущий счёт. До успеха UI остаётся прежним.
function commit(current, records = state.records) {
  if (readOnly || refreshIfChanged()) return false;
  const next = data.makeState(current, records);
  const migrating = source.raw === null && (source.current !== null || source.records !== null);
  try {
    source = data.writeState(localStorage, next);
  } catch {
    warn("Сохранение не удалось. Данные не изменены. Проверьте свободное место и создайте копию TXT.");
    return false;
  }
  const changedHistory = state.records !== records;
  state = next;
  warn("");
  if (migrating) {
    try { data.removeLegacy(localStorage); }
    catch { warn("Счёт сохранён, но не удалось удалить старые данные."); }
  }
  updateCounter(changedHistory);
  syncExportButton();
  if ($("statsPage").classList.contains("active")) renderTable();
  return true;
}

function updateCounter(changedHistory = true) {
  if (changedHistory) savedTotal = state.records.reduce((sum, r) => sum + r.clicks, 0);
  $("heartCount").textContent = readOnly ? "—" : state.current;
  $("heartCount").classList.toggle("compact", state.current >= 10000);
  $("totalLine").textContent = readOnly ? "" : "Всего кликов за всё время: " + (savedTotal + state.current);
  $("reminder").hidden = readOnly || (!state.current && !state.records.length);
}

function increment() {
  if (state.current >= data.MAX_CLICKS) {
    toast("Достигнут предел. Сохраните текущий счёт.");
    return;
  }
  commit(state.current + 1);
}

function cancelPress() {
  if (!press) return;
  clearTimeout(press.timer);
  press = null;
  heart.classList.remove("pressed");
}

function bindHeart() {
  // Второй палец в любой части экрана отменяет удержание.
  document.addEventListener("pointerdown", event => {
    if (press && event.pointerId !== press.id) cancelPress();
  }, true);
  heart.addEventListener("pointerdown", event => {
    if (readOnly || !event.isPrimary || event.button !== 0 || press) return;
    event.preventDefault();
    heart.classList.add("pressed");
    press = {
      id: event.pointerId,
      timer: setTimeout(() => {
        cancelPress();
        if (!document.hidden && commit(0)) toast("Счётчик сброшен");
      }, 3000)
    };
  });
  heart.addEventListener("pointerup", event => {
    if (press?.id !== event.pointerId) return;
    cancelPress();
    increment();
  });
  heart.addEventListener("pointermove", event => {
    if (press?.id !== event.pointerId) return;
    const rect = heart.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) cancelPress();
  });
  for (const type of ["pointercancel", "pointerleave", "lostpointercapture"]) {
    heart.addEventListener(type, event => {
      if (press?.id === event.pointerId) cancelPress();
    });
  }
  heart.addEventListener("click", event => {
    // Клавиатура и активация кнопки средствами доступности.
    if (event.detail === 0 && !event.pointerType && !press) increment();
  });
  window.addEventListener("blur", cancelPress);
  window.addEventListener("pagehide", cancelPress);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cancelPress();
    else refreshIfChanged();
  });
}

function saveRecord() {
  cancelPress();
  if (!state.current) return toast("Счётчик пуст — сохранять нечего");
  if (state.records.length >= data.MAX_RECORDS) return toast("История заполнена. Создайте резервную копию.");
  const record = { id: data.newId(), ts: new Date().toISOString(), clicks: state.current };
  if (commit(0, [...state.records, record])) toast("Сохранено: " + record.clicks + " кликов");
}

function clearHistory() {
  if (readOnly) {
    if (!source || !confirm("Удалить повреждённые данные без возможности восстановления? Сначала выгрузите их.")) return;
    if (refreshIfChanged()) return;
    try {
      data.removeLegacy(localStorage);
      localStorage.removeItem(data.KEY);
    } catch {
      warn("Не удалось очистить хранилище");
      return;
    }
    load();
  } else {
    if (!state.current && !state.records.length) return toast("История уже пуста");
    if (!confirm("Удалить всю историю сохранений и обнулить счётчик? Отменить это будет нельзя.")) return;
    if (!commit(0, [])) return;
  }
  setStatus("");
  toast("История очищена");
}

function showPage(tab) {
  cancelPress();
  $("toast").classList.remove("show");
  const stats = tab.dataset.page === "statsPage";
  for (const button of document.querySelectorAll(".tab")) {
    button.classList.toggle("active", button === tab);
    button.setAttribute("aria-pressed", String(button === tab));
  }
  $("statsPage").classList.toggle("active", stats);
  $("counterPage").classList.toggle("active", !stats);
  $("bottomBar").classList.toggle("visible", !stats);
  if (stats) renderTable();
}

const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"
});

function renderTable() {
  sortedRecords = [...state.records].sort((a, b) => a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0);
  $("history").hidden = !sortedRecords.length;
  $("empty").hidden = !!sortedRecords.length || readOnly;
  $("sum").textContent = savedTotal;
  $("rows").replaceChildren();
  appendRows();
}

function appendRows() {
  const rows = $("rows");
  const batch = document.createDocumentFragment();
  const start = rows.childElementCount;
  for (const record of sortedRecords.slice(start, start + 100)) {
    const row = document.createElement("tr");
    row.insertCell().textContent = dateFormat.format(new Date(record.ts));
    const count = row.insertCell();
    count.className = "num";
    count.textContent = record.clicks;
    batch.append(row);
  }
  rows.append(batch);
  $("more").hidden = rows.childElementCount >= sortedRecords.length;
}

function download(file) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  setStatus("Запрошено скачивание файла " + file.name);
}

async function exportFile() {
  if (!source) return;
  setStatus("");
  if (!readOnly && !state.records.length) {
    setStatus("Нет данных для экспорта", true);
    return;
  }

  const now = new Date().toISOString();
  const stamp = now.replace(/[-:]/g, "").replace("T", "-").replace(".", "-");
  let file;
  if (readOnly) {
    // Только выбранные ключи истории и счёта. Не интерпретируем повреждённые данные.
    const raw = source.raw ?? JSON.stringify({ records: source.records, current: source.current });
    file = new File([raw], "heart-counter-recovery-" + stamp + ".txt", { type: "text/plain" });
  } else {
    const lines = state.records.map(r => [r.ts, r.clicks, r.id].join(";"));
    file = new File(["HeartCounter v2\n", lines.join("\n"), "\n"],
      "heart-counter-" + stamp + ".txt", { type: "text/plain" });
  }

  const payload = { files: [file] };
  try {
    if (navigator.share && navigator.canShare?.(payload)) {
      await navigator.share(payload);
      setStatus("Файл передан через меню «Поделиться»");
    } else {
      download(file);
    }
  } catch (error) {
    if (error.name === "AbortError") {
      setStatus("Отправка отменена");
    } else if (confirm("Не удалось открыть меню «Поделиться». Скачать файл на устройство?")) {
      download(file);
    } else {
      setStatus("Файл не отправлен", true);
    }
  }
}

function resetImport() {
  pendingImport = null;
  readingFile = null;
  $("importFile").value = "";
  $("fileName").textContent = "";
  $("restoreRow").hidden = true;
  $("restoreCurrent").checked = false;
  $("importBtn").disabled = true;
  $("dropZone").classList.remove("hover");
}

async function selectFile(file) {
  resetImport();
  if (!file) return;
  readingFile = file;
  try {
    const ext = /\.(json|txt)$/i.exec(file.name)?.[1].toLowerCase();
    if (!ext) throw new Error("Выберите файл .json или .txt");
    if (!file.size || file.size > data.MAX_BYTES) throw new Error("Нужен непустой файл до 5 МиБ");
    const text = await file.text();
    if (readingFile !== file || !modal.open) return;
    const backup = data.parseBackup(text, ext);
    const records = data.merge(state.records, backup);
    const added = records.length - state.records.length;
    pendingImport = { records, current: backup.current, added };
    $("fileName").textContent = file.name + " · Новых записей: " + added + " из " + backup.records.length;
    if (backup.current !== undefined && backup.current !== state.current) {
      $("restoreRow").hidden = false;
      $("restoreLabel").textContent = "Восстановить счёт из копии (" + backup.current + ") вместо текущего (" + state.current + ")";
      $("restoreCurrent").checked = !state.current && !state.records.length;
    }
    $("importBtn").disabled = false;
  } catch (error) {
    if (readingFile === file) $("fileName").textContent = error.message || "Ошибка чтения файла";
  }
}

function importPending() {
  if (!pendingImport) return;
  const { current, added, records } = pendingImport;
  const restore = $("restoreCurrent").checked && current !== undefined;
  if ((added || restore) && !commit(restore ? current : state.current, records)) {
    modal.close();
    return;
  }
  modal.close();
  const message = added || restore
    ? "Добавлено записей: " + added + (restore ? ". Счёт восстановлен" : "")
    : "Новых данных нет";
  setStatus(message);
}

function bindImport() {
  $("openImport").addEventListener("click", () => {
    resetImport();
    modal.showModal();
  });
  modal.addEventListener("close", resetImport);
  $("cancelImport").addEventListener("click", () => modal.close());
  $("importBtn").addEventListener("click", importPending);
  $("importFile").addEventListener("change", event => selectFile(event.target.files[0]));
  const zone = $("dropZone");
  zone.addEventListener("click", () => $("importFile").click());
  zone.addEventListener("dragover", event => {
    event.preventDefault();
    zone.classList.add("hover");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("hover"));
  zone.addEventListener("drop", event => {
    event.preventDefault();
    selectFile(event.dataTransfer.files[0]);
  });
}

function registerShell() {
  if (!("serviceWorker" in navigator)) return;
  const local = location.hostname === "127.0.0.1" || location.hostname === "localhost";
  if (location.protocol !== "https:" && !local) return;
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

if (legacyPage && location.protocol !== "file:") {
  // На сайте оба пути используют одно хранилище. У локальных файлов оно может различаться.
  location.replace("./index.html");
} else {
  load();
  $("exportTxt").addEventListener("click", exportFile);
  if (!legacyPage) {
    for (const tab of document.querySelectorAll(".tab")) {
      tab.addEventListener("click", () => showPage(tab));
    }
    $("saveBtn").addEventListener("click", saveRecord);
    $("more").addEventListener("click", appendRows);
    $("clearBtn").addEventListener("click", clearHistory);
    bindHeart();
    bindImport();
    registerShell();
    window.addEventListener("storage", event => {
      if (event.key === null || event.key === data.KEY) refreshIfChanged();
    });
    window.addEventListener("pageshow", event => {
      if (event.persisted) refreshIfChanged();
    });
  }
}
