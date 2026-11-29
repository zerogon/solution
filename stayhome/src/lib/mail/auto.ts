import { createHash, createHmac } from "node:crypto";
import { deadlineIso } from "@/lib/business-days";
import type { HolidayOracle } from "@/lib/holidays-kr";
import { LEAD_DAYS } from "@/components/app-shell/deadline-shared";
import { buildBody, esc, fmtDot, subjectOf, type MailSignature } from "./body";
import { buildEml } from "./eml";
import { MAIL_RESORTS, type MailResortKey } from "./resorts";
import type { FetchableSlug, FetchedReservation } from "./reservation";

/**
 * 예약 자동 알림의 순수한 부분 — 지문과 메일 조립. 크롤·DB·발송은 `reservation-watch`가 한다.
 *
 * 사람이 누르는 `/mail`(`MailComposer`)이 화면에서 하는 변환을 서버에서 똑같이 한다:
 * 불러온 예약 한 건 → `MailData` → `buildBody`. 본문 문자열이 같은 함수에서 나오므로
 * 자동 메일과 손으로 만든 메일이 갈라지지 않는다.
 *
 * `server-only`를 걸지 않은 이유: 오프라인 점검 스크립트(`debug-mail.ts`)가 이 파일을 직접
 * 부른다. 클라이언트에서 import할 일은 없다(`node:crypto`라 번들이 거부한다).
 */

/**
 * 자동으로 확인하는 리조트. **롯데가 없다** — 롯데는 이름을 넣어야만 예약을 불러올 수 있어
 * (목록 한 페이지 5~10초, 50초 예산) "전에 없던 예약"을 알아낼 방법이 없다(운영자 확인, 2026-11-29).
 */
export const WATCHED_SLUGS = ["HANWHA", "RESOM", "SONO", "OAKVALLEY", "KENSINGTON"] as const;
export type WatchedSlug = (typeof WATCHED_SLUGS)[number] & FetchableSlug;

/**
 * 크롤러 슬러그 → 메일 양식. 소노만 갈린다 — 같은 계정·같은 목록인데 펫 객실은 양식이 다르다.
 * 예약 한 건에서 알 수 있는 단서는 객실타입뿐이라 거기 "펫"이 있으면 펫 양식으로 본다.
 */
export function mailKeyFor(slug: WatchedSlug, r: Pick<FetchedReservation, "roomType">): MailResortKey {
  switch (slug) {
    case "HANWHA":
      return "hanwha";
    case "RESOM":
      return "hoban";
    case "OAKVALLEY":
      return "oak";
    case "KENSINGTON":
      return "kensington";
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
export function fingerprintOf(slug: WatchedSlug, r: FetchedReservation): string {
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
  /** 메일에 빈칸으로 남은 항목 — 알림 머리말에 적는다. */
  missing: string[];
}

function splitDataUrl(u: string): { type: string; b64: string } | null {
  const m = u.match(/^data:([^;]+);base64,(.*)$/);
  return m ? { type: m[1], b64: m[2] } : null;
}

const extOf = (type: string) => (type === "image/jpeg" ? "jpg" : "png");

/**
 * 운영자에게 가는 알림 한 통. 내용은 두 겹이다:
 * - 본문 = 머리말 한 단락 + `/mail`이 만드는 것과 같은 예약확정 메일 본문(그대로 전달할 수 있다)
 * - 첨부 = 같은 메일의 `.eml`(Outlook에서 열면 "보내기 전 새 메일" — 받는 사람만 넣고 보낸다)
 *
 * `oracle`이 null이면 공휴일을 판정하지 못한 것이고, 취소 마감일은 **비워 둔다**
 * ("모른다"를 "휴일 아님"으로 읽지 않는다 — `business-days.ts`).
 */
export function composeReservationMail(opts: {
  slug: WatchedSlug;
  reservation: FetchedReservation;
  assets: AutoMailAssets;
  oracle: HolidayOracle | null;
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

  const missing = [
    !data.resNo && "예약번호",
    !data.price && "객실요금",
    cfg.prepay && "선결제 기한",
    !data.region && "객실지역",
    !data.roomType && "객실타입",
    !cancelIso && "취소 마감일",
    !assets.signature.name && "서명 이름",
  ].filter((x): x is string => Boolean(x));

  // 인라인 이미지: 안내 이미지 → 로고 순서. `buildBody`는 src 문자열만 받으므로 cid를 넘긴다.
  const images = [
    { role: "fixed" as const, url: assets.fixedImages[key] ?? null },
    { role: "logo" as const, url: assets.logo },
  ].flatMap(({ role, url }) => {
    const split = url ? splitDataUrl(url) : null;
    return split ? [{ role, url: url!, ...split, cid: `${role}@stayhome` }] : [];
  });
  const cidOf = (role: "fixed" | "logo") => {
    const img = images.find((i) => i.role === role);
    return img ? `cid:${img.cid}` : null;
  };

  const body = buildBody(data, { captures: [], fixed: cidOf("fixed"), logo: cidOf("logo") });

  const eml = buildEml({
    subject: subjectOf(cfg),
    to: "",
    images: images.map((i) => ({ dataUrl: i.url, name: `${i.role}.${extOf(i.type)}` })),
    buildHtml: (cids) => {
      const at = (role: "fixed" | "logo") => {
        const idx = images.findIndex((i) => i.role === role);
        return idx >= 0 ? cids[idx] : null;
      };
      return buildBody(data, { captures: [], fixed: at("fixed"), logo: at("logo") });
    },
  });

  const F = "font-family:'맑은 고딕','Malgun Gothic',sans-serif;font-size:10pt;";
  const lead = `<div style="${F}border:1px solid #9ec5d6;background:#eef7fb;padding:8px 12px;margin-bottom:16px">
<p style="margin:0;${F}"><b>새 예약이 확인돼 예약확정 메일을 만들었습니다.</b> (${esc(cfg.label)} · ${esc(fmtDot(r.checkin))} 입실)</p>
<p style="margin:4px 0 0;${F}">첨부한 <b>.eml</b>을 Outlook에서 열면 받는 사람만 넣고 바로 보낼 수 있습니다. 이 메일을 전달해도 됩니다 — 그때는 이 안내 상자를 지워 주세요.</p>
${missing.length ? `<p style="margin:4px 0 0;${F}color:#9a3412">빈칸(노란 □□)으로 남은 항목: ${esc(missing.join(", "))}</p>` : ""}
</div>`;

  const safeName = (data.name || "예약").replace(/[\\/:*?"<>|\s]+/g, "_");
  return {
    subject: `[자동] ${subjectOf(cfg)} — ${data.name} ${fmtDot(r.checkin)}`,
    html: `<html><head><meta charset="utf-8"></head><body>${lead}${body}</body></html>`,
    attachments: [
      ...images.map((i) => ({
        filename: `${i.role}.${extOf(i.type)}`,
        content: i.b64,
        contentType: i.type,
        contentId: i.cid,
      })),
      {
        filename: `예약확정_${safeName}_${r.checkin}.eml`,
        content: Buffer.from(eml, "utf8").toString("base64"),
        contentType: "message/rfc822",
      },
    ],
    missing,
  };
}
