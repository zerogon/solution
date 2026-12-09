import { createHash, createHmac } from "node:crypto";
import { deadlineIso } from "@/lib/business-days";
import type { HolidayOracle } from "@/lib/holidays-kr";
import { LEAD_DAYS } from "@/components/app-shell/deadline-shared";
import { buildBody, subjectOf, type MailSignature } from "./body";
import type { Phrases } from "./phrases";
import { MAIL_RESORTS, type MailResortKey } from "./resorts";
import type { FetchableSlug, FetchedReservation } from "./reservation";

/**
 * 예약 알림의 순수한 부분 — 지문과 메일 조립. 지문 대조는 `notice.ts`(예약 불러오기 때),
 * 발송은 `/api/mail/notify/send`(운영자가 [메일 보내기]를 누를 때)가 한다.
 *
 * 사람이 누르는 `/mail`(`MailComposer`)이 화면에서 하는 변환을 서버에서 똑같이 한다:
 * 불러온 예약 한 건 → `MailData` → `buildBody`. 본문 문자열이 같은 함수에서 나오므로
 * 버튼으로 보내는 알림 메일과 화면에서 만든 메일이 갈라지지 않는다.
 *
 * `server-only`를 걸지 않은 이유: 오프라인 점검 스크립트(`debug-mail.ts`)가 이 파일을 직접
 * 부른다. 클라이언트에서 import할 일은 없다(`node:crypto`라 번들이 거부한다).
 */

/**
 * 기준선을 잡는 리조트 — 예약내역을 **통째로** 불러오는 곳. 처음 불러올 때 그때 있던 예약을
 * 전부 "이미 본 것"으로 적어 NEW를 달지 않는다(안 그러면 앞으로의 예약 전부가 NEW로 뜬다).
 * **롯데가 없다** — 이름 검색으로만 불러오므로 "그때 있던 예약 전부"라는 것이 없다.
 * 롯데는 "보낸 적 없음 = NEW"다.
 */
export const BASELINE_SLUGS: readonly FetchableSlug[] = ["HANWHA", "RESOM", "SONO", "OAKVALLEY", "KENSINGTON"];

/**
 * 크롤러 슬러그 → 메일 양식. 소노만 갈린다 — 같은 계정·같은 목록인데 펫 객실은 양식이 다르다.
 * 예약 한 건에서 알 수 있는 단서는 객실타입뿐이라 거기 "펫"이 있으면 펫 양식으로 본다.
 */
export function mailKeyFor(slug: FetchableSlug, r: Pick<FetchedReservation, "roomType">): MailResortKey {
  switch (slug) {
    case "HANWHA":
      return "hanwha";
    case "RESOM":
      return "hoban";
    case "OAKVALLEY":
      return "oak";
    case "KENSINGTON":
      return "kensington";
    case "LOTTE":
      return "lotte";
    case "SONO":
      return /펫|pet/i.test(r.roomType ?? "") ? "daemyungPet" : "daemyung";
  }
}

let fpKey: Buffer | null = null;
function fingerprintKey(): Buffer {
  if (fpKey) return fpKey;
  const secret = process.env.RESORT_CRED_SECRET;
  if (!secret) throw new Error("RESORT_CRED_SECRET is not set (지문 키를 유도할 수 없다)");
  // 자격증명 암호화 키를 그대로 쓰지 않고 용도를 섞어 유도한다.
  fpKey = createHash("sha256").update(`stayhome.notify-fingerprint|${secret}`).digest();
  return fpKey;
}

/**
 * 예약 한 건의 지문. 이름이 들어가므로 **평범한 해시가 아니라 HMAC**이다 — 이름·날짜·객실은
 * 경우의 수가 작아 키 없는 해시는 표만으로 되짚을 수 있다.
 *
 * 사이트의 내부 번호가 아니라 화면에 보이는 칸들로 만든다(`FetchedReservation.key`는 목록 안에서만
 * 유효하다). 칸 하나가 바뀌면 새 예약으로 잡힌다 — 사용자 배정·교체·날짜 변경 모두 다시 알려야 하는 일이다.
 */
export function fingerprintOf(slug: FetchableSlug, r: FetchedReservation): string {
  const parts = [slug, r.resNo, r.checkin, r.checkout, r.region, r.roomType, r.name]
    .map((v) => (v ?? "").replace(/\s+/g, " ").trim());
  return createHmac("sha256", fingerprintKey()).update(parts.join("\u001f")).digest("hex");
}

export interface AutoMailAssets {
  signature: MailSignature;
  logo: string | null;
  fixedImages: Partial<Record<MailResortKey, string>>;
}

export interface MailAttachment {
  filename: string;
  /** base64 */
  content: string;
  contentType: string;
  /** 있으면 본문의 `cid:`가 가리키는 인라인 이미지 */
  contentId?: string;
}

export interface ComposedMail {
  subject: string;
  html: string;
  attachments: MailAttachment[];
}

function splitDataUrl(u: string): { type: string; b64: string } | null {
  const m = u.match(/^data:([^;]+);base64,(.*)$/);
  return m ? { type: m[1], b64: m[2] } : null;
}

const extOf = (type: string) =>
  type === "image/jpeg" ? "jpg" : type === "image/gif" ? "gif" : type === "image/webp" ? "webp" : "png";

/**
 * 운영자에게 가는 알림 한 통. 운영자가 **받은 그대로 구성원에게 전달**하므로 본문은 `/mail`이
 * 만드는 예약확정 메일에서 제목 줄만 뺀 것("안녕하세요"부터)이고, 안내 머리말도 `.eml` 첨부도 없다.
 * 첨부는 본문이 `cid:`로 가리키는 인라인 이미지(예약 캡처·안내 이미지·로고)뿐이다.
 * `captures`는 운영자가 화면에서 올린 예약 화면 캡처(data URL)다 — 표 아래에 들어가고 저장하지 않는다.
 * 제목은 양식 제목 그대로다 — 전달하면 "FW:"만 붙는다(운영자 요청 2026-11-29).
 *
 * 빈칸(선결제 기한·판정 못 한 취소 마감일 등)은 본문의 노란 □□로 남는다 — 전달 전에 채울 것.
 * `oracle`이 null이면 공휴일을 판정하지 못한 것이고, 취소 마감일은 **비워 둔다**
 * ("모른다"를 "휴일 아님"으로 읽지 않는다 — `business-days.ts`).
 */
export function composeReservationMail(opts: {
  slug: FetchableSlug;
  reservation: FetchedReservation;
  assets: AutoMailAssets;
  oracle: HolidayOracle | null;
  captures?: string[];
  /** 운영자가 미리보기에서 고친 문구 — 요청에 실려 온 것을 `coercePhrases`로 거른 값. */
  phrases?: Phrases;
}): ComposedMail {
  const { slug, reservation: r, assets, oracle } = opts;
  const key = mailKeyFor(slug, r);
  const cfg = MAIL_RESORTS[key];

  const cancel = oracle ? deadlineIso(r.checkin, LEAD_DAYS, oracle) : null;
  const cancelIso = cancel?.ok ? cancel.iso : null;

  const data = {
    resort: cfg,
    name: (r.name ?? "").trim(),
    resNo: (r.resNo ?? "").trim(),
    checkin: r.checkin,
    checkout: r.checkout,
    // 선결제 기한은 사이트 예약내역에 없다(사람이 알림톡을 보고 넣는 값) — 빈칸으로 남는다.
    prepay: "",
    price: r.price ? r.price.toLocaleString("ko-KR") : "",
    region: (r.region ?? "").trim(),
    roomType: (r.roomType ?? "").trim(),
    cancelIso,
    signature: assets.signature,
  };

  // 인라인 이미지: 캡처 → 안내 이미지 → 로고 순서. `buildBody`는 src 문자열만 받으므로 cid를 넘긴다.
  const captureImages = (opts.captures ?? []).flatMap((url, i) => {
    const split = splitDataUrl(url);
    return split ? [{ role: `capture${i + 1}`, ...split, cid: `capture${i + 1}@stayhome` }] : [];
  });
  const fixedImages = [
    { role: "fixed" as const, url: assets.fixedImages[key] ?? null },
    { role: "logo" as const, url: assets.logo },
  ].flatMap(({ role, url }) => {
    const split = url ? splitDataUrl(url) : null;
    return split ? [{ role, ...split, cid: `${role}@stayhome` }] : [];
  });
  const images = [...captureImages, ...fixedImages];
  const cidOf = (role: "fixed" | "logo") => {
    const img = fixedImages.find((i) => i.role === role);
    return img ? `cid:${img.cid}` : null;
  };

  // 받은 메일을 그대로 전달하므로 본문은 "안녕하세요"부터 — 제목 줄도 안내 상자도 없다.
  const body = buildBody(
    data,
    { captures: captureImages.map((i) => `cid:${i.cid}`), fixed: cidOf("fixed"), logo: cidOf("logo") },
    { omitTitle: true, phrases: opts.phrases },
  );

  return {
    subject: subjectOf(cfg),
    html: `<html><head><meta charset="utf-8"></head><body>${body}</body></html>`,
    attachments: images.map((i) => ({
      filename: `${i.role}.${extOf(i.type)}`,
      content: i.b64,
      contentType: i.type,
      contentId: i.cid,
    })),
  };
}
