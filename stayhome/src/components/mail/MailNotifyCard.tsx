"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Loader2 } from "lucide-react";
import { toast } from "sonner";

import type { NotifyView } from "@/app/api/mail/notify/route";
import { MAIL_RESORTS, isMailResortKey } from "@/lib/mail/resorts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { loadFixedImages, loadSignature, store } from "./mail-store";

/**
 * 예약 자동 알림 설정 — 새 예약이 보이면 예약확정 메일을 만들어 이 주소로 보낸다
 * (`reservation-watch`, 매일 13:00). 서명·로고·안내 이미지는 이 브라우저 값의 **사본**을
 * 서버에 올린다 — 자동 메일은 브라우저 없이 만들어지기 때문이다.
 */

const QUERY_KEY = ["mail-notify"] as const;

const SLUG_LABEL: Record<string, string> = {
  HANWHA: "한화",
  RESOM: "리솜(호반)",
  SONO: "소노(대명)",
  OAKVALLEY: "오크밸리",
  KENSINGTON: "켄싱턴",
};

type ResultRow = {
  slug: string;
  found?: number;
  named?: number;
  fresh?: number;
  sent?: number;
  deferred?: number;
  baseline?: boolean;
  skipped?: string;
  error?: string;
};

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

function describe(r: ResultRow): string {
  if (r.error) return `실패 — ${r.error}`;
  if (r.skipped === "inactive") return "건너뜀 (리조트 꺼짐)";
  if (r.skipped === "no_account") return "건너뜀 (계정 없음)";
  if (r.baseline) return `기준선 ${r.named ?? 0}건 기록 (보내지 않음)`;
  const parts = [`새 예약 ${r.fresh ?? 0}건 · 발송 ${r.sent ?? 0}건`];
  if (r.deferred) parts.push(`다음으로 미룸 ${r.deferred}건`);
  return parts.join(" · ");
}

export function MailNotifyCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: QUERY_KEY, queryFn: () => call<NotifyView>("/api/mail/notify") });
  /** 고치는 중인 값. null이면 서버 값을 그대로 보여 준다. */
  const [draft, setDraft] = useState<{ toEmail: string; enabled: boolean } | null>(null);
  const toEmail = draft?.toEmail ?? q.data?.toEmail ?? "";
  const enabled = draft?.enabled ?? q.data?.enabled ?? false;
  const dirty = draft !== null;
  const edit = (patch: Partial<{ toEmail: string; enabled: boolean }>) =>
    setDraft({ toEmail, enabled, ...patch });

  const save = useMutation({
    mutationFn: () =>
      call<NotifyView>("/api/mail/notify", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toEmail,
          enabled,
          signature: loadSignature(),
          logo: store.get("logo"),
          fixedImages: loadFixedImages(),
        }),
      }),
    onSuccess: (v) => {
      qc.setQueryData(QUERY_KEY, v);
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
  const run = useMutation({
    mutationFn: () => call("/api/mail/notify/run", { method: "POST" }),
    onSuccess: () =>
      toast.success("확인을 시작했습니다. 리조트마다 로그인하므로 몇 분 걸립니다 — 결과는 이 카드에 보입니다."),
    onError: (e) => toast.error(e.message),
  });

  const v = q.data;
  const results = (v?.lastResult as { results?: ResultRow[]; error?: string } | null) ?? null;
  const busy = save.isPending || test.isPending || run.isPending;
  const fixedLabels = (v?.fixedKeys ?? [])
    .filter(isMailResortKey)
    .map((k) => MAIL_RESORTS[k].label);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BellRing className="size-4" />
          새 예약 자동 알림
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">
          매일 <span className="font-mono tabular-nums">13:00</span>에 한화·리솜·소노·오크밸리·켄싱턴 예약내역을
          읽어, 전에 없던 예약(사람 이름이 붙은 것)이 있으면 예약확정 메일을 만들어 아래 주소로 보냅니다.
          롯데는 이름을 넣어야만 불러올 수 있어 자동으로 확인하지 않습니다. 켠 뒤 첫 확인은 그때 있던
          예약을 기록만 하고 보내지 않습니다.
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
              <span className="block text-xs text-muted-foreground">받을 메일 주소</span>
              <Input
                type="email"
                value={toEmail}
                placeholder="me@example.com"
                onChange={(e) => edit({ toEmail: e.target.value })}
              />
            </label>
            <label className="flex items-center gap-2">
              <Checkbox
                checked={enabled}
                onCheckedChange={(checked) => edit({ enabled: checked })}
              />
              자동 알림 켜기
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
              <Button
                size="sm"
                variant="outline"
                disabled={busy || dirty || !v?.enabled}
                onClick={() => run.mutate()}
              >
                지금 확인
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              저장하면 이 브라우저의 서명·로고·고정 안내 이미지가 서버의 자동 메일에도 쓰입니다. 서명을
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

            <div className="space-y-1 border-t pt-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium">마지막 확인</span>
                <button
                  type="button"
                  className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                  onClick={() => void q.refetch()}
                >
                  새로고침
                </button>
              </div>
              {v?.lastRunAt ? (
                <>
                  <p className="font-mono text-xs tabular-nums text-muted-foreground">{fmtTime(v.lastRunAt)}</p>
                  {results?.error && <p className="text-xs text-destructive">{results.error}</p>}
                  <ul className="space-y-0.5 text-xs">
                    {(results?.results ?? []).map((r) => (
                      <li key={r.slug} className={r.error ? "text-destructive" : undefined}>
                        <span className="font-medium">{SLUG_LABEL[r.slug] ?? r.slug}</span> — {describe(r)}
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">아직 없습니다.</p>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
