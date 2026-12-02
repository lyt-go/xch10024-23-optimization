// 野簿 · 手机工作台本机数据层
//
// 两类数据严格分开：
// 1. 已受理的现场观察 / 日志复核结果 -> IndexedDB（刷新、重开都在，观察会进入 JSON 导出）
// 2. 尚未提交的续做草稿 -> localStorage（可继续编辑，绝不提前进入 JSON 日志）
//
// 草稿的 id 在首次建立时生成，并作为第一次保存尝试的“观察保存编号”。
// 保存写入与草稿清理之间如果发生退出，重开后用该编号对账：
//   - 日志里已有同编号记录 => 这笔已受理，再次保存是幂等核对，不覆盖时刻/坐标、不新增；
//   - 日志里没有 => 上次写入未落地，草稿原样续做，重试沿用同一编号与观察时刻。

export const DB_NAME = "field-notebook-v1";
export const DB_VERSION = 2;
export const OBS_STORE = "observations";
export const REVIEW_STORE = "reviews";
export const DRAFT_KEY = "field-notebook-draft";

export function uuid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function openNotebook() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      // 旧版本只有 observations；升级时补齐复核表，已有观察数据原样保留。
      if (!db.objectStoreNames.contains(OBS_STORE)) {
        db.createObjectStore(OBS_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(REVIEW_STORE)) {
        db.createObjectStore(REVIEW_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error || new Error("本机数据库不可用，请换浏览器或释放存储空间"));
  });
}

function asPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("本机存储读取失败"));
  });
}

export async function getAllRows(db, storeName) {
  const tx = db.transaction(storeName, "readonly");
  return asPromise(tx.objectStore(storeName).getAll());
}

export async function getRow(db, storeName, id) {
  const tx = db.transaction(storeName, "readonly");
  return asPromise(tx.objectStore(storeName).get(id));
}

export async function putRow(db, storeName, row) {
  const tx = db.transaction(storeName, "readwrite");
  tx.objectStore(storeName).put(row);
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error("本机存储写入被中止"));
    tx.onerror = () => reject(tx.error || new Error("本机存储写入失败"));
  });
}

function byNewest(a, b) {
  const ta = String(a.created || a.createdAt || "").localeCompare(
    String(b.created || b.createdAt || ""),
  );
  return ta !== 0 ? -ta : String(b.id || "").localeCompare(String(a.id || ""));
}

export function listObservations(db) {
  return getAllRows(db, OBS_STORE).then((rows) => rows.sort(byNewest));
}

export function listReviews(db) {
  return getAllRows(db, REVIEW_STORE).then((rows) =>
    rows.sort((a, b) =>
      String(b.createdAt || "").localeCompare(String(a.createdAt || "")),
    ),
  );
}

// ---------------- 草稿（localStorage） ----------------

export function createDraft() {
  const now = new Date().toISOString();
  return {
    version: 2,
    id: uuid(),
    site: "",
    note: "",
    point: null,
    // 草稿建立时刻（仅用于草稿元数据）
    draftCreatedAt: now,
    updatedAt: now,
    // 首次点击保存时固定的观察时刻；中断重试与幂等核对都沿用它
    observedAt: null,
    // editing：仍在编辑；saving：已发起写入；accepted：已与日志记录关联
    phase: "editing",
  };
}

function normalizePoint(point) {
  if (!point || typeof point !== "object") return null;
  if (typeof point.lat !== "number" || typeof point.lon !== "number") return null;
  return {
    lat: point.lat,
    lon: point.lon,
    accuracy: typeof point.accuracy === "number" ? point.accuracy : null,
  };
}

// 兼容旧版草稿形状 { id, point, site, note }（退出中断时可能正留在 localStorage）。
export function normalizeDraft(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" && raw.id ? raw.id : uuid();
  return {
    version: 2,
    id,
    site: typeof raw.site === "string" ? raw.site : "",
    note: typeof raw.note === "string" ? raw.note : "",
    point: normalizePoint(raw.point),
    draftCreatedAt:
      typeof raw.draftCreatedAt === "string"
        ? raw.draftCreatedAt
        : typeof raw.createdAt === "string"
          ? raw.createdAt
          : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
    observedAt:
      typeof raw.observedAt === "string"
        ? raw.observedAt
        : typeof raw.observedTime === "string"
          ? raw.observedTime
          : null,
    phase: ["editing", "saving", "accepted"].includes(raw.phase) ? raw.phase : "editing",
  };
}

export function loadDraft() {
  let text = null;
  try {
    text = localStorage.getItem(DRAFT_KEY);
  } catch {
    return null;
  }
  if (!text) return null;
  try {
    return normalizeDraft(JSON.parse(text));
  } catch {
    return null;
  }
}

export function persistDraft(draft) {
  draft.updatedAt = new Date().toISOString();
  localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
}

// ---------------- 保存与复核的业务规则 ----------------

/**
 * 把草稿受理为观察日志。
 * 若同编号记录已存在（典型：IndexedDB 写入已完成，但成功提示/草稿清理前退出），
 * 直接返回原记录并标记 duplicated —— 不覆盖 created/point，不写第二条。
 */
export async function commitDraft(db, draft) {
  const existing = await getRow(db, OBS_STORE, draft.id);
  if (existing) {
    return { record: existing, duplicated: true };
  }
  const now = new Date().toISOString();
  const record = {
    id: draft.id,
    site: draft.site.trim(),
    note: draft.note.trim(),
    point: draft.point ?? null,
    // 观察时刻在第一次保存尝试时固定；这里只在缺失时兜底
    created: draft.observedAt || now,
    savedAt: now,
  };
  await putRow(db, OBS_STORE, record);
  return { record, duplicated: false };
}

/**
 * 完成日志复核。只接受 IndexedDB 中已受理的观察编号；
 * 仍在编辑的草稿没有编号，一律拒绝，复核结果必须引用原观察保存编号。
 */
export async function createReview(db, { observationId, reviewer, note }) {
  const observation = await getRow(db, OBS_STORE, observationId);
  if (!observation) {
    const error = new Error(
      "所选记录还不是本机已受理的观察：草稿保存后才会取得可用编号，不能用未完成草稿复核",
    );
    error.code = "DRAFT_NOT_ACCEPTED";
    throw error;
  }
  const review = {
    id: uuid(),
    observationId: observation.id,
    site: observation.site,
    reviewer: reviewer.trim(),
    note: note.trim(),
    status: "已确认",
    createdAt: new Date().toISOString(),
  };
  await putRow(db, REVIEW_STORE, review);
  return review;
}
