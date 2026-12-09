import { parseDate } from "@/lib/utils";
import { mailResortKeyOf, type MailResort } from "./resorts";
import { PHRASE_DEFAULTS, type Phrases } from "./phrases";

/**
 * 예약확정 메일 본문(HTML). 받는 쪽이 Outlook(Word 엔진)이라 전부 인라인 스타일이고,
 * 미리보기·본문 복사·.eml이 **같은 문자열**을 쓴다 — 이미지 src만 다르다(data URL / cid).
 */

const WD = ["일", "월", "화", "수", "목", "금", "토"] as const;
const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-11-22" → "2026.11.22(일)" */
export function fmtDot(iso: string): string {
  const d = parseDate(iso);
  return `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())}(${WD[d.getUTCDay()]})`;
}

/** "2026-11-22" → "11월 22일(일)" */
export function fmtMd(iso: string): string {
  const d = parseDate(iso);
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${WD[d.getUTCDay()]})`;
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ESC[c]);

/** 보내는 사람 서명. 개인 연락처가 들어가므로 소스에 두지 않고 브라우저에 저장한다. */
export interface MailSignature {
  /** 이름 */
  name: string;
  /** 인사말의 소속 ("○○입니다" 앞) */
  team: string;
  /** 서명의 소속 줄 */
  orgLine: string;
  phone: string;
  address: string;
  email: string;
  website: string;
  slogan: string;
}

export interface MailData {
  resort: MailResort;
  name: string;
  resNo: string;
  /** "YYYY-MM-DD" 또는 빈 값 */
  checkin: string;
  checkout: string;
  prepay: string;
  /** "196,000" 처럼 표시용으로 만든 값 */
  price: string;
  region: string;
  roomType: string;
  /** 취소 마감일. 계산하지 못했으면 null → 메일에 빈칸 표시가 남는다. */
  cancelIso: string | null;
  signature: MailSignature;
}

export interface MailImages {
  captures: string[];
  fixed: string | null;
  logo: string | null;
}

export const subjectOf = (resort: MailResort) => `[휴양소] 객실 예약 확정 안내 건_${resort.name}`;

/** 비어 있는 값 자리. 미리보기에서 눈에 띄도록 칠한다. */
const BLANK = '<span style="background:#ffe08a">□□</span>';
const val = (s: string) => (s ? esc(s) : BLANK);

export function nightsOf(checkin: string, checkout: string): number | null {
  if (!checkin || !checkout) return null;
  return Math.round((parseDate(checkout).getTime() - parseDate(checkin).getTime()) / 86_400_000);
}

export interface BuildBodyOptions {
  /**
   * 첫 줄(메일 제목을 본문에 한 번 더 적은 줄)을 뺀다 — 알림 메일은 받은 메일을 그대로 전달하므로
   * 본문이 "안녕하세요"부터 시작해야 한다. `/mail` 화면 경로는 쓰지 않는다.
   */
  omitTitle?: boolean;
  /** 운영자가 미리보기에서 고친 문구(블록 id → HTML). 없는 블록은 기본 문구(`phrases.ts`). */
  phrases?: Phrases;
  /**
   * 미리보기용 — 문구 블록에 `data-k` + `contenteditable`을, 토큰에 `data-t`를 붙인다.
   * **메일로 나가는 본문(.eml · 복사 · 발송)에는 켜지 않는다.** Outlook 보정도 건너뛴다
   * (고친 DOM을 그대로 양식으로 되읽기 때문에 깨끗해야 한다).
   */
  editable?: boolean;
}

export function buildBody(d: MailData, img: MailImages, opts: BuildBodyOptions = {}): string {
  const F = "font-family:'맑은 고딕','Malgun Gothic',sans-serif;font-size:10pt;";
  const P = `margin:0;${F}`;
  const th = `border:1px solid #000;background:#F7CAAC;padding:2px 7px;text-align:center;font-weight:bold;${F}`;
  const th2 = `border:1px solid #000;background:#FBE4D5;padding:2px 7px;text-align:center;font-weight:bold;${F}`;
  const td = `border:1px solid #000;padding:2px 7px;${F}`;
  const tdB = `border:1px solid #000;padding:2px 7px;text-align:center;font-weight:bold;color:blue;${F}`;
  const G = `color:#696B75;${F}`;

  const r = d.resort;
  const rKey = mailResortKeyOf(r);
  const s = d.signature;
  const nights = nightsOf(d.checkin, d.checkout);
  const nightsTxt = nights && nights > 0 ? `${nights}박${nights + 1}일` : BLANK;
  const blue = (inner: string) => `<b><span style="color:blue">${inner}</span></b>`;

  // ── 문구 블록 ──────────────────────────────────────────────────────────────
  // 토큰은 문구가 아니라 값이다(이미 이스케이프된 HTML). 문구를 고쳐도 예약마다 새로 채워진다.
  const tokens: Record<string, string> = {
    cancel: d.cancelIso ? fmtMd(d.cancelIso) : BLANK,
    team: esc(s.team),
    name: val(s.name),
    prepay: d.prepay ? fmtDot(d.prepay) : BLANK,
  };
  const tpl = (id: string) => opts.phrases?.[id] ?? PHRASE_DEFAULTS[id] ?? "";
  const fill = (html: string) =>
    html.replace(/\{\{(\w+)\}\}/g, (m, t: string) =>
      Object.prototype.hasOwnProperty.call(tokens, t)
        ? opts.editable
          ? `<span data-t="${t}" contenteditable="false">${tokens[t]}</span>`
          : tokens[t]
        : m,
    );
  const edit = (id: string) => (opts.editable ? ` data-k="${id}" contenteditable="true"` : "");
  /** 문단 블록. 문구를 통째로 지웠으면(빈 문자열) 문단 자체를 내지 않는다. */
  const para = (id: string, style = "") => {
    const t = tpl(id);
    return t ? `\n<p style="${P}${style}"${edit(id)}>${fill(t)}</p>` : "";
  };
  /** 표의 라벨 칸. 비워도 칸은 남는다. */
  const cell = (id: string, style: string, span = "") =>
    `<td${span} style="${style}"${edit(id)}>${fill(tpl(id))}</td>`;
  /** 값 칸 안에 끼는 짧은 문구(요금 옆 결제 안내). */
  const inline = (id: string) => {
    const t = fill(tpl(id));
    return opts.editable ? `<span${edit(id)}>${t}</span>` : t;
  };
  const blank = `\n<p style="${P}">&nbsp;</p>`;

  let h = `<div style="${F}">${opts.omitTitle ? "" : `
<p style="${P}">${esc(subjectOf(r))}</p>`}`;
  h += para("hello") + para("intro") + blank + para("lead") + blank;
  h += para("guideTitle", "margin-left:22pt");
  // 1번 항목의 끝 문구가 다른 리조트(호반)는 블록이 따로다.
  h += para(r.contact && rKey ? `rule1.${rKey}` : "rule1", "margin-top:5pt;margin-left:21pt");
  h += para("rule1note", "margin-top:5pt;margin-left:40pt;line-height:150%");
  h += para("rule2", "margin-left:20pt");
  if (r.prepay) {
    h += para("prepay3", "margin-top:5pt;margin-left:20pt;line-height:150%");
    h += para("prepayWarn1", "margin-top:5pt;margin-left:30pt;line-height:150%");
    h += para("prepayWarn2", "margin-top:5pt;margin-left:90pt;line-height:150%");
  }
  const priceNote = inline(r.prepay ? "priceNotePrepay" : "priceNoteOnsite");
  h += `${blank}
<table cellspacing="0" cellpadding="0" style="margin-left:37pt;border-collapse:collapse;width:427px">
<tr>${cell("tblTitle", th, ' colspan="4"')}</tr>
<tr>${cell("lblName", `${th}width:103px`)}<td colspan="3" style="${td}">${val(d.name)}</td></tr>
<tr>${cell("lblResort", th)}<td colspan="3" style="${td}">${esc(r.name)}</td></tr>
<tr>${cell("lblResNo", th)}<td colspan="3" style="${td}">${val(d.resNo)}</td></tr>
<tr>${cell("lblDate", th, ' rowspan="2"')}${cell("lblIn", `${th2}width:113px`)}${cell("lblOut", `${th2}width:106px`)}${cell("lblNote", `${th2}width:104px`)}</tr>
<tr><td style="${tdB}">${blue(d.checkin ? fmtDot(d.checkin) : BLANK)}</td><td style="${tdB}">${blue(d.checkout ? fmtDot(d.checkout) : BLANK)}</td><td style="${tdB}">${blue(nightsTxt)}</td></tr>
<tr>${cell("lblPrice", th)}<td colspan="3" style="${td}">${blue(`${d.price ? `${d.price}원` : BLANK} ${priceNote}`)}</td></tr>
<tr>${cell("lblRegion", th)}<td colspan="3" style="${td}">${val(d.region)}</td></tr>
<tr>${cell("lblRoomType", th)}<td colspan="3" style="${td}">${val(d.roomType)}</td></tr>
</table>${blank}`;

  const capHtml = img.captures
    .map((src) => `<p style="${P}"><img src="${src}" style="max-width:1025px" alt="예약 캡처"></p>`)
    .join("");
  const fixedHtml = img.fixed
    ? `<p style="${P}"><img src="${img.fixed}" style="max-width:700px" alt="안내 이미지"></p>`
    : "";
  // 표 아래 추가 안내(펫 등록 · 스파 할인) — 문단 하나 + 빈 줄. 문구를 지웠으면 빈 줄도 같이 뺀다.
  const extraId = r.extraAfterTable && rKey ? `extra.${rKey}` : null;
  const extraText = extraId ? tpl(extraId) : "";
  const extra =
    extraId && extraText
      ? `<p style="${P}"${edit(extraId)}>${fill(extraText)}</p><p style="${P}">&nbsp;</p>`
      : "";
  // 호반: 스파 안내 이미지 → 스파 문구 → 예약 캡처. 그 외: 예약 캡처 → 안내 이미지 → 추가 문구.
  h += r.guideFirst ? fixedHtml + extra + capHtml : capHtml + fixedHtml + extra;
  // 캡처는 선택이다(예약 불러오기가 생긴 뒤로). 없으면 자리 표시도 남기지 않는다 —
  // 그 표시가 메일에 그대로 나가면 빠뜨린 것처럼 읽힌다.

  const contactLines = [
    s.phone && `<br><span style="${G}">휴대폰: ${esc(s.phone)}</span>`,
  ].filter(Boolean).join("");
  const links = [
    s.email && `<a href="mailto:${esc(s.email)}">${esc(s.email)}</a>`,
    s.website && `<a href="http://${esc(s.website.replace(/^https?:\/\//, ""))}" style="color:#0563C1">${esc(s.website.replace(/^https?:\/\//, "").replace(/\/$/, ""))}</a>`,
  ].filter(Boolean).join(" | ");

  h += `${para("closing")}${blank}${para("thanks")}${blank}
${img.logo ? `<p style="${P}"><img src="${img.logo}" width="262" height="53" alt="로고"></p>` : ""}
<p style="${P}">&nbsp;</p>
${s.slogan ? `<p style="${P}"><b><span style="color:#1F3864">${esc(s.slogan)}</span></b></p>` : ""}
<p style="${P}"><b><span style="color:#0057A6">${val(s.name)}</span> <span style="color:#696B75">/&nbsp;${esc(s.orgLine)}</span></b>${contactLines}</p>
${s.address ? `<p style="${P}"><span style="${G}">${esc(s.address)}</span></p>` : ""}
${links ? `<p style="${P}">${links}</p>` : ""}
</div>`;
  return opts.editable ? h : forOutlook(h);
}

/**
 * Outlook(Word 엔진)은 CSS 글자색/배경을 놓치는 경우가 있어 옛 방식 태그를 같이 넣는다.
 * - 글자색: `<font color>`로 한 번 더 감싼다
 * - 노란 배경: `mso-highlight`(Word 형광펜) 추가
 */
function forOutlook(h: string): string {
  return h
    .replace(
      /<span style="color:([^;"]+)([^"]*)">([^<]*)<\/span>/g,
      '<font color="$1"><span style="color:$1$2">$3</span></font>',
    )
    .replace(/background:yellow/g, "background:yellow;mso-highlight:yellow");
}
