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

function koreanError(error) {
  const m = String(error?.message || error);
  if (/invalid login credentials/i.test(m)) return "ID(이메일) 또는 비밀번호가 맞지 않습니다.";
  if (/email not confirmed/i.test(m)) return "이메일 확인이 안 된 계정입니다. Supabase의 Users 화면에서 확인 처리해 주세요.";
  if (/rate limit|too many/i.test(m)) return "시도가 너무 많았습니다. 잠시 후 다시 해주세요.";
  if (/failed to fetch|networkerror|load failed/i.test(m)) return "서버에 연결할 수 없습니다. 인터넷 연결과 index.html의 Project URL을 확인해 주세요.";
  if (/api key/i.test(m)) return "index.html의 Publishable key가 맞지 않습니다.";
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
    input.oninput = () => {
      // 콤마를 다시 넣어도 커서가 제자리에 있도록
      const after = digits(input.value.slice(input.selectionStart)).length;
      const raw = digits(input.value).slice(0, 12);
      input.value = raw ? won(raw) : "";
      let pos = input.value.length;
      for (let seen = 0; pos > 0 && seen < after; pos--) if (/\d/.test(input.value[pos - 1])) seen++;
      input.setSelectionRange(pos, pos);
      showSplit();
    };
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
          ${buttons.map((b) => `<button class="${p.css}-btn" disabled>${b} <small>(준비 중)</small></button>`).join("")}
        </section>`;
      }).join("")}
    </div>`;
  document.getElementById("logout").onclick = () => safely(() => logout());
  document.getElementById("edit-budget").onclick = () => safely(async () => showBudget(await loadBudgets()));
  const select = document.getElementById("period");
  if (select) select.onchange = () => { period = periods.find((p) => p.id === Number(select.value)); safely(showHome); };
}

// ---------- 시작 ----------
safely(async () => {
  if (setupProblem()) return showLogin();
  // 공용 컴퓨터를 고려해 브라우저 탭을 닫으면 로그아웃
  db = window.supabase.createClient(new URL(SUPABASE_URL.trim()).origin, SUPABASE_KEY.trim(), { auth: { storage: window.sessionStorage } });
  const session = check(await db.auth.getSession()).session;
  if (session) await enter(); else showLogin();
});
