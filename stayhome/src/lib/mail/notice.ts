import "server-only";
import { prisma } from "@/lib/prisma";
import { parseDate, todayKstIso } from "@/lib/utils";
import { BASELINE_SLUGS, fingerprintOf } from "./auto";
import { SETTING_ID } from "./notify-settings";
import type { FetchableSlug, FetchedReservation } from "./reservation";

/**
 * "예약 불러오기" 결과에 알림 상태(`notice`)를 붙인다 — 화면의 NEW 뱃지와 [메일 보내기]의 근거.
 *
 * 2026-12-06까지는 매일 13:00 크론이 같은 대조를 하고 **바로 발송**했다.
 * 운영자 요청으로 크론과 자동 발송을 없앴고, 대조는 사람이 불러올 때만 한다(이 함수).
 *
 * 규칙:
 * - 대상은 이름이 붙은 앞으로의 예약뿐이다. 법인 명의(`name === null`)는 사용자가 배정돼 이름이
 *   붙는 순간 지문이 생겨 그때 NEW가 된다.
 * - 지문이 표에 없으면 `"new"`, `notifiedAt`이 있으면 `"sent"`, 기준선(`notifiedAt == null`)이면 표시 없음.
 * - `BASELINE_SLUGS` 리조트를 **처음** 불러올 때는 그때 있던 예약을 전부 기준선으로 적고 NEW를 달지 않는다
 *   (`MailNotifySetting.baselinedSlugs`). 행 수로 판정하지 않는 이유: 예약 0건인 리조트가 영원히
 *   기준선 상태로 남는다.
 *
 * ⚠️ 표에는 이름이 아니라 HMAC 지문만 들어간다(`auto.ts`의 `fingerprintOf`). 응답에도 지문은 싣지 않는다.
 */
export async function annotateReservations(
  slug: FetchableSlug,
  list: FetchedReservation[],
): Promise<FetchedReservation[]> {
  const today = todayKstIso();

  // 퇴실일이 지난 지문은 더 비교할 일이 없다.
  await prisma.notifiedReservation.deleteMany({
    where: { slug, checkout: { lt: parseDate(today) } },
  });

  const fps = new Map<string, string>(); // key → fingerprint
  for (const r of list) {
    if (r.name && r.checkout >= today) fps.set(r.key, fingerprintOf(slug, r));
  }
  if (fps.size === 0) return list;

  const rows = await prisma.notifiedReservation.findMany({
    where: { slug, fingerprint: { in: [...new Set(fps.values())] } },
    select: { fingerprint: true, notifiedAt: true },
  });
  const known = new Map(rows.map((x) => [x.fingerprint, x.notifiedAt]));

  if (BASELINE_SLUGS.includes(slug)) {
    const setting = await prisma.mailNotifySetting.findUnique({
      where: { id: SETTING_ID },
      select: { baselinedSlugs: true },
    });
    if (!setting?.baselinedSlugs.includes(slug)) {
      const byFp = new Map(list.filter((r) => fps.has(r.key)).map((r) => [fps.get(r.key)!, r]));
      await prisma.notifiedReservation.createMany({
        data: [...byFp]
          .filter(([fp]) => !known.has(fp))
          .map(([fingerprint, r]) => ({ slug, fingerprint, checkout: parseDate(r.checkout), notifiedAt: null })),
        skipDuplicates: true,
      });
      await prisma.mailNotifySetting.upsert({
        where: { id: SETTING_ID },
        create: { id: SETTING_ID, toEmail: "", signature: {}, baselinedSlugs: [slug] },
        update: { baselinedSlugs: { push: slug } },
      });
      // 기준선: 보낸 적 있는 것만 "보냄"으로 보이고 나머지는 표시 없음.
      return list.map((r) => {
        const fp = fps.get(r.key);
        const at = fp ? known.get(fp) : undefined;
        return at ? { ...r, notice: "sent", sentAt: at.toISOString() } : r;
      });
    }
  }

  return list.map((r) => {
    const fp = fps.get(r.key);
    if (!fp) return r;
    if (!known.has(fp)) return { ...r, notice: "new" };
    const at = known.get(fp);
    return at ? { ...r, notice: "sent", sentAt: at.toISOString() } : r;
  });
}
