const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { webcrypto } = require("node:crypto");

// Загружаем обычный браузерный скрипт без сборки и внешних зависимостей.
const script = readFileSync(require.resolve("../data.js"), "utf8");
const data = runInNewContext(script + "\nCounterData", { crypto: webcrypto });
const ts = "2026-12-15T09:00:15.123Z";
const one = { id: data.newId(), ts, clicks: 20 };
const two = { ...one, id: data.newId() };
const copy = { ...data.makeState(3, [one, two]), exportedAt: ts };
const parse = object => data.parseBackup(JSON.stringify(object), "json");

test("V2 сохраняет текущий счёт, точность времени и разные ID одинаковых записей", () => {
  const backup = parse(copy);
  assert.equal(backup.current, 3);
  assert.equal(backup.records[0].ts, ts);
  assert.equal(data.merge([one], backup).length, 2);
  assert.equal(data.merge([one, two], backup).length, 2);
  assert.equal(parse({ ...copy, records: [] }).current, 3);
});

test("конфликт ID не изменяет существующую историю", () => {
  const existing = [{ ...one, clicks: 10 }];
  assert.throws(() => data.merge(existing, parse(copy)), /тем же ID/);
  assert.equal(existing[0].clicks, 10);
  assert.throws(() => parse({ ...copy, records: [one, one] }), /повторяется/);
});

test("старый TXT сохраняет повторы за одну минуту и не удваивает их при повторном импорте", () => {
  const lines = [20, 30, 30].map(n => "15.12.2026 12:00;" + n);
  const old = data.parseBackup("HeartCounter\r\n" + lines.join("\r\n"), "txt");
  const existing = [{ ...one, ts: new Date(2026, 11, 15, 12, 0, 15).toISOString() }];
  const records = data.merge(existing, old);
  assert.equal(records.length, 3);
  assert.equal(records.reduce((sum, r) => sum + r.clicks, 0), 80);
  assert.equal(data.merge(records, old).length, 3);
  assert.equal(new Set(records.map(r => r.id)).size, 3);
});

test("TXT v2 и JSON v2 сопоставляются по ID", () => {
  const txt = data.parseBackup("HeartCounter v2\n" + ts + ";20;" + one.id, "txt");
  assert.equal(data.merge(txt.records, parse(copy)).length, 2);
});

test("невалидные значения отклоняют весь файл", () => {
  for (const clicks of [0, -1, 1.5, 1_000_001, "3", null]) {
    assert.throws(() => parse([one, { ts, clicks }]));
  }
  for (const badDate of ["2026-02-31T12:00:00Z", "2026-01-01", "<b>дата</b>"]) {
    assert.throws(() => parse([{ ts: badDate, clicks: 10 }]));
  }
  for (const invalid of [{ version: 3 }, { app: "other" }, { current: -1 }, { records: [{ ts, clicks: 1 }] }]) {
    assert.throws(() => parse({ ...copy, ...invalid }));
  }
  assert.throws(() => data.parseBackup("HeartCounter\n31.02.2026 12:00;1", "txt"));
  assert.throws(() => data.parseBackup("HeartCounter\n15.12.2026 12:00;1\nошибка", "txt"));
  assert.throws(() => parse(Array(data.MAX_RECORDS + 1).fill(one)), /50 000/);
});

test("миграция и старые JSON сохраняют текущий счёт и историю", () => {
  const legacy = [{ ts, clicks: 20 }];
  const oldKeys = new Map([
    ["heart_counter_records", JSON.stringify(legacy)],
    ["heart_counter_current", "7"]
  ]);
  const storage = {
    getItem: key => oldKeys.get(key) ?? null,
    setItem: (key, value) => oldKeys.set(key, value),
    removeItem: key => oldKeys.delete(key)
  };
  const migrated = data.readState(data.snapshot(storage));
  assert.equal(migrated.current, 7);
  assert.equal(data.merge(migrated.records, parse(legacy)).length, 1);
  assert.equal(data.merge(migrated.records, parse({ app: "heart-counter", records: legacy, exportedAt: ts })).length, 1);
  data.writeState(storage, migrated);
  data.removeLegacy(storage);
  assert.equal(oldKeys.size, 1);
  assert.deepEqual(data.readState(data.snapshot(storage)), migrated);
});

test("сбой единственной записи оставляет прежнее состояние, повреждение не даёт пустую историю", () => {
  const previous = JSON.stringify(data.makeState(50, []));
  let attempts = 0;
  const storage = {
    getItem: () => previous,
    setItem: (key, value) => {
      attempts++;
      assert.equal(key, data.KEY);
      assert.equal(JSON.parse(value).current, 0);
      assert.equal(JSON.parse(value).records[0].clicks, 50);
      throw new Error("QuotaExceededError");
    }
  };
  assert.throws(() => data.writeState(storage, data.makeState(0, [{ ...one, clicks: 50 }])), /Quota/);
  assert.equal(attempts, 1);
  assert.equal(JSON.stringify(data.readState(data.snapshot(storage))), previous);
  assert.throws(() => data.readState({ raw: "{" }));
  assert.throws(() => data.readState({ raw: null, current: "7", records: "{" }));
});
