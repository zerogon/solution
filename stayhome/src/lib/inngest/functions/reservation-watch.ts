import { prisma } from "@/lib/prisma";
import { fetchResortReservations } from "@/crawlers/reservations-run";
import { getHolidays } from "@/lib/holidays-server";
import { holidayOracle } from "@/lib/holidays-kr";
import { esc } from "@/lib/mail/body";
import { composeReservationMail, fingerprintOf, WATCHED_SLUGS, type WatchedSlug } from "@/lib/mail/auto";
import { SETTING_ID, assetsOf, loadNotifySetting } from "@/lib/mail/notify-settings";
import { mailConfigured, sendMail } from "@/lib/mail/send";
import { parseDate, todayKstIso } from "@/lib/utils";
import { inngest } from "../client";

/**
 * 예약 자동 알림 — 리조트 예약내역에 **전에 없던 예약**이 보이면 예약확정 메일을 만들어
 * 운영자 메일(`MailNotifySetting.toEmail`)로 보낸다. 구성원에게 전달은 사람이 한다.
 *
 * **매일 13:00 KST 1회**(운영자 결정, 2026-11-29). 09:00 정기 수집과 12:00 백스톱이 끝난 뒤라
 * 브라우저가 겹치지 않는다 — `crawl-resort`의 전역 동시성 1은 함수 단위라 이 함수를 막지 못하므로
 * **시간대로** 떼어 둔다. `/mail`의 "지금 확인"(이벤트)도 같은 함수다.
 *
 * 규칙:
 * - "새 예약" = 사람 이름이 붙어 있고(법인 명의는 아직 아니다) 지문이 처음 보이는 예약.
 *   법인 명의로 잡아 둔 방은 사용자가 배정되는 순간 지문이 생겨 그때 알린다.
 * - 리조트별 첫 확인은 **기준선**이다 — 보내지 않고 적기만 한다(`baselinedSlugs`).
 * - 롯데는 대상이 아니다(`WATCHED_SLUGS` 주석).
 *
 * ⚠️ 구성원 이름이 Inngest에 남지 않게 한다. 예약 목록은 **한 `step.run` 안에서** 읽고·
 * 비교하고·보낸 뒤 버리며, step의 반환값(= Inngest에 저장되는 값)은 건수뿐이다.
 * 이 원칙 때문에 발송을 별도 step으로 떼지 않는다 — 떼려면 예약을 step 출력으로 넘겨야 한다.
 * 대신 step 안에서 시간을 재서, 60초 하드 킬 전에 남은 발송을 다음 확인으로 미룬다
 * (보내지 않은 예약은 지문을 적지 않으므로 다음에 다시 새 예약으로 잡힌다).
 *
 * 재시도는 없다(`retries: 0`). 실패의 대부분이 로그인이고, 반복 로그인 실패는 법인 실계정
 * 잠금 위험이다. 하루 1회 배치라 실패는 요약 메일로 알리고 다음 날에 맡긴다.
 */

/** 한 step(= 한 함수 호출)의 벽시계 상한. Vercel `maxDuration` 60초에서 여유를 둔다. */
const STEP_BUDGET_MS = 55_000;
/** 발송 한 통에 남겨 둘 최소 시간. 이보다 적게 남았으면 다음 확인으로 미룬다. */
const SEND_RESERVE_MS = 4_000;

export interface WatchResult {
  slug: WatchedSlug;
  /** 사이트가 준 예약 수(법인 명의 포함) */
  found?: number;
  /** 그중 사람 이름이 붙은 앞으로의 예약 */
  named?: number;
  /** 처음 보는 예약 */
  fresh?: number;
  sent?: number;
  /** 시간이 모자라 다음 확인으로 미룬 수 */
  deferred?: number;
  baseline?: boolean;
  skipped?: "inactive" | "no_account";
  error?: string;
}

async function watchSlug(
  slug: WatchedSlug,
  holidays: { covered: number[]; years: Parameters<typeof holidayOracle>[1] } | null,
): Promise<WatchResult> {
  const started = Date.now();
  const left = () => STEP_BUDGET_MS - (Date.now() - started);

  const resort = await prisma.resort.findUnique({
    where: { slug },
    select: { active: true, accounts: { select: { id: true }, take: 1 } },
  });
  if (!resort?.active) return { slug, skipped: "inactive" };
  if (resort.accounts.length === 0) return { slug, skipped: "no_account" };

  const setting = await loadNotifySetting();
  if (!setting?.enabled || !setting.toEmail) return { slug, skipped: "inactive" };

  const today = todayKstIso();
  const list = await fetchResortReservations(slug);
  const named = list.filter((r) => r.name && r.checkout >= today);

  const byFp = new Map<string, (typeof named)[number]>();
  for (const r of named) byFp.set(fingerprintOf(slug, r), r);

  // 퇴실일이 지난 지문은 더 비교할 일이 없다.
  await prisma.notifiedReservation.deleteMany({
    where: { slug, checkout: { lt: parseDate(today) } },
  });

  const known = new Set(
    (
      await prisma.notifiedReservation.findMany({
        where: { slug, fingerprint: { in: [...byFp.keys()] } },
        select: { fingerprint: true },
      })
    ).map((x) => x.fingerprint),
  );
  const fresh = [...byFp].filter(([fp]) => !known.has(fp));

  const base = { slug, found: list.length, named: named.length, fresh: fresh.length };

  if (!setting.baselinedSlugs.includes(slug)) {
    await prisma.notifiedReservation.createMany({
      data: fresh.map(([fingerprint, r]) => ({
        slug,
        fingerprint,
        checkout: parseDate(r.checkout),
        notifiedAt: null,
      })),
      skipDuplicates: true,
    });
    await prisma.mailNotifySetting.update({
      where: { id: SETTING_ID },
      data: { baselinedSlugs: { push: slug } },
    });
    return { ...base, sent: 0, deferred: 0, baseline: true };
  }

  const assets = assetsOf(setting);
  const oracle = holidays ? holidayOracle(holidays.covered, holidays.years) : null;
  let sent = 0;
  for (const [fingerprint, r] of fresh) {
    if (left() < SEND_RESERVE_MS) break;
    const mail = composeReservationMail({ slug, reservation: r, assets, oracle });
    await sendMail({
      to: setting.toEmail,
      ...mail,
      timeoutMs: Math.max(1_000, Math.min(10_000, left() - 2_000)),
    });
    await prisma.notifiedReservation.upsert({
      where: { slug_fingerprint: { slug, fingerprint } },
      create: { slug, fingerprint, checkout: parseDate(r.checkout), notifiedAt: new Date() },
      update: { notifiedAt: new Date() },
    });
    sent += 1;
  }
  return { ...base, sent, deferred: fresh.length - sent };
}

export const reservationWatch = inngest.createFunction(
  {
    id: "reservation-watch",
    name: "예약 자동 알림",
    concurrency: [{ limit: 1 }],
    retries: 0,
  },
  [{ cron: "TZ=Asia/Seoul 0 13 * * *" }, { event: "mail/reservation-watch.requested" }],
  async ({ step, logger }) => {
    // 끄여 있으면 아무것도 하지 않는다. step 출력에 주소를 싣지 않는다(불리언만).
    const gate = await step.run("load-setting", async () => {
      const s = await loadNotifySetting();
      return { enabled: Boolean(s?.enabled && s.toEmail), configured: mailConfigured() };
    });
    if (!gate.enabled) return { skipped: "disabled" };
    if (!gate.configured) {
      logger.warn("SMTP_USER/SMTP_PASS 미설정 — 예약 자동 알림을 건너뛴다");
      await step.run("record-unconfigured", () =>
        prisma.mailNotifySetting.update({
          where: { id: SETTING_ID },
          data: { lastRunAt: new Date(), lastResult: { error: "SMTP_USER/SMTP_PASS 미설정" } },
        }),
      );
      return { skipped: "unconfigured" };
    }

    // 공휴일을 못 받아도 알림은 보낸다 — 취소 마감일만 빈칸이 된다.
    const holidays = await step.run("holidays", async () => {
      try {
        const p = await getHolidays();
        return { covered: p.covered, years: p.years };
      } catch (e) {
        logger.warn(`공휴일 피드 실패: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      }
    });

    const results: WatchResult[] = [];
    for (const slug of WATCHED_SLUGS) {
      // 리조트 하나가 실패해도 나머지는 돈다 — 예외를 step 밖으로 내보내지 않는다.
      const r = await step.run(`watch-${slug}`, async (): Promise<WatchResult> => {
        try {
          return await watchSlug(slug, holidays);
        } catch (e) {
          return { slug, error: e instanceof Error ? e.message.slice(0, 300) : String(e) };
        }
      });
      results.push(r as WatchResult);
    }

    await step.run("record", async () => {
      const failed = results.filter((r) => r.error);
      await prisma.mailNotifySetting.update({
        where: { id: SETTING_ID },
        data: { lastRunAt: new Date(), lastResult: { results } as object },
      });
      if (failed.length === 0) return { failed: 0 };
      // 실패는 요약 한 통으로 알린다 — 크롤 실패 알림(`SLACK_WEBHOOK_URL`)과 달리 이 채널은 켜져 있다.
      const s = await loadNotifySetting();
      if (!s?.toEmail) return { failed: failed.length };
      try {
        await sendMail({
          to: s.toEmail,
          subject: `[자동] 예약 확인 실패 ${failed.length}곳 — ${failed.map((f) => f.slug).join(", ")}`,
          html: `<p>오늘 예약 자동 확인에서 아래 리조트를 읽지 못했습니다. 그 리조트의 새 예약은 다음 확인(또는 /mail의 "지금 확인")에서 잡힙니다.</p><ul>${failed
            .map((f) => `<li><b>${esc(f.slug)}</b> — ${esc(f.error ?? "")}</li>`)
            .join("")}</ul>`,
        });
      } catch (e) {
        logger.warn(`실패 요약 메일 발송 실패: ${e instanceof Error ? e.message : String(e)}`);
      }
      return { failed: failed.length };
    });

    const total = results.reduce((n, r) => n + (r.sent ?? 0), 0);
    logger.info(`reservation-watch: sent ${total}`, results);
    return { sent: total, results };
  },
);
