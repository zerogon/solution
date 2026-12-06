"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";

import type { NotifyView } from "@/app/api/mail/notify/route";
import { MAIL_RESORTS, isMailResortKey } from "@/lib/mail/resorts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { loadFixedImages, loadSignature, store } from "./mail-store";

/**
 * 알림 메일 발송 설정 — 예약 목록의 NEW 옆 [메일 보내기]가 이 주소로 보낸다
 * (`/api/mail/notify/send`). 서명·로고·안내 이미지는 이 브라우저 값의 **사본**을 서버에 올린다 —
 * 그 메일은 서버에서 만들어지기 때문이다.
 *
 * 2026-12-06까지는 매일 13:00 크론이 자동으로 보냈다. 운영자 요청으로 없앴다 —
 * 켜기/끄기·"지금 확인"·마지막 확인 결과가 그래서 사라졌다.
 */

export const NOTIFY_QUERY_KEY = ["mail-notify"] as const;

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.message ?? body?.error ?? `HTTP ${res.status}`);
  return body as T;
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

export function MailNotifyCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: NOTIFY_QUERY_KEY, queryFn: () => call<NotifyView>("/api/mail/notify") });
  /** 고치는 중인 주소. null이면 서버 값을 그대로 보여 준다. */
  const [draft, setDraft] = useState<string | null>(null);
  const toEmail = draft ?? q.data?.toEmail ?? "";
  const dirty = draft !== null;

  const save = useMutation({
    mutationFn: () =>
      call<NotifyView>("/api/mail/notify", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toEmail,
          signature: loadSignature(),
          logo: store.get("logo"),
          fixedImages: loadFixedImages(),
        }),
      }),
    onSuccess: (v) => {
      qc.setQueryData(NOTIFY_QUERY_KEY, v);
      setDraft(null);
      toast.success("저장했습니다.");
    },
    onError: (e) => toast.error(e.message),
  });
  const test = useMutation({
    mutationFn: () => call("/api/mail/notify/test", { method: "POST" }),
    onSuccess: () => toast.success("테스트 메일을 보냈습니다. 받은편지함을 확인해 주세요."),
    onError: (e) => toast.error(e.message),
  });

  const v = q.data;
  const busy = save.isPending || test.isPending;
  const fixedLabels = (v?.fixedKeys ?? [])
    .filter(isMailResortKey)
    .map((k) => MAIL_RESORTS[k].label);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Send className="size-4" />
          알림 메일 발송 설정
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">
          예약을 불러오면 아직 알림 메일을 보내지 않은 예약(사람 이름이 붙은 것)에{" "}
          <span className="rounded-full bg-primary px-1.5 py-px text-[10px] font-semibold text-primary-foreground">
            NEW
          </span>{" "}
          가 붙습니다. 그 옆의 <b>메일 보내기</b>를 누르면 예약확정 메일을 아래 주소로 보내고, 받은 메일을
          그대로 전달하면 됩니다. 자동으로 보내지는 않습니다.
        </p>
        <p className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
          메일에는 구성원 이름이 들어가 Gmail(SMTP)을 거쳐 이 주소로 갑니다. 서버에는
          이름 없이 예약의 지문만 남깁니다.
        </p>

        {q.isPending ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : q.isError ? (
          <p className="text-destructive">{q.error.message}</p>
        ) : (
          <>
            {!v?.configured && (
              <p className="text-xs text-destructive">
                발송 설정(`SMTP_USER` · `SMTP_PASS`)이 서버에 없습니다. 등록 후 재배포해야 메일이 나갑니다.
              </p>
            )}
            <label className="block space-y-1">
              <span className="block text-xs text-muted-foreground">받을 메일 주소 (내 메일)</span>
              <Input
                type="email"
                value={toEmail}
                placeholder="me@example.com"
                onChange={(e) => setDraft(e.target.value)}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy} onClick={() => save.mutate()}>
                {save.isPending && <Loader2 className="animate-spin" />}
                저장 (서명·이미지 포함)
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || dirty || !v?.toEmail}
                onClick={() => test.mutate()}
              >
                테스트 메일
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              저장하면 이 브라우저의 서명·로고·고정 안내 이미지가 알림 메일에도 쓰입니다. 서명을
              고친 뒤에는 다시 저장해 주세요.
              {v?.savedAt && (
                <>
                  {" "}
                  서버 사본: 서명 {v.signatureName || "(이름 없음)"} · 로고 {v.hasLogo ? "있음" : "없음"} ·
                  안내 이미지 {fixedLabels.length ? fixedLabels.join(", ") : "없음"} (
                  <span className="font-mono tabular-nums">{fmtTime(v.savedAt)}</span>)
                </>
              )}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
