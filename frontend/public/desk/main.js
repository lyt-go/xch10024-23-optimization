import { $, list, action, notify } from "./client.js";
import {
  openNotebook,
  listObservations,
  listReviews,
  loadDraft,
  persistDraft,
  createDraft,
  commitDraft,
  createReview,
} from "./notebook.js";

// 本机数据库（观察日志 + 复核结果）。所有处理函数共享同一个连接。
const dbPromise = openNotebook();

// mode:
//  - "edit"     当前表单绑定一条仍可续做的草稿（localStorage）
//  - "accepted" 恢复出的草稿与 IndexedDB 中已受理记录同编号，表单用于幂等核对
let draft = loadDraft() ?? createDraft();
let mode = "edit";
let linkedRecord = null;
let observations = [];
let reviews = [];

const form = $("form");
const siteInput = $("site");
const noteInput = $("note");
const locationLine = $("location");
const recovery = $("recovery");
const recoveryDetail = $("recovery-detail");
const draftState = $("draft-state");

function formatTime(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleString("zh-CN", { hour12: false });
}

function coordinates(point) {
  return point
    ? `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}（±${
        point.accuracy == null ? "?" : Math.round(point.accuracy)
      } 米）`
    : "尚未定位";
}

function hydrateForm() {
  siteInput.value = draft.site || "";
  noteInput.value = draft.note || "";
  locationLine.textContent = coordinates(draft.point);
}

function syncFormToDraft() {
  draft.site = siteInput.value;
  draft.note = noteInput.value;
}

function renderDraftState() {
  form.dataset.draftId = draft.id;
  form.dataset.mode = mode;
  if (mode === "accepted" && linkedRecord) {
    draftState.dataset.state = "accepted";
    draftState.textContent = `已关联受理记录，保存编号 ${linkedRecord.id}`;
  } else {
    draftState.dataset.state = "editing";
    draftState.textContent = "未提交草稿已自动保存在本机，退出或重开后可继续编辑（不会进入 JSON 日志）";
  }
}

// 渲染“退出前保存可能已落地”的对账面板。
function renderRecovery(record) {
  recovery.hidden = false;
  recovery.dataset.recordId = record.id;
  recoveryDetail.replaceChildren();

  const lead = document.createElement("p");
  lead.className = "recovery-lead";
  lead.textContent = `重开后已核对本机日志：「${record.site}」这笔退出前的保存已经受理。`;

  const idLine = document.createElement("p");
  idLine.className = "recovery-meta";
  const idCode = document.createElement("code");
  idCode.className = "linked-record-id";
  idCode.dataset.recordId = record.id;
  idCode.textContent = record.id;
  idLine.append("原保存编号：", idCode);

  const timeLine = document.createElement("p");
  timeLine.className = "recovery-meta";
  timeLine.textContent = `观察时刻：${formatTime(record.created)}`;

  const pointLine = document.createElement("p");
  pointLine.className = "recovery-meta";
  pointLine.textContent = `记录坐标：${coordinates(record.point)}`;

  const hint = document.createElement("p");
  hint.className = "recovery-hint";
  hint.textContent =
    "按原内容再次点击“保存到本机”只会做幂等核对：不会改变观察时刻与定位，也不会多出一条记录。";

  recoveryDetail.append(lead, idLine, timeLine, pointLine, hint);
}

function hideRecovery() {
  recovery.hidden = true;
  recovery.dataset.recordId = "";
  recoveryDetail.replaceChildren();
}

// 进入“已受理草稿”核对模式（中断重开对账命中）。
function enterAcceptedMode(record) {
  mode = "accepted";
  linkedRecord = record;
  draft.id = record.id;
  draft.phase = "accepted";
  renderRecovery(record);
  renderDraftState();
}

// 清空表单并切换到一条全新的可编辑草稿（正常保存成功后的清理，或用户主动开始新观察）。
function rotateToFreshDraft() {
  draft = createDraft();
  mode = "edit";
  linkedRecord = null;
  form.reset();
  locationLine.textContent = coordinates(null);
  hideRecovery();
  hydrateForm();
  renderDraftState();
  try {
    persistDraft(draft);
  } catch {
    notify("草稿写入失败，请检查本机可用空间", true);
  }
}

// 用户在已受理内容上继续输入/定位时，把当前表单内容带进一条新草稿（南坡续做场景）。
function beginNewDraftCarryingForm() {
  const carriedSite = siteInput.value;
  const carriedNote = noteInput.value;
  const carriedPoint = draft.point;
  draft = createDraft();
  draft.site = carriedSite;
  draft.note = carriedNote;
  draft.point = carriedPoint;
  mode = "edit";
  linkedRecord = null;
  hideRecovery();
  locationLine.textContent = coordinates(draft.point);
  renderDraftState();
  try {
    persistDraft(draft);
  } catch {
    notify("草稿写入失败，请检查本机可用空间", true);
  }
}

function flushDraft() {
  // 已受理核对模式下保留与日志同编号的草稿本体，重开仍可对账；
  // 编辑模式下把表单最新内容落盘（关页前填入的南坡位置/备注由此保留）。
  if (mode === "edit") {
    syncFormToDraft();
  }
  try {
    persistDraft(draft);
  } catch {
    /* 退出阶段写入失败无法提示，下次打开按存储实际内容对账 */
  }
}

form.addEventListener("input", () => {
  if (mode === "accepted") beginNewDraftCarryingForm();
  syncFormToDraft();
  try {
    persistDraft(draft);
  } catch {
    notify("草稿写入失败，请检查本机可用空间", true);
  }
  renderDraftState();
});
window.addEventListener("pagehide", flushDraft);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushDraft();
});

action($("locate"), "click", async () => {
  if (!navigator.geolocation) throw new Error("此设备无法定位，可以手工填写点位");
  if (mode === "accepted") beginNewDraftCarryingForm();
  const activeDraft = draft;
  const position = await new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      timeout: 10000,
      enableHighAccuracy: true,
    }),
  );
  if (activeDraft !== draft) return; // 定位期间草稿已轮转
  draft.point = {
    lat: position.coords.latitude,
    lon: position.coords.longitude,
    accuracy: position.coords.accuracy,
  };
  locationLine.textContent = coordinates(draft.point);
  persistDraft(draft);
  renderDraftState();
  notify("定位已加入草稿");
});

function renderLog(rows) {
  list(
    rows,
    (el, row) => {
      el.dataset.id = row.id;

      const title = document.createElement("strong");
      title.className = "obs-title";
      title.textContent = row.site;
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = "已受理";
      title.append(document.createTextNode(" "), badge);

      const text = document.createElement("p");
      text.className = "obs-note";
      text.textContent = row.note;

      const meta = document.createElement("small");
      meta.className = "obs-meta";
      const idCode = document.createElement("code");
      idCode.className = "record-id";
      idCode.dataset.recordId = row.id;
      idCode.textContent = row.id;
      meta.append(
        "保存编号 ",
        idCode,
        document.createTextNode(` · ${formatTime(row.created)} · ${coordinates(row.point)}`),
      );

      const reviewButton = document.createElement("button");
      reviewButton.type = "button";
      reviewButton.className = "secondary review-trigger";
      reviewButton.dataset.reviewId = row.id;
      reviewButton.textContent = "用此记录复核";

      el.append(title, text, meta, reviewButton);
    },
    "本机尚无观察记录。",
  );
}

function renderReviewOptions(rows) {
  const select = $("review-record");
  const previous = select.value;
  select.replaceChildren();

  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "请选择已保存的观察记录…";
  select.append(placeholder);

  for (const row of rows) {
    const option = document.createElement("option");
    option.value = row.id;
    option.textContent = `${row.site}｜保存编号 ${row.id}｜${formatTime(row.created)}`;
    select.append(option);
  }

  select.value = [...select.options].some((option) => option.value === previous)
    ? previous
    : "";
  $("review-count").textContent = `可复核记录 ${rows.length} 条（仅限已保存并取得编号的观察）`;
}

function renderReviews(rows) {
  const container = $("reviews");
  container.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "empty-hint";
    empty.textContent = "还没有复核结果。选择一条本机已受理观察即可完成复核。";
    container.append(empty);
    return;
  }
  for (const review of rows) {
    const article = document.createElement("article");
    article.dataset.reviewId = review.id;

    const title = document.createElement("strong");
    title.className = "review-title";
    title.textContent = `日志复核 · ${review.site || "观察记录"}`;

    const body = document.createElement("p");
    body.className = "review-note";
    body.textContent = review.note;

    const meta = document.createElement("small");
    meta.className = "review-meta";
    const refCode = document.createElement("code");
    refCode.className = "ref-record-id";
    refCode.dataset.observationId = review.observationId;
    refCode.textContent = review.observationId;
    meta.append(
      `复核人：${review.reviewer} · ${formatTime(review.createdAt)} · 引用观察保存编号：`,
      refCode,
    );

    article.append(title, body, meta);
    container.append(article);
  }
}

async function renderAll(db) {
  observations = await listObservations(db);
  reviews = await listReviews(db);
  renderLog(observations);
  renderReviewOptions(observations);
  renderReviews(reviews);
}

// 提交保存：编辑模式走“意图落盘 -> 幂等写入 -> 清理轮转”；
// 已受理核对模式只做同编号对账，绝不覆盖确认日志。
action(form, "submit", async () => {
  syncFormToDraft();
  if (!draft.site.trim() || !draft.note.trim()) {
    throw new Error("请填写点位和笔记");
  }
  const db = await dbPromise;

  if (mode === "accepted" && linkedRecord) {
    const { record } = await commitDraft(db, draft);
    linkedRecord = record;
    draft.id = record.id;
    renderRecovery(record);
    renderDraftState();
    await renderAll(db);
    notify(
      `该观察已受理（保存编号 ${record.id}）：按原内容再次保存仅完成核对，` +
        "观察时刻与定位未改变，也未新增记录",
    );
    return;
  }

  // 第一次保存尝试即固定观察时刻；先把 saving 意图写入 localStorage，
  // 这样“已写入但提示/清理前退出”的现场重开后可凭编号对账。
  if (!draft.observedAt) draft.observedAt = new Date().toISOString();
  draft.phase = "saving";
  try {
    persistDraft(draft);
  } catch {
    /* 草稿意图写失败仍尝试 IndexedDB 写入；编号对账不受影响 */
  }

  const { record, duplicated } = await commitDraft(db, draft);

  // 写入已受理：立刻清理活动草稿并轮转新草稿，把冲突窗口缩到同步代码内。
  rotateToFreshDraft();
  await renderAll(db);
  if (duplicated) {
    notify(`该保存编号已在本机日志中，已按原记录核对（编号 ${record.id}），未重复登记`);
  } else {
    // 保留原有成功提示文案；保存编号同时持久展示在日志列表与复核下拉中。
    notify("已保存在这台设备");
  }
});

$("start-new").addEventListener("click", () => rotateToFreshDraft());

// 日志列表中每条观察都带“用此记录复核”入口。
$("items").addEventListener("click", (event) => {
  const button = event.target.closest("button.review-trigger");
  if (!button) return;
  const recordId = button.dataset.reviewId;
  const select = $("review-record");
  if (![...select.options].some((option) => option.value === recordId)) {
    notify("该记录尚未取得可用编号，不能复核", true);
    return;
  }
  select.value = recordId;
  $("review-section").scrollIntoView({ behavior: "smooth", block: "start" });
  $("reviewer").focus();
  notify(`已选择观察保存编号 ${recordId}，请填写复核人员与修订说明`);
});

action($("review-form"), "submit", async () => {
  const observationId = $("review-record").value;
  const reviewer = $("reviewer").value;
  const note = $("review-note").value;
  if (!observationId) {
    throw new Error("请先选择一条已保存的观察记录；仍在编辑的草稿没有可用编号，不能完成复核");
  }
  if (!reviewer.trim()) throw new Error("请填写复核人员");
  if (!note.trim()) throw new Error("请填写修订说明");

  const db = await dbPromise;
  const review = await createReview(db, { observationId, reviewer, note });
  $("review-form").reset();
  $("review-record").value = "";
  reviews = await listReviews(db);
  renderReviews(reviews);
  notify(`复核已完成，复核结果已引用该观察的原保存编号 ${review.observationId}`);
});

action($("export"), "click", async () => {
  const db = await dbPromise;
  // 只导出 IndexedDB 中已受理观察；localStorage 里的未确认草稿不会出现在 JSON 中。
  const rows = await listObservations(db);
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(rows, null, 2)], { type: "application/json" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "field-notebook.json";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  notify(`已导出 ${rows.length} 条本机观察日志（未提交草稿不含在内）`);
});

async function boot() {
  const db = await dbPromise;
  observations = await listObservations(db);
  reviews = await listReviews(db);

  hydrateForm();

  // 关键对账：恢复出的草稿若与已受理日志同编号，说明上次写后清理/提示未完成。
  const linked = observations.find((row) => row.id === draft.id) || null;
  if (linked) {
    enterAcceptedMode(linked);
  } else {
    mode = "edit";
    renderDraftState();
  }

  renderLog(observations);
  renderReviewOptions(observations);
  renderReviews(reviews);
}

const bootPromise = boot().catch((error) => {
  notify(error?.message || "工作台初始化失败，请重开页面", true);
  throw error;
});

// 便于自动化核对与外部测试读取本机状态（不改变任何 UI 行为）。
window.FieldNotebook = {
  ready: bootPromise,
  async observations() {
    const db = await dbPromise;
    return listObservations(db);
  },
  async reviews() {
    const db = await dbPromise;
    return listReviews(db);
  },
  currentDraft() {
    return { ...draft, point: draft.point ? { ...draft.point } : null };
  },
  async addReview(input) {
    const db = await dbPromise;
    const review = await createReview(db, input);
    reviews = await listReviews(db);
    renderReviews(reviews);
    return review;
  },
};

if ("serviceWorker" in navigator)
  navigator.serviceWorker
    .register("./sw.js")
    .catch(() => notify("离线启动未就绪，请联网重开一次", true));
