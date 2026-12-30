// 나눔의 집 정산프로그램 : 동작 코드 (URL과 key는 index.html 에서 수정)
"use strict";

const app = document.getElementById("app");
const PROGRAMS = [
  { name: "경로식당", css: "restaurant", subsidy: true },
  { name: "식사배달", css: "delivery", subsidy: true },
  { name: "후원금", css: "donation", subsidy: false },
];
let db = null;
let periods = [];
let period = null;

// ---------- 공통 도구 ----------
const won = (n) => Number(n || 0).toLocaleString("ko-KR");
const digits = (s) => String(s).replace(/[^0-9]/g, "");
const halfName = (p) => `${p.year}년 ${p.half === 1 ? "상반기" : "하반기"}`;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pad = (n) => String(n).padStart(2, "0");
const dmy = (iso) => { const d = new Date(iso); return `${pad(d.getDate())} - ${pad(d.getMonth() + 1)} - ${d.getFullYear()}`; };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// 금액 칸에 콤마 넣기 (커서는 제자리에 유지)
function formatAmount(input) {
  const after = digits(input.value.slice(input.selectionStart)).length;
  const raw = Number(digits(input.value).slice(0, 12));
  input.value = raw ? won(raw) : "";
  let pos = input.value.length;
  for (let seen = 0; pos > 0 && seen < after; pos--) if (/\d/.test(input.value[pos - 1])) seen++;
  input.setSelectionRange(pos, pos);
}

function newId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

// 팝업: 누른 버튼의 value를 돌려줌 (Esc로 닫으면 "")
// validate(d)가 false를 돌려주면 팝업을 닫지 않음
function popup(title, body, buttons, { wide = false, setup, validate } = {}) {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = wide ? "wide" : "";
    d.setAttribute("aria-label", title);
    d.innerHTML = `<form method="dialog"><h2>${esc(title)}</h2><div class="popup-body">${body}</div>
      <div class="actions">${buttons.map(([value, label, css]) => `<button value="${value}" class="${css || "btn-plain"}">${label}</button>`).join("")}</div></form>`;
    d.querySelector("form").onsubmit = (e) => { if (validate && e.submitter?.value && !validate(d)) e.preventDefault(); };
    d.onclose = () => { d.remove(); resolve(d.returnValue); };
    document.body.append(d);
    d.showModal();
    setup?.(d);
  });
}

// 필요할 때만 다른 파일 불러오기 (서류 출력용)
const loadedScripts = {};
function loadScript(src) {
  return loadedScripts[src] ??= new Promise((resolve, reject) => {
    const el = document.createElement("script");
    el.src = src;
    el.onload = resolve;
    el.onerror = () => { delete loadedScripts[src]; el.remove(); reject(new Error(`필요한 파일을 불러오지 못했습니다: ${src.split("/").pop()}. 인터넷 연결과 폴더의 파일을 확인해 주세요.`)); };
    document.head.append(el);
  });
}

function koreanError(error) {
  const m = String(error?.message || error);
  if (/invalid login credentials/i.test(m)) return "ID(이메일) 또는 비밀번호가 맞지 않습니다.";
  if (/email not confirmed/i.test(m)) return "이메일 확인이 안 된 계정입니다. Supabase의 Users 화면에서 확인 처리해 주세요.";
  if (/rate limit|too many/i.test(m)) return "시도가 너무 많았습니다. 잠시 후 다시 해주세요.";
  if (/failed to fetch|networkerror|load failed/i.test(m)) return "서버에 연결할 수 없습니다. 인터넷 연결과 index.html의 Project URL을 확인해 주세요.";
  if (/jwt|row-level security|permission denied/i.test(m)) return "로그인이 만료되었거나 권한이 없습니다. 임시저장을 누른 뒤 새로고침하여 다시 로그인해 주세요.";
  if (/transactions_pkey/.test(m)) return "이미 저장된 내역입니다. 처음으로 돌아가 총지출을 확인한 뒤, 이 화면의 항목은 선택삭제해 주세요.";
  if (/api key/i.test(m)) return "index.html의 Publishable key가 맞지 않습니다.";
  if (/^[가-힣]/.test(m)) return m;
  return `오류가 발생했습니다: ${m}`;
}

function check({ data, error }) {
  if (error) throw error;
  return data;
}

// 오류가 나도 화면이 멈추지 않도록 감싸기
async function safely(task) {
  try { await task(); } catch (e) {
    app.innerHTML = `<p class="message" role="alert">${esc(koreanError(e))}</p>
      <p style="margin-top:16px"><button class="btn-plain" id="retry">다시 시도</button></p>`;
    document.getElementById("retry").onclick = () => location.reload();
  }
}

// ---------- 연결 설정 확인 ----------
function setupProblem() {
  if (!window.supabase) return "Supabase 프로그램을 불러오지 못했습니다. 인터넷 연결을 확인하고 새로고침해 주세요.";
  if (!/^https?:\/\//.test(SUPABASE_URL.trim())) return "index.html 위쪽의 SUPABASE_URL 자리에 Project URL을 넣어 주세요.";
  const key = SUPABASE_KEY.trim();
  let role = "";
  try { role = JSON.parse(atob(key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role; } catch { /* 새 형식 key */ }
  if (key.startsWith("sb_secret_") || role === "service_role")
    return "비밀 키(secret key)가 들어 있습니다. 지금 지우고 Publishable key로 바꿔 주세요. 이미 GitHub에 올렸다면 Supabase에서 그 비밀 키를 폐기해야 합니다.";
  if (!/^[\x21-\x7e]+$/.test(key)) return "index.html 위쪽의 SUPABASE_KEY 자리에 Publishable key를 넣어 주세요.";
  return "";
}

// ---------- 1. 로그인 ----------
function showLogin(notice = "") {
  const now = new Date();
  const p = now.getFullYear() < 2027 ? { year: 2027, half: 1 } : { year: now.getFullYear(), half: now.getMonth() < 6 ? 1 : 2 };
  const problem = setupProblem();
  app.innerHTML = `
    <section class="login">
      <p>${halfName(p)}</p>
      <h1>나눔의 집 정산프로그램</h1>
      <p class="church">계림동 성당</p>
      <form id="login">
        <label class="field"><span>ID:</span><input name="email" type="email" autocomplete="username" placeholder="이메일" required></label>
        <label class="field"><span>PW:</span><input name="password" type="password" autocomplete="current-password" required></label>
        <button class="btn-primary" ${problem ? "disabled" : ""}>로그인</button>
        <p class="message" role="alert" ${problem || notice ? "" : "hidden"}>${esc(problem || notice)}</p>
      </form>
    </section>`;
  const form = document.getElementById("login");
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = form.querySelector("button"), message = form.querySelector(".message");
    button.disabled = true; button.textContent = "로그인 중…"; message.hidden = true;
    try {
      check(await db.auth.signInWithPassword({ email: form.email.value.trim(), password: form.password.value }));
      await enter();
    } catch (e) {
      message.textContent = koreanError(e); message.hidden = false;
      button.disabled = false; button.textContent = "로그인";
    }
  };
}

async function logout(notice) {
  await db.auth.signOut({ scope: "local" });
  period = null;
  showLogin(notice);
}

// 로그인 직후: 허가 확인 → 보조금이 없으면 입력 화면, 있으면 메인
async function enter() {
  if (!check(await db.rpc("is_member")))
    return logout("사용 허가가 없는 계정입니다. Supabase에서 02_사용자허가.sql 을 실행해 주세요.");
  periods = check(await db.from("periods").select("*").order("start_date", { ascending: false }));
  if (!periods.length) throw new Error("정산 기간이 없습니다. 01_DB설정.sql 을 확인해 주세요.");
  const t = today();
  period = periods.find((p) => p.start_date <= t && t <= p.end_date) || periods[0];
  const budgets = await loadBudgets();
  if (budgets.every((b) => b.amount === 0)) showBudget(budgets); else await showHome();
}

// ---------- 2. 보조금 입력 ----------
const loadBudgets = async () => check(await db.from("budgets").select("program, amount").eq("period_id", period.id));

function showBudget(budgets) {
  const amountOf = (name) => budgets.find((b) => b.program === name)?.amount || 0;
  const first = budgets.every((b) => b.amount === 0);
  const subsidies = PROGRAMS.filter((p) => p.subsidy);
  app.innerHTML = `
    <section class="budget">
      <header class="topbar"><div><p class="muted">${halfName(period)}</p><h1>보조금 입력</h1></div></header>
      <p>경로식당과 식사배달의 보조금 총액을 입력해 주세요. 이 금액이 모든 계산의 기준이 됩니다.</p>
      <form id="budget">
        ${subsidies.map((p) => `
          <div class="box ${p.css}">
            <div class="row"><label for="b-${p.css}">${p.name}:</label>
              <input id="b-${p.css}" inputmode="numeric" autocomplete="off" placeholder="0" value="${amountOf(p.name) ? won(amountOf(p.name)) : ""}"><span>원</span></div>
            <p class="split" id="s-${p.css}"></p>
          </div>`).join("")}
        <p class="muted">운영비는 보조금 총액의 15%를 초과할 수 없습니다.</p>
        <p class="message" role="alert" hidden></p>
        <div class="actions">
          <button class="btn-primary">저장하기</button>
          <button type="button" class="btn-plain" id="cancel">${first ? "나중에 입력" : "취소"}</button>
        </div>
      </form>
    </section>`;
  const form = document.getElementById("budget");
  const valueOf = (p) => Number(digits(document.getElementById(`b-${p.css}`).value));
  for (const p of subsidies) {
    const input = document.getElementById(`b-${p.css}`);
    const showSplit = () => {
      const total = valueOf(p), operating = Math.round(total * 15 / 100);
      document.getElementById(`s-${p.css}`).textContent = `주부식비 85%: ${won(total - operating)}원 · 운영비 15%: ${won(operating)}원`;
    };
    input.oninput = () => { formatAmount(input); showSplit(); };
    showSplit();
  }
  document.getElementById("cancel").onclick = () => safely(showHome);
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = form.querySelector(".btn-primary"), message = form.querySelector(".message");
    const missing = subsidies.filter((p) => !valueOf(p)).map((p) => p.name);
    if (missing.length) { message.textContent = `${missing.join(", ")} 보조금을 입력해 주세요.`; message.hidden = false; return; }
    button.disabled = true; message.hidden = true;
    try {
      check(await db.from("budgets").upsert(subsidies.map((p) => ({
        period_id: period.id, program: p.name, amount: valueOf(p), updated_at: new Date().toISOString(),
      }))));
    } catch (e) {
      message.textContent = koreanError(e); message.hidden = false; button.disabled = false; return;
    }
    await safely(() => showHome("보조금을 저장했습니다."));
  };
}

// ---------- 3. 메인 화면 ----------
async function showHome(notice = "") {
  const rows = check(await db.from("v_summary").select("*").eq("period_id", period.id));
  const updated = rows.map((r) => r.last_updated).filter(Boolean).sort().pop();
  const pct = (v) => (v === null || v === undefined ? "" : ` <small>(${v}%)</small>`);
  const line = (label, amount, percent, over) =>
    `<div><dt>${label}</dt><dd class="${over ? "over" : ""}">${won(amount)}원${pct(percent)}</dd></div>`;

  app.innerHTML = `
    <header class="topbar">
      <div><h1>${halfName(period)} 정산</h1><p class="muted">update: ${updated ? dmy(updated) : "입력된 내역 없음"}</p></div>
      <div class="actions">
        ${periods.length > 1 ? `<select id="period" aria-label="정산 기간">${periods.map((p) => `<option value="${p.id}" ${p.id === period.id ? "selected" : ""}>${halfName(p)}</option>`).join("")}</select>` : ""}
        <button class="btn-plain" id="edit-budget">보조금 입력</button>
        <button class="btn-plain" id="logout">로그아웃</button>
      </div>
    </header>
    ${notice ? `<p class="message ok" role="status" style="margin-bottom:16px">${esc(notice)}</p>` : ""}
    <div class="cards">
      ${PROGRAMS.map((p) => {
        const r = rows.find((x) => x.program === p.name) || {};
        const buttons = ["입력하기", "세부내역보기"].concat(p.subsidy ? ["월별누적계획"] : []);
        return `<section class="program">
          <div class="card ${p.css}">
            <h2>${p.name}</h2>
            <h3>요약</h3>
            <dl>${line("총수입", r.income)}${line("총지출", r.spent, r.spent_pct, r.balance < 0)}${line("잔액", r.balance, null, r.balance < 0)}</dl>
            ${p.subsidy ? `<h3>비목별</h3>
            <dl>${line("주부식비", r.food, r.food_pct)}${line("운영비", r.operating, r.operating_pct, r.operating_over)}</dl>
            ${r.operating_over ? `<p class="message">운영비가 보조금 총액의 15%를 넘었습니다.</p>` : ""}` : ""}
          </div>
          ${buttons.map((b) => `<button class="${p.css}-btn" data-go="${b}" data-program="${p.name}">${b}</button>`).join("")}
        </section>`;
      }).join("")}
    </div>`;
  document.getElementById("logout").onclick = () => safely(() => logout());
  const screens = { 입력하기: showInput, 세부내역보기: showDetail, 월별누적계획: showMonthly };
  app.querySelectorAll("[data-go]").forEach((b) => {
    b.onclick = () => safely(async () => screens[b.dataset.go](PROGRAMS.find((p) => p.name === b.dataset.program)));
  });
  document.getElementById("edit-budget").onclick = () => safely(async () => showBudget(await loadBudgets()));
  const select = document.getElementById("period");
  if (select) select.onchange = () => { period = periods.find((p) => p.id === Number(select.value)); safely(showHome); };
}

// ---------- 4~6. 입력 화면 (경로식당, 식사배달, 후원금) ----------
let hasUnsaved = () => false;
window.addEventListener("beforeunload", (e) => { if (hasUnsaved()) e.preventDefault(); });

// 사업별 입력 칸. 후원금은 비목을 직접 쓰고, 제목 없이 "내역" 한 칸만 사용
function inputFields(program) {
  const text = (key, label, required) => ({ key, label, required, type: "text" });
  return [
    program.subsidy ? { key: "category", label: "비목", required: true, options: ["주부식비", "운영비"] } : text("category", "비목", true),
    { key: "tx_date", label: "일자", required: true, type: "date" },
    { key: "flow", label: "구분", required: true, options: ["지출", "수입"] },
    { key: "amount", label: "금액", required: true, type: "amount" },
    ...(program.subsidy ? [text("title", "제목", true), text("content", "내용", true)] : [text("content", "내역", true)]),
    { key: "method", label: "거래방법", options: ["직불카드", "계좌이체"] },
    text("vendor", "거래처", true),
    text("note", "비고"),
  ];
}

// 입력 칸 하나 만들기 (입력 화면과 수정 팝업에서 함께 사용)
function control(f, value, label) {
  const attrs = `data-key="${f.key}" aria-label="${label}"`;
  if (f.options) {
    const first = f.key === "flow" ? "" : `<option value="">선택</option>`;
    return `<select ${attrs}>${first}${f.options.map((o) => `<option ${value === o ? "selected" : ""}>${o}</option>`).join("")}</select>`;
  }
  const extra = f.type === "date" ? `type="date" min="${period.start_date}" max="${period.end_date}"`
    : f.type === "amount" ? `inputmode="numeric" class="num"` : "";
  return `<input ${attrs} ${extra} autocomplete="off" value="${esc(value)}">`;
}

// 운영비가 adding원 늘어날 때 15%를 넘으면 경고 문구를 돌려줌
async function operatingWarning(program, adding) {
  if (!program.subsidy || adding <= 0) return "";
  const s = check(await db.from("v_summary").select("income, operating").eq("period_id", period.id).eq("program", program.name).single());
  const after = s.operating + adding;
  if (after * 100 <= s.income * 15) return "";
  if (!s.income) return "보조금 총액이 아직 입력되지 않아 운영비 15%를 확인할 수 없습니다.";
  const limit = Math.floor(s.income * 15 / 100);
  return `운영비가 보조금 총액의 15%를 넘습니다. 저장 후 운영비 ${won(after)}원 (${(after * 100 / s.income).toFixed(1)}%), 한도 ${won(limit)}원, 초과 ${won(after - limit)}원`;
}

function showInput(program) {
  const fields = inputFields(program);
  const draftKey = `nh-draft-${period.id}-${program.name}`;
  const t = today();
  const defaultDate = t < period.start_date ? period.start_date : t > period.end_date ? period.end_date : t;
  const newRow = () => ({ id: newId(), category: "", tx_date: defaultDate, flow: "지출", amount: "", title: "", content: "", method: "", vendor: "", note: "" });
  const isBlank = (r) => !["category", "amount", "title", "content", "method", "vendor", "note"].some((k) => r[k].trim());
  const filled = () => rows.filter((r) => !isBlank(r));
  const readDraft = () => { try { return JSON.parse(localStorage.getItem(draftKey)) || []; } catch { return []; } };

  let rows = readDraft();
  let kept = JSON.stringify(rows);          // 마지막 임시저장 내용
  const restored = rows.length > 0;
  if (!restored) rows = [newRow()];
  hasUnsaved = () => filled().length > 0 && JSON.stringify(filled()) !== kept;

  app.innerHTML = `
    <header class="topbar">
      <h1 class="title ${program.css}">${program.name} (입력)</h1>
      <div class="actions"><button class="btn-plain" id="add">+ 추가하기</button><button class="btn-plain" id="remove">- 선택삭제</button></div>
    </header>
    <div class="table-wrap"><table class="entry">
      <thead><tr><th>선택</th>${fields.map((f) => `<th class="c-${f.key}">${f.label}${f.required ? `<span class="need" title="필수항목">*</span>` : ""}</th>`).join("")}</tr></thead>
      <tbody></tbody>
    </table></div>
    <p class="muted" style="margin-top:10px">* 표시는 필수항목입니다. ${program.subsidy
      ? "총수입은 보조금 총액을 사용하므로, 여기서 \"수입\"으로 입력한 금액은 총수입에 더해지지 않습니다."
      : "\"수입\"으로 입력한 금액의 합계가 후원금 총수입이 됩니다."}</p>
    <div class="actions bottom">
      <span class="muted" id="status" role="status"></span>
      <button class="btn-plain" id="draft">임시저장</button>
      <button class="btn-primary" id="save">저장하기</button>
      <button class="btn-plain" id="home">처음으로</button>
    </div>`;
  const $ = (id) => document.getElementById(id);
  const tbody = app.querySelector("tbody");
  const status = (text) => { $("status").textContent = text; };
  if (restored) status("임시저장한 내용을 불러왔습니다.");

  function draw() {
    tbody.innerHTML = rows.map((r, i) => `<tr data-i="${i}">
      <td class="pick" data-label="선택"><label><input type="checkbox" aria-label="${i + 1}번 선택"> ${i + 1}</label></td>
      ${fields.map((f) => `<td data-label="${f.label}">${control(f, r[f.key], `${i + 1}번 ${f.label}`)}</td>`).join("")}</tr>`).join("");
  }
  draw();

  const update = (e) => {
    const key = e.target.dataset.key;
    if (!key) return;
    if (key === "amount") formatAmount(e.target);
    rows[e.target.closest("tr").dataset.i][key] = e.target.value;
    e.target.classList.remove("missing");
    status("");
  };
  tbody.oninput = update;
  tbody.onchange = update;

  $("add").onclick = () => {
    const picked = checked();
    rows.push(newRow()); draw();
    picked.forEach((i) => { tbody.rows[i].querySelector("[type=checkbox]").checked = true; });
    tbody.lastElementChild.querySelector("[data-key]").focus();
  };
  const checked = () => [...tbody.rows].filter((tr) => tr.querySelector("[type=checkbox]").checked).map((tr) => Number(tr.dataset.i));
  $("remove").onclick = () => {
    const picked = checked();
    if (!picked.length) return status("삭제할 줄을 먼저 선택해 주세요.");
    rows = rows.filter((_, i) => !picked.includes(i));
    if (!rows.length) rows = [newRow()];
    draw(); status(`${picked.length}줄을 삭제했습니다.`);
  };

  // 임시저장: DB가 아니라 이 브라우저에만 보관
  $("draft").onclick = () => {
    const data = filled();
    try {
      if (data.length) localStorage.setItem(draftKey, JSON.stringify(data)); else localStorage.removeItem(draftKey);
      kept = JSON.stringify(data);
      const now = new Date();
      status(data.length ? `${pad(now.getHours())}:${pad(now.getMinutes())} 임시저장됨 (이 컴퓨터에만 보관)` : "임시저장할 내용이 없습니다.");
    } catch { status("이 브라우저에서는 임시저장을 할 수 없습니다."); }
  };

  $("home").onclick = async () => {
    if (hasUnsaved()) {
      const draft = readDraft().length ? "<p>마지막으로 임시저장한 내용은 남아 있습니다.</p>" : "";
      const answer = await popup("처음으로", `<p>저장되지 않은 데이터는 모두 사라집니다.</p>${draft}`, [["yes", "네", "btn-primary"], ["", "아니오"]]);
      if (answer !== "yes") return;
    }
    hasUnsaved = () => false;
    safely(showHome);
  };

  $("save").onclick = async () => {
    // 1) 필수항목 확인 (완전히 빈 줄은 건너뜀)
    const problems = [];
    rows.forEach((r, i) => {
      if (isBlank(r)) return;
      const missing = fields.filter((f) => f.required && !r[f.key].trim());
      const badDate = r.tx_date && (r.tx_date < period.start_date || r.tx_date > period.end_date);
      missing.forEach((f) => tbody.rows[i].querySelector(`[data-key=${f.key}]`).classList.add("missing"));
      if (badDate) tbody.rows[i].querySelector("[data-key=tx_date]").classList.add("missing");
      if (missing.length) problems.push(`${i + 1}번: ${missing.map((f) => f.label).join(", ")} 누락`);
      if (badDate) problems.push(`${i + 1}번: 일자가 ${halfName(period)} 기간(${period.start_date} ~ ${period.end_date})을 벗어났습니다`);
    });
    const data = filled();
    if (!data.length) return popup("저장하기", "<p>입력된 내용이 없습니다.</p>", [["", "확인", "btn-primary"]]);
    if (problems.length)
      return popup("필수항목을 확인해 주세요", `<ul>${problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`, [["", "확인", "btn-primary"]]);

    const button = $("save");
    button.disabled = true;
    try {
      // 2) 입력 내용 보여주기 + 운영비 15% 경고
      const amount = (r) => Number(digits(r.amount));
      const total = (test) => data.filter(test).reduce((sum, r) => sum + amount(r), 0);
      const notes = [];
      const over = await operatingWarning(program, total((r) => r.flow === "지출" && r.category === "운영비"));
      if (over) notes.push(over);
      const noMethod = data.filter((r) => !r.method).length;
      if (noMethod) notes.push(`거래방법을 고르지 않은 항목이 ${noMethod}건 있습니다.`);
      const answer = await popup("아래 내용으로 저장할까요?", `
        ${notes.map((n) => `<p class="message">${esc(n)}</p>`).join("")}
        <div class="table-wrap"><table class="review"><thead><tr>${fields.map((f) => `<th>${f.label}</th>`).join("")}</tr></thead>
        <tbody>${data.map((r) => `<tr>${fields.map((f) => `<td data-label="${f.label}" class="${f.key === "amount" ? "num" : ""}">${esc(r[f.key]) || "-"}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
        <p><b>${data.length}건</b> · 지출 ${won(total((r) => r.flow === "지출"))}원 · 수입 ${won(total((r) => r.flow === "수입"))}원</p>`,
        [["save", "저장하기", "btn-primary"], ["", "돌아가기"]], { wide: true });
      if (answer !== "save") return;

      // 3) DB에 한꺼번에 저장 (하나라도 실패하면 전부 저장되지 않음)
      button.textContent = "저장 중…";
      const saved = check(await db.from("transactions").insert(data.map((r) => ({
        id: r.id, period_id: period.id, program: program.name, category: r.category.trim(), tx_date: r.tx_date, flow: r.flow,
        amount: amount(r), title: program.subsidy ? r.title.trim() : null, content: r.content.trim(),
        method: r.method || null, vendor: r.vendor.trim(), note: r.note.trim() || null,
      }))).select("serial, serial_no")).sort((a, b) => a.serial_no - b.serial_no);
      try { localStorage.removeItem(draftKey); } catch { /* 임시저장을 못 쓰는 브라우저 */ }
      kept = "[]";
      rows = [newRow()]; draw();
      status(`${saved.length}건을 저장했습니다. (${saved[0].serial}${saved.length > 1 ? ` ~ ${saved[saved.length - 1].serial}` : ""})`);
    } catch (e) {
      await popup("저장하지 못했습니다", `<p>${esc(koreanError(e))}</p><p>입력한 내용은 화면에 그대로 있습니다.</p>`, [["", "확인", "btn-primary"]]);
    } finally {
      button.disabled = false; button.textContent = "저장하기";
    }
  };
}

// ---------- 7~9. 집행내역 ----------
async function loadTransactions(program) {
  const all = [];
  for (let from = 0; ; from += 1000) {   // 한 번에 1000건까지만 오므로 나눠서 가져옴
    const part = check(await db.from("transactions").select("*").eq("period_id", period.id).eq("program", program.name)
      .order("tx_date").order("serial_no").range(from, from + 999));
    all.push(...part);
    if (part.length < 1000) return all;
  }
}

async function showDetail(program) {
  const fields = inputFields(program);
  let all = await loadTransactions(program);
  let range = [period.start_date, period.end_date];
  const selected = new Set();
  const shown = () => all.filter((r) => r.tx_date >= range[0] && r.tx_date <= range[1]);

  app.innerHTML = `
    <header class="topbar">
      <h1 class="title ${program.css}">${program.name} 집행내역</h1>
      <button class="btn-plain" id="home">처음으로</button>
    </header>
    <div class="actions filter">
      <b>기간선택</b>
      <label>시작일 <input type="date" id="from" min="${period.start_date}" max="${period.end_date}" value="${range[0]}"></label>
      <label>종료일 <input type="date" id="to" min="${period.start_date}" max="${period.end_date}" value="${range[1]}"></label>
      <button class="btn-plain" id="whole">전체 기간</button>
      ${program.subsidy ? `<span class="gap"></span><button class="btn-plain" id="all">전체선택</button><button class="btn-plain" id="none">선택해제</button>` : ""}
    </div>
    <p class="muted" id="status" role="status"></p>
    <div class="table-wrap"><table class="list">
      <thead><tr>${program.subsidy ? "<th>선택</th><th>결의서</th>" : ""}<th>일련번호</th>${fields.map((f) => `<th>${f.label}</th>`).join("")}<th>관리</th></tr></thead>
      <tbody></tbody>
    </table></div>
    <p id="total" class="total"></p>
    ${program.subsidy ? `<div class="actions bottom">
      ${["집행내역보고서", "엑셀다운로드", "결의서출력", "검수보고서 출력"].map((b) => `<button class="${program.css}-btn" data-print="${b}">${b}</button>`).join("")}
    </div>` : ""}`;
  const $ = (id) => document.getElementById(id);
  const tbody = app.querySelector("tbody");

  function draw() {
    const rows = shown();
    const columns = fields.length + (program.subsidy ? 4 : 2);
    tbody.innerHTML = rows.map((r) => `<tr data-id="${r.id}">
      ${program.subsidy ? `<td class="pick" data-label="선택"><label><input type="checkbox" aria-label="${r.serial} 선택" ${selected.has(r.id) ? "checked" : ""}></label></td>
        <td data-label="결의서">${r.flow === "지출" ? `<span class="doc">${esc(r.doc_title)}</span><button class="small" data-do="doc">결의서변경</button>` : "-"}</td>` : ""}
      <td class="nowrap" data-label="일련번호">${r.serial}</td>
      ${fields.map((f) => `<td data-label="${f.label}" class="${f.key === "amount" ? "num" : ["title", "content", "vendor", "note"].includes(f.key) ? "" : "nowrap"}">${f.key === "amount" ? won(r.amount) : esc(r[f.key]) || "-"}</td>`).join("")}
      <td class="nowrap" data-label="관리"><button class="small" data-do="edit">수정</button> <button class="small" data-do="delete">삭제</button></td></tr>`).join("")
      || `<tr><td colspan="${columns}" class="empty">${all.length ? "이 기간에 입력된 내역이 없습니다." : "입력된 내역이 없습니다."}</td></tr>`;
    const sum = (flow) => rows.filter((r) => r.flow === flow).reduce((a, r) => a + r.amount, 0);
    $("total").innerHTML = `<b>${rows.length}건</b> · 지출 <b>${won(sum("지출"))}원</b> · 수입 <b>${won(sum("수입"))}원</b>${program.subsidy ? ` · 선택 <b>${selected.size}건</b>` : ""}`;
  }
  draw();

  const refresh = async (message) => { all = await loadTransactions(program); draw(); $("status").textContent = message; };
  // 저장 실패를 팝업으로 알림
  const attempt = async (task) => {
    try { await task(); } catch (e) { await popup("처리하지 못했습니다", `<p>${esc(koreanError(e))}</p>`, [["", "확인", "btn-primary"]]); }
  };
  // 다른 사람이 먼저 지운 경우 0건이 돌아옴
  const mustExist = (rows) => { if (!rows.length) throw new Error("다른 사용자가 이미 삭제한 내역입니다. 화면을 다시 열어 주세요."); };

  $("home").onclick = () => safely(showHome);
  const setRange = () => {
    range = [$("from").value || period.start_date, $("to").value || period.end_date];
    // 화면에 안 보이는 항목이 선택된 채 남지 않도록
    const visible = new Set(shown().map((r) => r.id));
    [...selected].forEach((id) => { if (!visible.has(id)) selected.delete(id); });
    $("status").textContent = range[0] > range[1] ? "시작일이 종료일보다 늦습니다." : "";
    draw();
  };
  $("from").onchange = setRange;
  $("to").onchange = setRange;
  $("whole").onclick = () => { $("from").value = period.start_date; $("to").value = period.end_date; setRange(); };
  if (program.subsidy) {
    $("all").onclick = () => { shown().forEach((r) => selected.add(r.id)); draw(); };
    $("none").onclick = () => { selected.clear(); draw(); };
    app.querySelectorAll("[data-print]").forEach((button) => {
      button.onclick = () => attempt(async () => {
        const kind = button.dataset.print;
        const picked = shown().filter((r) => selected.has(r.id));
        if (kind !== "집행내역보고서" && !picked.length) throw new Error("출력할 항목을 먼저 선택해 주세요.");
        button.disabled = true; button.textContent = "만드는 중…";
        try {
          await loadScript("docs.js");
          if (kind === "집행내역보고서") await printReport(program, shown(), range);
          else await { 엑셀다운로드: saveExcel, 결의서출력: printExpense, "검수보고서 출력": printInspection }[kind](program, picked);
        } finally { button.disabled = false; button.textContent = kind; }
      });
    });
    tbody.onchange = (e) => {
      if (e.target.type !== "checkbox") return;
      const id = e.target.closest("tr").dataset.id;
      if (e.target.checked) selected.add(id); else selected.delete(id);
      $("total").querySelector("b:last-child").textContent = `${selected.size}건`;
    };
  }

  tbody.onclick = (e) => {
    const action = e.target.dataset?.do;
    if (!action) return;
    const row = all.find((r) => r.id === e.target.closest("tr").dataset.id);
    attempt(() => ({ doc: changeDocTitle, edit: editRow, delete: deleteRow })[action](row));
  };

  async function changeDocTitle(row) {
    let title = "";
    const answer = await popup("결의서변경", `<p>${row.serial}의 결의서 제목을 입력해 주세요. 비워 두면 "지출결의서"로 저장됩니다.</p>
      <input class="wide-input" aria-label="결의서 제목" maxlength="40" value="${esc(row.doc_title)}">`,
      [["save", "저장하기", "btn-primary"], ["", "취소"]],
      { setup: (d) => d.querySelector("input").select(), validate: (d) => { title = d.querySelector("input").value.trim() || "지출결의서"; return true; } });
    if (answer !== "save") return;
    mustExist(check(await db.from("transactions").update({ doc_title: title }).eq("id", row.id).select("id")));
    await refresh(`${row.serial}의 결의서 제목을 "${title}"(으)로 바꿨습니다.`);
  }

  async function editRow(row) {
    const value = {};
    const answer = await popup(`${row.serial} 수정`, `<p class="message" hidden></p>
      ${fields.map((f) => `<div class="edit-row"><b>${f.label}${f.required ? `<span class="need">*</span>` : ""}</b>${control(f, f.key === "amount" ? won(row.amount) : row[f.key], f.label)}</div>`).join("")}`,
      [["save", "저장하기", "btn-primary"], ["", "취소"]],
      {
        setup: (d) => { const a = d.querySelector("[data-key=amount]"); a.oninput = () => formatAmount(a); },
        validate: (d) => {
          d.querySelectorAll("[data-key]").forEach((el) => { value[el.dataset.key] = el.value.trim(); el.classList.remove("missing"); });
          const missing = fields.filter((f) => f.required && !value[f.key]);
          const badDate = value.tx_date && (value.tx_date < period.start_date || value.tx_date > period.end_date);
          missing.forEach((f) => d.querySelector(`[data-key=${f.key}]`).classList.add("missing"));
          const m = d.querySelector(".message");
          m.textContent = missing.length ? `${missing.map((f) => f.label).join(", ")} 누락` : badDate ? `일자가 ${halfName(period)} 기간을 벗어났습니다.` : "";
          m.hidden = !m.textContent;
          return m.hidden;
        },
      });
    if (answer !== "save") return;
    const amount = Number(digits(value.amount));
    const operating = (flow, category, n) => (flow === "지출" && category === "운영비" ? n : 0);
    const warning = await operatingWarning(program, operating(value.flow, value.category, amount) - operating(row.flow, row.category, row.amount));
    if (warning && await popup("그래도 저장할까요?", `<p class="message">${esc(warning)}</p>`, [["save", "저장하기", "btn-primary"], ["", "취소"]]) !== "save") return;
    mustExist(check(await db.from("transactions").update({
      category: value.category, tx_date: value.tx_date, flow: value.flow, amount,
      title: program.subsidy ? value.title : null, content: value.content,
      method: value.method || null, vendor: value.vendor, note: value.note || null,
    }).eq("id", row.id).select("id")));
    await refresh(`${row.serial}을(를) 수정했습니다.`);
  }

  async function deleteRow(row) {
    const answer = await popup(`${row.serial} 삭제`, `
      <p><b>${esc(row.title || row.content)}</b> · ${esc(row.vendor)} · ${won(row.amount)}원 (${row.tx_date})</p>
      <p>이 내역을 삭제할까요? 삭제하면 되돌릴 수 없고, 번호 ${row.serial}은(는) 다시 쓰이지 않습니다.</p>`,
      [["delete", "삭제하기", "btn-danger"], ["", "취소"]]);
    if (answer !== "delete") return;
    mustExist(check(await db.from("transactions").delete().eq("id", row.id).select("id")));
    selected.delete(row.id);
    await refresh(`${row.serial}을(를) 삭제했습니다.`);
  }
}

// ---------- 10~11. 월별누적 ----------
async function showMonthly(program) {
  const rows = check(await db.from("v_monthly").select("*").eq("period_id", period.id).eq("program", program.name).order("month"));
  const pct = (v) => (v === null ? `<td class="num">-</td>` : `<td class="num ${v > 100 ? "over" : ""}">${Number(v).toFixed(1)}%${v > 100 ? " 초과" : ""}</td>`);
  const money = (v, over) => `<td class="num ${over ? "over" : ""}">${won(v)}</td>`;
  app.innerHTML = `
    <header class="topbar">
      <h1 class="title ${program.css}">${program.name} (월별누적)</h1>
      <button class="btn-plain" id="home">처음으로</button>
    </header>
    <p class="muted" style="margin-bottom:10px">계획과 집행 모두 ${period.start_date}부터 해당 월까지 더한 금액입니다. (단위: 원)</p>
    <div class="table-wrap"><table class="monthly">
      <thead><tr>${["월", "주부식비 계획", "운영비 계획", "주부식비 집행금액", "주부식비 집행비율", "운영비 집행금액", "운영비 집행비율"].map((h) => `<th>${h}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((r) => `<tr><th scope="row">${r.month}월</th>
        ${money(r.food_plan)}${money(r.operating_plan)}
        ${money(r.food_spent, r.food_spent > r.food_plan)}${pct(r.food_pct)}
        ${money(r.operating_spent, r.operating_spent > r.operating_plan)}${pct(r.operating_pct)}</tr>`).join("")}</tbody>
    </table></div>`;
  document.getElementById("home").onclick = () => safely(showHome);
}

// ---------- 시작 ----------
safely(async () => {
  if (setupProblem()) return showLogin();
  // 공용 컴퓨터를 고려해 브라우저 탭을 닫으면 로그아웃
  db = window.supabase.createClient(new URL(SUPABASE_URL.trim()).origin, SUPABASE_KEY.trim(), { auth: { storage: window.sessionStorage } });
  const session = check(await db.auth.getSession()).session;
  if (session) await enter(); else showLogin();
});
