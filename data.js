"use strict";

// Формат на диске и в резервной копии один. В копии дополнительно есть exportedAt.
const CounterData = (() => {
  const KEY = "heart_counter_state_v2";
  const OLD_RECORDS = "heart_counter_records";
  const OLD_CURRENT = "heart_counter_current";
  const MAX_RECORDS = 50_000;
  const MAX_CLICKS = 1_000_000;
  const MAX_BYTES = 5 * 1024 * 1024;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  function check(condition, message = "Неверный формат данных") {
    if (!condition) throw new Error(message);
  }

  function checkLength(count) {
    check(count <= MAX_RECORDS, "Допустимо не более 50 000 записей в истории");
  }

  function newId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  }

  function timestamp(value) {
    check(typeof value === "string", "Неверный формат даты");
    const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
    check(parts, "Нужна дата ISO 8601 с часовым поясом");
    const local = parts[1] + "." + (parts[2] || "").padEnd(3, "0") + "Z";
    const date = new Date(value);
    // Date может нормализовать несуществующую дату, например 31 февраля.
    check(Number.isFinite(date.getTime()) && new Date(local).toISOString() === local, "Некорректная дата");
    const iso = date.toISOString();
    check(iso.length === 24, "Некорректный год");
    return iso;
  }

  function recordsOf(list, legacy) {
    check(Array.isArray(list));
    checkLength(list.length);
    const ids = new Set();
    return list.map((item, index) => {
      check(item && Number.isSafeInteger(item.clicks) && item.clicks >= 1 && item.clicks <= MAX_CLICKS,
        "Запись " + (index + 1) + " должна содержать от 1 до 1 000 000 целых кликов");
      const ts = timestamp(item.ts);
      if (legacy) return { ts, clicks: item.clicks };
      check(typeof item.id === "string" && UUID.test(item.id), "Некорректный идентификатор записи");
      const id = item.id.toLowerCase();
      check(!ids.has(id), "В копии повторяется идентификатор записи");
      ids.add(id);
      return { id, ts, clicks: item.clicks };
    });
  }

  function makeState(current, records) {
    check(Number.isSafeInteger(current) && current >= 0 && current <= MAX_CLICKS, "Некорректный текущий счёт");
    checkLength(records.length);
    return { app: "heart-counter", version: 2, current, records };
  }

  function decodeState(data) {
    check(data?.app === "heart-counter" && data.version === 2, "Неизвестный формат копии");
    return makeState(data.current, recordsOf(data.records, false));
  }

  function parseText(text) {
    const lines = text.split(/\r?\n/, MAX_RECORDS + 2);
    const header = lines.shift().trim().toLowerCase();
    const legacy = header === "heartcounter";
    check(legacy || header === "heartcounter v2", "Нет заголовка HeartCounter");
    checkLength(lines.length);
    const records = lines.map((line, i) => {
      const match = legacy
        ? /^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2});(\d+)$/.exec(line.trim())
        : /^([^;]+);(\d+);([^;]+)$/.exec(line.trim());
      check(match, "Ошибка в строке " + (i + 2));
      if (!legacy) return { ts: match[1], clicks: Number(match[2]), id: match[3] };
      const [, day, month, year, hour, minute, clicks] = match.map(Number);
      const date = new Date(year, month - 1, day, hour, minute);
      check(date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day &&
        date.getHours() === hour && date.getMinutes() === minute, "Неверная дата в строке " + (i + 2));
      return { ts: date.toISOString(), clicks };
    });
    return { records: recordsOf(records, legacy), legacy, minutes: legacy };
  }

  function parseBackup(text, extension) {
    const content = text.trim();
    let result;
    if (extension === "txt") {
      result = parseText(content);
    } else {
      let data;
      try { data = JSON.parse(content); }
      catch { throw new Error("Не удалось прочитать JSON"); }
      if (data?.version === 2) {
        result = decodeState(data);
        timestamp(data.exportedAt);
      } else {
        check(data && (data.app === undefined || data.app === "heart-counter") &&
          (data.version === undefined || data.version === 1), "Неизвестный формат копии");
        if (data.exportedAt !== undefined) timestamp(data.exportedAt);
        result = { records: recordsOf(Array.isArray(data) ? data : data.records, true), legacy: true };
      }
    }
    check(result.records.length || result.current > 0, "В файле нет данных");
    return result;
  }

  function merge(existing, backup) {
    const added = [];
    if (backup.legacy) {
      // У старых файлов нет ID. Сопоставляем по одному вхождению, в TXT точность до минуты.
      const key = r => (backup.minutes ? r.ts.slice(0, 16) : r.ts) + "/" + r.clicks;
      const available = new Map();
      for (const r of existing) available.set(key(r), (available.get(key(r)) || 0) + 1);
      for (const r of backup.records) {
        const k = key(r);
        if (available.get(k)) available.set(k, available.get(k) - 1);
        else added.push({ id: newId(), ...r });
      }
    } else {
      const byId = new Map(existing.map(r => [r.id, r]));
      for (const r of backup.records) {
        const previous = byId.get(r.id);
        if (!previous) added.push(r);
        else check(previous.ts === r.ts && previous.clicks === r.clicks,
          "В истории есть запись с тем же ID и другими данными. Импорт отменён.");
      }
    }
    checkLength(existing.length + added.length);
    return existing.concat(added);
  }

  function snapshot(storage) {
    const raw = storage.getItem(KEY);
    if (raw !== null) return { raw };
    return { raw, records: storage.getItem(OLD_RECORDS), current: storage.getItem(OLD_CURRENT) };
  }

  function readState(source) {
    if (source.raw !== null) return decodeState(JSON.parse(source.raw));
    const { records, current } = source;
    check(current === null || /^\d+$/.test(current));
    const legacy = recordsOf(JSON.parse(records ?? "[]"), true);
    return makeState(Number(current), merge([], { records: legacy, legacy: true }));
  }

  function writeState(storage, state) {
    const raw = JSON.stringify(state);
    storage.setItem(KEY, raw);
    return { raw };
  }

  // Удаляем исходные данные только после успешной записи новой версии.
  function removeLegacy(storage) {
    storage.removeItem(OLD_RECORDS);
    storage.removeItem(OLD_CURRENT);
  }

  return { KEY, MAX_BYTES, MAX_CLICKS, MAX_RECORDS, newId, makeState, parseBackup, merge,
    snapshot, readState, writeState, removeLegacy };
})();
