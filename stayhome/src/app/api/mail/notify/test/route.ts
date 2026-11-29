import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-helpers";
import { addDaysIso, todayKstIso } from "@/lib/utils";
import { getHolidays } from "@/lib/holidays-server";
import { holidayOracle } from "@/lib/holidays-kr";
import { composeReservationMail } from "@/lib/mail/auto";
import { assetsOf, loadNotifySetting } from "@/lib/mail/notify-settings";
import { sendMail } from "@/lib/mail/send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" };

/**
 * `POST /api/mail/notify/test` — 저장된 설정으로 **가짜 예약** 한 건의 알림을 보낸다.
 * 리조트 사이트에 로그인하지 않는다. 발송 설정(Gmail SMTP)과 서명·이미지가 제대로 실리는지 보는 용도.
 */
export async function POST() {
  await requireSession();
  const s = await loadNotifySetting();
  if (!s?.toEmail) {
    return NextResponse.json(
      { error: "no_email", message: "받을 메일 주소를 먼저 저장해 주세요." },
      { status: 400, headers: NO_STORE },
    );
  }
  const holidays = await getHolidays().catch(() => null);
  const checkin = addDaysIso(todayKstIso(), 30);
  const mail = composeReservationMail({
    slug: "HANWHA",
    reservation: {
      key: "test",
      name: "홍길동(테스트)",
      resNo: "0000",
      checkin,
      checkout: addDaysIso(checkin, 2),
      price: 196000,
      region: "설악",
      roomType: "스탠다드(테스트)",
      status: "확정예약",
    },
    assets: assetsOf(s),
    oracle: holidays ? holidayOracle(holidays.covered, holidays.years) : null,
  });
  try {
    await sendMail({ to: s.toEmail, ...mail, subject: `[테스트] ${mail.subject}` });
  } catch (e) {
    return NextResponse.json(
      { error: "send_failed", message: e instanceof Error ? e.message : String(e) },
      { status: 502, headers: NO_STORE },
    );
  }
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
