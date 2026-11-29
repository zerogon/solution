import type { MailAttachment } from "./auto";

/**
 * 메일 발송 — Resend HTTP API (https://resend.com/docs/api-reference/emails/send-email).
 *
 * SDK 없이 `fetch` 한 번이다. 설정은 환경변수 둘:
 * - `RESEND_API_KEY` (필수, Sensitive). 없으면 `MailNotConfiguredError`.
 * - `MAIL_FROM` (선택). 기본값 `onboarding@resend.dev`는 도메인 인증 없이 쓸 수 있는 대신
 *   **Resend 가입 메일로만** 보낼 수 있다 — 받는 사람이 운영자 본인뿐인 이 기능에는 그걸로 충분하다.
 *   다른 주소로 받으려면 Resend에서 도메인을 인증하고 그 도메인 주소를 여기에 넣는다.
 *
 * ⚠️ 본문에 구성원 이름이 있다. 여기서 로그를 찍을 때는 건수·상태코드만 — 제목도 찍지 않는다.
 */

export class MailNotConfiguredError extends Error {}

const DEFAULT_FROM = "Welfare Stay <onboarding@resend.dev>";

export function mailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

export async function sendMail(opts: {
  to: string;
  subject: string;
  html: string;
  attachments?: MailAttachment[];
  timeoutMs?: number;
}): Promise<{ id: string | null }> {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new MailNotConfiguredError("RESEND_API_KEY가 설정되지 않았습니다.");

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.MAIL_FROM || DEFAULT_FROM,
      to: [opts.to],
      subject: opts.subject,
      html: opts.html,
      attachments: opts.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content,
        content_type: a.contentType,
        ...(a.contentId ? { content_id: a.contentId } : {}),
      })),
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
  });
  const text = await res.text();
  if (!res.ok) {
    // Resend의 오류 본문은 { name, message } — 수신자·제목을 되울리지 않는다.
    throw new Error(`Resend ${res.status}: ${text.slice(0, 300)}`);
  }
  try {
    return { id: (JSON.parse(text) as { id?: string }).id ?? null };
  } catch {
    return { id: null };
  }
}
