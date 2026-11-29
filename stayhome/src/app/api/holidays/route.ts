import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-helpers";
import { LabelMismatchError, getHolidays } from "@/lib/holidays-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Google 공개 캘린더의 한국 공휴일 프록시.
 *
 * 소비자는 사이드바 마감일 계산기(`DeadlineCalculator`)와 `/mail`이다(서버의 예약 자동 알림은
 * 이 라우트를 거치지 않고 `getHolidays()`를 직접 부른다).
 * 가져오기·캐시는 `src/lib/holidays-server.ts`(자동 알림과 공유), 파싱은 전부 `src/lib/holidays-ical.ts`에 있다 — 디버그 스크립트가 **같은 함수**를
 * 오프라인으로 돌려야 하기 때문이고, 그 이유는 그 파일 헤더에 있다.
 *
 * ## 왜 서버를 거치나
 * 키가 필요 없어졌는데도 프록시가 남는 이유 둘: calendar.google.com은 CORS를 열어주지
 * 않고, 100KB짜리 문서를 파싱해 10KB로 줄이는 일을 브라우저마다 반복시킬 이유가 없다.
 *
 * 세션 게이트는 `proxy.ts` + `auth.config.ts`가 자동으로 건다(`/api/holidays`는
 * `isPublic`에 없다). 그래도 다른 라우트들과 같이 여기서 한 번 더 부른다.
 *
 * ## 파라미터가 없다
 * 한 문서가 모든 연도를 덮으므로 연도를 고를 이유가 없다. 덕분에 클라이언트의
 * react-query 키가 상수가 되고, 날짜를 오가며 캐시 엔트리가 늘던 일이 사라진다.
 */

export async function GET() {
  await requireSession();

  try {
    return NextResponse.json(await getHolidays());
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.warn("[holidays] upstream failed:", message);
    return NextResponse.json(
      {
        error: e instanceof LabelMismatchError ? "label_mismatch" : "upstream_failed",
        message,
      },
      { status: 502 },
    );
  }
}
