import nodemailer from "nodemailer";
import type { MailAttachment } from "./auto";

/**
 * 메일 발송 — Gmail SMTP(`smtp.gmail.com:465`) + 앱 비밀번호, `nodemailer`.
 *
 * 환경변수 둘(Sensitive):
 * - `SMTP_USER` — 보내는 Gmail 주소. 받는 쪽에는 이 주소가 보낸 메일로 보인다.
 * - `SMTP_PASS` — 그 계정의 **앱 비밀번호**(16자, 2단계 인증을 켜야 만들 수 있다). 계정 비밀번호가 아니다.
 *
 * 받는 주소에 제한이 없다(도메인 인증 불필요). 개인 Gmail 하루 한도 ~500통.
 * 2026-11-29 Resend에서 바꿨다 — Resend 기본 발신 주소는 가입 메일로만 보낼 수 있었다.
 *
 * ⚠️ 본문에 구성원 이름이 있다. 여기서 로그를 찍을 때는 건수·상태코드만 — 제목도 찍지 않는다.
 */

export class MailNotConfiguredError extends Error {}

export function mailConfigured(): boolean {
  return Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);
}

export async function sendMail(opts: {
  to: string;
  subject: string;
  html: string;
  attachments?: MailAttachment[];
  timeoutMs?: number;
}): Promise<{ id: string | null }> {
  const user = process.env.SMTP_USER;
  // 구글이 앱 비밀번호를 4자씩 띄어 보여 준다 — 그대로 붙여 넣어도 되게 공백을 뗀다.
  const pass = process.env.SMTP_PASS?.replace(/\s+/g, "");
  if (!user || !pass) throw new MailNotConfiguredError("SMTP_USER / SMTP_PASS가 설정되지 않았습니다.");

  const timeout = opts.timeoutMs ?? 15_000;
  const transport = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user, pass },
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
  });
  try {
    const info = await transport.sendMail({
      from: { name: "Welfare Stay", address: user },
      to: opts.to,
      subject: opts.subject,
      html: opts.html,
      attachments: opts.attachments?.map((a) => ({
        filename: a.filename,
        content: Buffer.from(a.content, "base64"),
        contentType: a.contentType,
        ...(a.contentId ? { cid: a.contentId } : {}),
      })),
    });
    return { id: info.messageId ?? null };
  } catch (e) {
    // SMTP 오류 메시지는 응답 코드·서버 문구다(예: 535 인증 실패) — 수신자·제목을 담지 않는다.
    const err = e as { responseCode?: number; message?: string };
    throw new Error(`SMTP ${err.responseCode ?? ""} ${err.message ?? String(e)}`.slice(0, 300));
  } finally {
    transport.close();
  }
}
