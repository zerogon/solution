import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth-helpers";
import { mailConfigured } from "@/lib/mail/send";
import {
  SETTING_ID,
  coerceFixedImages,
  coerceImage,
  coerceSignature,
  loadNotifySetting,
} from "@/lib/mail/notify-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" };
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

/** 화면에 필요한 것만 — 이미지 본문은 되돌려 주지 않는다(브라우저에 원본이 있다). */
async function view() {
  const s = await loadNotifySetting();
  const sig = s ? coerceSignature(s.signature) : null;
  return {
    toEmail: s?.toEmail ?? "",
    enabled: s?.enabled ?? false,
    signatureName: sig?.name ?? "",
    hasLogo: Boolean(s?.logo),
    fixedKeys: s ? Object.keys(coerceFixedImages(s.fixedImages)) : [],
    savedAt: s?.updatedAt?.toISOString() ?? null,
    lastRunAt: s?.lastRunAt?.toISOString() ?? null,
    lastResult: s?.lastResult ?? null,
    configured: mailConfigured(),
  };
}
export type NotifyView = Awaited<ReturnType<typeof view>>;

export async function GET() {
  await requireSession();
  return NextResponse.json(await view(), { headers: NO_STORE });
}

/**
 * `PUT /api/mail/notify` — `{ toEmail, enabled, signature?, logo?, fixedImages? }`.
 * `signature`가 오면 서명·로고·안내 이미지를 **통째로** 브라우저 값으로 바꾼다.
 *
 * 알림을 꺼진 상태에서 켜면(또는 받는 주소를 바꾸면) 기준선을 다시 잡는다 — 그 사이에 생긴
 * 예약을 한꺼번에 몰아 보내지 않는다. "켠 뒤로 생기는 예약"만 알린다.
 */
export async function PUT(req: Request) {
  await requireSession();
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "bad_request" }, { status: 400, headers: NO_STORE });

  const toEmail = typeof body.toEmail === "string" ? body.toEmail.trim() : "";
  const enabled = body.enabled === true;
  if (toEmail && !EMAIL_RE.test(toEmail)) {
    return NextResponse.json(
      { error: "bad_email", message: "메일 주소 형식이 아닙니다." },
      { status: 400, headers: NO_STORE },
    );
  }
  if (enabled && !toEmail) {
    return NextResponse.json(
      { error: "no_email", message: "받을 메일 주소를 넣어 주세요." },
      { status: 400, headers: NO_STORE },
    );
  }

  const prev = await loadNotifySetting();
  const assets =
    body.signature !== undefined
      ? {
          signature: { ...coerceSignature(body.signature) },
          logo: coerceImage(body.logo),
          fixedImages: coerceFixedImages(body.fixedImages),
        }
      : null;
  const rebaseline = enabled && (!prev?.enabled || prev.toEmail !== toEmail);

  await prisma.$transaction(async (tx) => {
    await tx.mailNotifySetting.upsert({
      where: { id: SETTING_ID },
      create: {
        id: SETTING_ID,
        toEmail,
        enabled,
        signature: assets?.signature ?? { ...coerceSignature({}) },
        logo: assets?.logo ?? null,
        fixedImages: assets?.fixedImages ?? {},
      },
      update: {
        toEmail,
        enabled,
        ...(assets ?? {}),
        ...(rebaseline ? { baselinedSlugs: [] } : {}),
      },
    });
    if (rebaseline) await tx.notifiedReservation.deleteMany({});
  });

  return NextResponse.json(await view(), { headers: NO_STORE });
}
