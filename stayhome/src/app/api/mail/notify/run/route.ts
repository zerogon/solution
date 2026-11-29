import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-helpers";
import { inngest } from "@/lib/inngest/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/mail/notify/run` — 예약 자동 알림을 지금 한 번 돌린다. 크론과 같은 Inngest 함수
 * (`reservation-watch`)라 브라우저는 이 요청이 아니라 Inngest 쪽 호출에서 뜬다. 결과는
 * 몇 분 뒤 `GET /api/mail/notify`의 `lastRunAt`/`lastResult`로 보인다.
 */
export async function POST() {
  await requireSession();
  await inngest.send({ name: "mail/reservation-watch.requested", data: { triggeredBy: "MANUAL" } });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store, private" } });
}
