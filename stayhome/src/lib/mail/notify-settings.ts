import "server-only";
import { prisma } from "@/lib/prisma";
import type { MailSignature } from "./body";
import { MAIL_RESORT_KEYS, type MailResortKey } from "./resorts";
import type { AutoMailAssets } from "./auto";

/** `MailNotifySetting`은 행이 하나뿐이다. */
export const SETTING_ID = "default";

const SIGNATURE_KEYS: (keyof MailSignature)[] = [
  "name",
  "team",
  "orgLine",
  "phone",
  "address",
  "email",
  "website",
  "slogan",
];

/** jsonb에서 읽은 값 또는 요청 본문 → `MailSignature`. 모르는 키는 버리고 문자열만 받는다. */
export function coerceSignature(v: unknown): MailSignature {
  const src = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const out = {} as MailSignature;
  for (const k of SIGNATURE_KEYS) {
    const x = src[k];
    out[k] = typeof x === "string" ? x.slice(0, 300) : "";
  }
  return out;
}

const isImageDataUrl = (v: unknown): v is string =>
  typeof v === "string" && /^data:image\/(png|jpeg|gif|webp);base64,/.test(v);

export function coerceImage(v: unknown): string | null {
  return isImageDataUrl(v) ? v : null;
}

export function coerceFixedImages(v: unknown): Partial<Record<MailResortKey, string>> {
  const src = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const out: Partial<Record<MailResortKey, string>> = {};
  for (const k of MAIL_RESORT_KEYS) if (isImageDataUrl(src[k])) out[k] = src[k] as string;
  return out;
}

export async function loadNotifySetting() {
  return prisma.mailNotifySetting.findUnique({ where: { id: SETTING_ID } });
}

export function assetsOf(
  s: NonNullable<Awaited<ReturnType<typeof loadNotifySetting>>>,
): AutoMailAssets {
  return {
    signature: coerceSignature(s.signature),
    logo: coerceImage(s.logo),
    fixedImages: coerceFixedImages(s.fixedImages),
  };
}
