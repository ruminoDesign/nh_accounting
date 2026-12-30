// 나눔의 집 정산프로그램 : 서류 출력 (지출결의서, 검수보고서, 집행내역보고서, 엑셀)
"use strict";

const PDF_LIB = "https://cdn.jsdelivr.net/npm/pdfmake@0.2.23/build/pdfmake.min.js";
const EXCEL_LIB = "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js";
const slash = (date) => date.replaceAll("-", "/");
const projectName = (program, s) => (program.name === "경로식당" ? s.name_restaurant : s.name_delivery);

// 단어 중간에서 줄이 바뀌지 않게 함 (아주 긴 단어는 예외)
const words = (text) => (String(text || "").match(/\S+\s*/g) || [""]).map((w) => ({ text: w, noWrap: w.trim().length <= 8 }));

function download(blob, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

const loadSettings = async () => check(await db.from("document_settings").select("*").eq("period_id", period.id).single());

// 도장: Supabase 비공개 보관함에서 가져옴. 없으면 null (빈칸으로 출력)
async function loadStamp(path) {
  const { data, error } = await db.storage.from("stamps").download(path);
  if (error) return null;
  const url = URL.createObjectURL(data);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 400 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}

async function loadStamps(items) {
  const images = await Promise.all(items.map(([path]) => loadStamp(path)));
  return { images, missing: items.filter((_, i) => !images[i]).map(([path, label]) => `${label} 도장(${path})`) };
}

async function makePdf(content, options = {}) {
  await loadScript(PDF_LIB);
  await loadScript("fonts.js");
  const vfs = { "regular.ttf": window.NH_FONTS.regular, "bold.ttf": window.NH_FONTS.bold };
  const fonts = { Nanum: { normal: "regular.ttf", bold: "bold.ttf", italics: "regular.ttf", bolditalics: "bold.ttf" } };
  const definition = {
    pageSize: "A4", pageMargins: [43, 56, 43, 48], content,
    defaultStyle: { font: "Nanum", fontSize: 10.5, lineHeight: 1.2 }, ...options,
  };
  return new Promise((resolve, reject) => {
    try { window.pdfMake.createPdf(definition, null, fonts, vfs).getBlob(resolve); } catch (e) { reject(e); }
  });
}

// 미리보기 팝업 → 출력하기를 누르면 PDF 내려받기
async function previewPdf(title, blob, filename, notes = []) {
  const url = URL.createObjectURL(blob);
  const answer = await popup(title, `
    ${notes.map((n) => `<p class="message">${esc(n)}</p>`).join("")}
    <iframe class="pdf" src="${url}" title="${esc(title)} 미리보기"></iframe>
    <p class="muted">미리보기가 보이지 않으면 <a href="${url}" target="_blank">새 창에서 열기</a>를 누르세요.</p>`,
    [["print", "출력하기", "btn-primary"], ["", "닫기"]], { wide: true });
  if (answer === "print") download(blob, filename);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const stampImage = (image, size) => (image ? { image, fit: [size, size], width: size } : { text: "", width: size });
const thin = { hLineWidth: () => 0.8, vLineWidth: () => 0.8 };
const missingNote = (missing) => (missing.length ? [`${missing.join(", ")} 이미지가 없어 빈칸으로 두었습니다. Supabase Storage의 stamps에 올리면 표시됩니다.`] : []);
const rangeName = (rows) => (rows.length === 1 ? rows[0].serial : `${rows[0].serial}_외_${rows.length - 1}건`);

// ---------- 지출결의서 ----------
function expenseForm(program, s, r, [author, representative], first) {
  const cell = (text, extra) => ({ text: words(text), alignment: "center", margin: [2, 6, 2, 6], ...extra });
  const head = (text) => cell(text, { bold: true, fillColor: "#f0f0f0" });
  const row = (label, value) => ({ columns: [{ text: label, bold: true, width: 66 }, { text: value }], margin: [0, 0, 0, 6] });
  return {
    ...(first ? {} : { pageBreak: "before" }),
    stack: [
      { text: r.doc_title, bold: true, fontSize: 28, alignment: "center" },
      { text: `결의서번호: ${r.serial}`, alignment: "right", fontSize: 11, margin: [0, 6, 0, 12] },
      row("사업명:", projectName(program, s)),
      row("비목:", r.category),
      row("일자:", slash(r.tx_date)),
      { columns: [{ text: "작성자:", bold: true, width: 66, margin: [0, 8, 0, 0] }, { text: s.author, noWrap: true, width: "auto", margin: [0, 8, 6, 0] }, stampImage(author, 30)] },
      { text: `${r.category}의 지출을 아래와 같이 진행하고자 합니다`, alignment: "center", fontSize: 12, margin: [0, 18, 0, 14] },
      { text: "아래", bold: true, alignment: "center", margin: [0, 0, 0, 8] },
      {
        table: {
          widths: ["20%", "30%", "15%", "20%", "15%"],
          heights: (i) => (i > 1 ? 16 : 0),
          body: [["제목", "내용", "금액", "지급처", "지급방법"].map(head),
            [cell(r.title), cell(r.content), cell(won(r.amount)), cell(r.vendor), cell(r.method)],
            ...Array.from({ length: 4 }, () => ["", "", "", "", ""])],
        },
        layout: { ...thin, paddingTop: () => 0, paddingBottom: () => 0 },
      },
      {
        table: { widths: ["*"], heights: [66], body: [[{ stack: [{ text: "비고:", bold: true, fontSize: 11.5 }, { text: words(r.note), margin: [0, 4, 0, 0] }], margin: [5, 6, 5, 6] }]] },
        layout: thin, margin: [0, 12, 0, 12],
      },
      { columns: [{ text: `확인: ${s.confirm_text} (인)`, noWrap: true, width: "auto", margin: [0, 13, 4, 0] }, stampImage(representative, 38)] },
    ],
  };
}

async function printExpense(program, picked) {
  const rows = picked.filter((r) => r.flow === "지출");
  if (!rows.length) throw new Error("결의서는 지출 내역만 출력합니다. 지출 항목을 선택해 주세요.");
  const s = await loadSettings();
  const { images, missing } = await loadStamps([[s.author_stamp, "작성자"], [s.representative_stamp, "대표"]]);
  const blob = await makePdf(rows.map((r, i) => expenseForm(program, s, r, images, i === 0)));
  const notes = missingNote(missing);
  if (rows.length < picked.length) notes.push(`수입 ${picked.length - rows.length}건은 제외했습니다.`);
  await previewPdf(`결의서 ${rows.length}건`, blob, `결의서_${rangeName(rows)}.pdf`, notes);
}

// ---------- 검수보고서 (주부식비만) ----------
function inspectionForm(program, s, r, [inspector, witness], first) {
  const row = (label, value) => ({ columns: [{ text: label, bold: true, width: 118 }, { text: value }], margin: [0, 0, 0, 5] });
  const person = (label, name, image) => ({
    columns: [{ text: label, bold: true, width: 118, margin: [0, 8, 0, 0] }, { text: `${name} (인)`, noWrap: true, width: "auto", margin: [0, 8, 8, 0] }, stampImage(image, 30)],
    margin: [0, 0, 0, 5],
  });
  return {
    ...(first ? {} : { pageBreak: "before" }),
    stack: [
      { text: "검수보고서", bold: true, fontSize: 28, alignment: "center" },
      { text: `결의서번호: ${r.serial}`, alignment: "right", margin: [0, 6, 0, 10] },
      row("사업명", projectName(program, s)),
      row("일자", slash(r.tx_date)),
      person("검수자", s.inspector, inspector),
      person("입회자", s.witness, witness),
      row("검수장소", s.inspection_place),
      row("물품관리시스템 등록대상", s.asset_registered),
      { text: "아래 품목들에 입고를 검수 확인하였습니다.", bold: true, fontSize: 14, alignment: "center", margin: [0, 8, 0, 6] },
      { canvas: [{ type: "line", x1: 0, y1: 0, x2: 509, y2: 0, lineWidth: 0.6 }] },
      { text: "아래", alignment: "center", margin: [0, 6, 0, 6] },
      {
        table: {
          widths: ["*"], heights: [30, 320],
          body: [[{ text: "검수 품목 이름", alignment: "center", fontSize: 14, margin: [0, 7, 0, 5] }],
            [{ text: words(r.content), alignment: "center", fontSize: 12, margin: [10, 10, 10, 10] }]],
        },
        layout: thin,
      },
    ],
  };
}

async function printInspection(program, picked) {
  const rows = picked.filter((r) => r.flow === "지출" && r.category === "주부식비");
  if (!rows.length) throw new Error("검수보고서는 주부식비 지출만 출력합니다. 주부식비 항목을 선택해 주세요.");
  const s = await loadSettings();
  const { images, missing } = await loadStamps([[s.inspector_stamp, "검수자"], [s.witness_stamp, "입회자"]]);
  const blob = await makePdf(rows.map((r, i) => inspectionForm(program, s, r, images, i === 0)));
  const notes = missingNote(missing);
  if (rows.length < picked.length) notes.push(`검수 대상이 아닌 ${picked.length - rows.length}건(운영비, 수입)은 제외했습니다.`);
  await previewPdf(`검수보고서 ${rows.length}건`, blob, `검수보고서_${rangeName(rows)}.pdf`, notes);
}

// ---------- 집행내역보고서 (화면에서 고른 기간의 지출 전체) ----------
async function printReport(program, shownRows, [from, to]) {
  const rows = shownRows.filter((r) => r.flow === "지출");
  if (!rows.length) throw new Error("이 기간에 지출 내역이 없습니다.");
  const s = await loadSettings();
  const budget = (await loadBudgets()).find((b) => b.program === program.name)?.amount || 0;
  const sum = (category) => rows.filter((r) => !category || r.category === category).reduce((a, r) => a + r.amount, 0);
  const pct = (n) => (budget ? `${(n * 100 / budget).toFixed(1)}%` : "-");
  const th = (text) => ({ text, bold: true, alignment: "center", fillColor: "#f0f0f0", margin: [0, 3, 0, 3] });
  const td = (text, alignment = "center") => ({ text: words(text), alignment, margin: [0, 3, 0, 3] });
  const line = (label, n) => [td(label), td(won(n), "right"), td(pct(n), "right")];
  const title = `${program.name} 보조금 집행 결과보고서`;
  const blob = await makePdf([
    { text: title, bold: true, fontSize: 22, alignment: "center", margin: [0, 0, 0, 12] },
    { text: `사업명: ${projectName(program, s)}`, margin: [0, 0, 0, 3] },
    { text: `기간: ${slash(from)} ~ ${slash(to)}`, margin: [0, 0, 0, 14] },
    { text: "1. 요약", bold: true, fontSize: 13, margin: [0, 0, 0, 6] },
    {
      table: { widths: [130, 130, 110], body: [
        [th("구분"), th("금액(원)"), th("집행 비율")],
        [td("보조금 총액"), td(won(budget), "right"), td("")],
        line("주부식비", sum("주부식비")), line("운영비", sum("운영비")),
        line("집행총액", sum()).map((c) => ({ ...c, bold: true })),
      ] }, layout: thin,
    },
    { text: "집행 비율은 보조금 총액을 기준으로 계산했습니다.", fontSize: 9, margin: [0, 4, 0, 16] },
    { text: `2. 세부집행내역 (${rows.length}건)`, bold: true, fontSize: 13, margin: [0, 0, 0, 6] },
    {
      fontSize: 9,
      table: {
        headerRows: 1, dontBreakRows: true, widths: [46, 44, 54, 58, 92, "*", 46, 92, 72],
        body: [["일련번호", "비목", "일자", "금액", "제목", "내용", "거래방법", "거래처", "비고"].map(th),
          ...rows.map((r) => [td(r.serial), td(r.category), td(slash(r.tx_date)), td(won(r.amount), "right"), td(r.title, "left"), td(r.content, "left"), td(r.method), td(r.vendor, "left"), td(r.note, "left")]),
          [{ ...td("합계"), colSpan: 3, bold: true }, "", "", { ...td(won(sum()), "right"), bold: true }, { text: "", colSpan: 5 }, "", "", "", ""]],
      },
      layout: thin,
    },
  ], { pageOrientation: "landscape", pageMargins: [36, 40, 36, 40], footer: (page, pages) => ({ text: `${page} / ${pages}`, alignment: "center", fontSize: 9, margin: [0, 12, 0, 0] }) });
  await previewPdf(title, blob, `${program.name}_집행결과보고서_${from}_${to}.pdf`);
}

// ---------- 엑셀 (선택한 항목) ----------
async function saveExcel(program, rows) {
  await loadScript(EXCEL_LIB);
  const book = new window.ExcelJS.Workbook();
  const sheet = book.addWorksheet(`${program.name} 집행내역`, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = [["일련번호", 12], ["비목", 11], ["일자", 13], ["구분", 8], ["금액", 14], ["제목", 24], ["내용", 44], ["거래방법", 12], ["거래처", 24], ["비고", 24], ["결의서 제목", 18]]
    .map(([header, width]) => ({ header, width }));
  rows.forEach((r) => sheet.addRow([r.serial, r.category, new Date(`${r.tx_date}T00:00:00Z`), r.flow, r.amount, r.title, r.content, r.method, r.vendor, r.note, r.flow === "지출" ? r.doc_title : null]));
  sheet.getColumn(3).numFmt = "yyyy-mm-dd";
  sheet.getColumn(5).numFmt = "#,##0";
  sheet.getColumn(7).alignment = { wrapText: true, vertical: "top" };
  sheet.getRow(1).eachCell((c) => {
    c.font = { bold: true };
    c.alignment = { horizontal: "center" };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF7A8BF" } };
  });
  const last = rows.length + 1;
  for (const flow of ["지출", "수입"]) {
    const total = rows.filter((r) => r.flow === flow).reduce((a, r) => a + r.amount, 0);
    sheet.addRow([`${flow} 합계`, null, null, null, { formula: `SUMIF(D2:D${last},"${flow}",E2:E${last})`, result: total }]).font = { bold: true };
  }
  sheet.autoFilter = `A1:K${last}`;
  const data = await book.xlsx.writeBuffer();
  download(new Blob([data], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
    `${halfName(period).replace(" ", "_")}_${program.name}_집행내역.xlsx`);
}
