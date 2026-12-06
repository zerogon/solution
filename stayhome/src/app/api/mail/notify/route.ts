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
    signatureName: sig?.name ?? "",
    hasLogo: Boolean(s?.logo),
    fixedKeys: s ? Object.keys(coerceFixedImages(s.fixedImages)) : [],
    savedAt: s?.updatedAt?.toISOString() ?? null,
    configured: mailConfigured(),
  };
}
export type NotifyView = Awaited<ReturnType<typeof view>>;

export async function GET() {
  await requireSession();
  return NextResponse.json(await view(), { headers: NO_STORE });
}

/**
 * `PUT /api/mail/notify` — `{ toEmail, signature?, logo?, fixedImages? }`.
 * `signature`가 오면 서명·로고·안내 이미지를 **통째로** 브라우저 값으로 바꾼다.
 *
 * 발송은 사람이 [메일 보내기]를 누를 때뿐이라(`/api/mail/notify/send`) 켜기/끄기가 없다.
 * 주소를 바꿔도 보낸 기록(`notified_reservations`)은 그대로 둔다 — NEW는 "보낸 적 없음"이라는 뜻이다.
 */
export async function PUT(req: Request) {
  await requireSession();
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "bad_request" }, { status: 400, headers: NO_STORE });

  const toEmail = typeof body.toEmail === "string" ? body.toEmail.trim() : "";
  if (toEmail && !EMAIL_RE.test(toEmail)) {
    return NextResponse.json(
      { error: "bad_email", message: "메일 주소 형식이 아닙니다." },
      { status: 400, headers: NO_STORE },
    );
  }
  const assets =
    body.signature !== undefined
      ? {
          signature: { ...coerceSignature(body.signature) },
          logo: coerceImage(body.logo),
          fixedImages: coerceFixedImages(body.fixedImages),
        }
      : null;
  await prisma.mailNotifySetting.upsert({
    where: { id: SETTING_ID },
    create: {
      id: SETTING_ID,
      toEmail,
      signature: assets?.signature ?? { ...coerceSignature({}) },
      logo: assets?.logo ?? null,
      fixedImages: assets?.fixedImages ?? {},
    },
    update: { toEmail, ...(assets ?? {}) },
  });

  return NextResponse.json(await view(), { headers: NO_STORE });
}
