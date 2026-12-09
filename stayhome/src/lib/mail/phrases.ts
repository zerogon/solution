import { MAIL_RESORTS, MAIL_RESORT_KEYS } from "./resorts";

/**
 * 예약확정 메일의 **문구 블록** — 미리보기에서 직접 고칠 수 있는 단위(문단 하나 · 표의 라벨 칸 하나).
 *
 * 블록마다 id와 기본 템플릿(HTML)이 있고, 운영자가 고친 블록만 덮어쓰기(`Phrases`)로 저장된다
 * (브라우저 `localStorage` — `components/mail/mail-store.ts`). `buildBody`가 덮어쓰기 → 기본값 순으로 읽는다.
 *
 * 템플릿 안의 `{{cancel}}` · `{{team}}` · `{{name}}` · `{{prepay}}`는 **토큰**이다 — 예약·서명에서 오는
 * 값이라 문구와 따로 채워진다. 미리보기에서는 고칠 수 없는 조각으로 보이고, 저장할 때 다시 `{{…}}`가 된다.
 *
 * 이 모듈은 순수하다(클라이언트·서버 공용). 서버는 [메일 보내기] 요청에 실려 온 덮어쓰기를
 * `coercePhrases`로 걸러서만 쓴다 — 저장하지 않는다.
 */

export type Phrases = Partial<Record<string, string>>;

export const PHRASE_TOKENS = ["cancel", "team", "name", "prepay"] as const;

const rule1 = (contact: string) =>
  `<b>1.&nbsp;&nbsp; </b>객실 취소는 입실일 기준 10일 전이므로<b> <span style="background:yellow">취소는 {{cancel}}까지</span> </b>${contact}.`;

const COMMON: Record<string, string> = {
  hello: "안녕하세요",
  intro: "{{team}} {{name}}입니다.",
  lead: "신청하신 휴양소와 관련하여 객실 예약 확정 안내 드립니다.",
  guideTitle: "<b>[휴양소 예약 및 이용안내]</b>",
  rule1: rule1("연락 부탁드립니다"),
  rule1note:
    '<b><span style="background:yellow">(*10일 후 취소 시 1년간 신청 제한 및 위약금 발생)</span></b>',
  rule2:
    '<b><span style="color:blue">2. 해당 리조트에서 알림톡 발송되었으며, 일정 및 객실 타입 필히 확인 부탁드립니다.</span></b>',
  prepay3:
    "<b>3. 선 결제 방법: </b>알림톡 즉시결제 바로가기 URL → 개인 회원가입 → 로그아웃 → 즉시결제 바로가기 URL → 결제대기 페이지 → 결제완료",
  prepayWarn1:
    '<b><span style="color:red">※주의사항※ 개인 계정에서 예약취소 시 금액 환불만 진행되며 예약취소는 진행되지 않습니다.</span></b>',
  prepayWarn2:
    '<b><span style="color:red">예약취소를 원하시면 반드시 {{team}} 담당자에게 문의 바랍니다.</span></b>',
  tblTitle: "예약 정보",
  lblName: "예약자명",
  lblResort: "리조트명",
  lblResNo: "예약번호",
  lblDate: "예약일자",
  lblIn: "입실일",
  lblOut: "퇴실일",
  lblNote: "비고",
  lblPrice: "객실요금",
  lblRegion: "객실지역",
  lblRoomType: "객실타입",
  priceNotePrepay: "({{prepay}}까지 선결제 필수)",
  priceNoteOnsite: "(현장결제 필수)",
  closing: "안전한 휴양소 이용으로 즐거운 시간 보내시길 바랍니다😊",
  thanks: "감사합니다.",
};

/** 리조트 전용 블록: 1번 항목의 끝 문구가 다른 곳(`contact`)과 표 아래 추가 안내(`extraAfterTable`). */
function resortBlocks(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of MAIL_RESORT_KEYS) {
    const r = MAIL_RESORTS[k];
    if (r.contact) out[`rule1.${k}`] = rule1(r.contact);
    if (r.extraAfterTable) out[`extra.${k}`] = r.extraAfterTable;
  }
  return out;
}

export const PHRASE_DEFAULTS: Readonly<Record<string, string>> = { ...COMMON, ...resortBlocks() };

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
export const isPhraseId = (id: string) => has(PHRASE_DEFAULTS, id);

const MAX_PHRASE_CHARS = 4000;
const SAFE_VALUE = "[#a-zA-Z0-9(),.% ]+";
const SAFE_DECL = `(?:color|background|background-color):${SAFE_VALUE}`;
const ALLOWED_TAG = new RegExp(
  `</?(?:b|i|u)>|<br>|</span>|<span style="${SAFE_DECL}(?:;${SAFE_DECL})*;?">`,
  "g",
);

/** 문구에 쓸 수 있는 `style` 선언인가 — 글자색·배경색뿐이다. 화면의 직렬화(`phrase-dom.ts`)가 같이 쓴다. */
export function isSafeStyleDecl(prop: string, value: string): boolean {
  return new RegExp(`^${SAFE_DECL}$`).test(`${prop}:${value}`);
}

/**
 * 문구 HTML이 허용 형태뿐인가 — `b`·`i`·`u`·`br`과 색만 입힌 `span`. 그 밖의 태그·속성이 하나라도
 * 있으면 false다. 이 문자열은 미리보기에 그대로 그려지고 메일 본문으로 나간다.
 */
export function isSafePhraseHtml(html: string): boolean {
  return !/[<>]/.test(html.replace(ALLOWED_TAG, ""));
}

/** 저장소·요청 본문에서 읽은 값 → `Phrases`. 모르는 id · 너무 긴 값 · 허용 밖의 HTML은 버린다. */
export function coercePhrases(v: unknown): Phrases {
  const out: Phrases = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [id, html] of Object.entries(v as Record<string, unknown>)) {
    if (!isPhraseId(id) || typeof html !== "string") continue;
    if (html.length > MAX_PHRASE_CHARS || !isSafePhraseHtml(html)) continue;
    out[id] = html;
  }
  return out;
}
