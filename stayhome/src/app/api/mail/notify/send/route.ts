import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth-helpers";
import { getHolidays } from "@/lib/holidays-server";
import { holidayOracle } from "@/lib/holidays-kr";
import { composeReservationMail, fingerprintOf } from "@/lib/mail/auto";
import { assetsOf, loadNotifySetting } from "@/lib/mail/notify-settings";
import { FETCHABLE_RESORTS, type FetchedReservation } from "@/lib/mail/reservation";
import { isMailResortKey } from "@/lib/mail/resorts";
import { mailConfigured, sendMail } from "@/lib/mail/send";
import { parseDate } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 요청 본문에 구성원 이름이 있다 — 어디에도 남기지 않는다. */
const NO_STORE = { "Cache-Control": "no-store, private" };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : null);

/** 요청 본문 → `FetchedReservation`. 화면이 불러온 예약 한 건을 그대로 돌려보낸다. */
function coerceReservation(v: unknown): FetchedReservation | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const name = str(o.name, 300)?.trim();
  const checkin = str(o.checkin, 10);
  const checkout = str(o.checkout, 10);
  if (!name || !checkin || !checkout || !ISO_DATE.test(checkin) || !ISO_DATE.test(checkout)) return null;
  return {
    key: str(o.key, 300) ?? "",
    name,
    resNo: str(o.resNo, 300),
    checkin,
    checkout,
    price: typeof o.price === "number" && Number.isFinite(o.price) && o.price > 0 ? o.price : null,
    region: str(o.region, 300),
    roomType: str(o.roomType, 300),
    status: str(o.status, 300) ?? "",
  };
}

/**
 * `POST /api/mail/notify/send` — `{ resort: MailResortKey, reservation: FetchedReservation }`.
 * 불러온 예약 한 건의 예약확정 메일을 **설정한 내 메일 주소로** 보내고, 그 예약을 "보냄"으로 적는다.
 * 화면의 NEW 뱃지 옆 [메일 보내기]가 부른다. 본문은 예전 자동 알림과 같다(`composeReservationMail` —
 * "안녕하세요"부터, 받은 그대로 전달한다).
 *
 * 구성원 이름이 Gmail SMTP를 거쳐 운영자 메일로 나간다(2026-11-29 운영자 승인). DB에는 지문만 남긴다.
 */
export async function POST(req: Request) {
  await requireSession();
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const key = body?.resort;
  const slug = isMailResortKey(key) ? FETCHABLE_RESORTS[key] : undefined;
  const reservation = coerceReservation(body?.reservation);
  if (!slug || !reservation) {
    return NextResponse.json(
      { error: "bad_request", message: "보낼 예약 정보가 올바르지 않습니다." },
      { status: 400, headers: NO_STORE },
    );
  }

  const s = await loadNotifySetting();
  if (!s?.toEmail) {
    return NextResponse.json(
      { error: "no_email", message: "아래 '메일 발송 설정'에서 받을 메일 주소를 먼저 저장해 주세요." },
      { status: 400, headers: NO_STORE },
    );
  }
  if (!mailConfigured()) {
    return NextResponse.json(
      { error: "unconfigured", message: "발송 설정(SMTP_USER · SMTP_PASS)이 서버에 없습니다." },
      { status: 502, headers: NO_STORE },
    );
  }

  // 공휴일을 못 받아도 보낸다 — 취소 마감일만 빈칸이 된다("모른다"를 "휴일 아님"으로 읽지 않는다).
  const holidays = await getHolidays().catch(() => null);
  const mail = composeReservationMail({
    slug,
    reservation,
    assets: assetsOf(s),
    oracle: holidays ? holidayOracle(holidays.covered, holidays.years) : null,
  });
  try {
    await sendMail({ to: s.toEmail, ...mail });
  } catch (e) {
    return NextResponse.json(
      { error: "send_failed", message: e instanceof Error ? e.message : String(e) },
      { status: 502, headers: NO_STORE },
    );
  }

  const fingerprint = fingerprintOf(slug, reservation);
  const now = new Date();
  await prisma.notifiedReservation.upsert({
    where: { slug_fingerprint: { slug, fingerprint } },
    create: { slug, fingerprint, checkout: parseDate(reservation.checkout), notifiedAt: now },
    update: { notifiedAt: now },
  });

  return NextResponse.json({ ok: true, sentAt: now.toISOString() }, { headers: NO_STORE });
}
