"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CloudDownload, Copy, ImagePlus, Loader2, Mail, Pencil, RotateCcw, Send, X } from "lucide-react";
import { toast } from "sonner";

import { cn, diffDaysIso } from "@/lib/utils";
import { deadlineIso } from "@/lib/business-days";
import { holidayOracle } from "@/lib/holidays-kr";
import { HOLIDAYS_QUERY_KEY, fetchHolidays } from "@/lib/holidays-client";
import { buildBody, fmtDot, fmtMd, subjectOf, type MailSignature } from "@/lib/mail/body";
import { buildEml, type EmlImage } from "@/lib/mail/eml";
import { PHRASE_DEFAULTS, isPhraseId, isSafePhraseHtml, type Phrases } from "@/lib/mail/phrases";
import {
  MAIL_RESORTS,
  MAIL_RESORT_KEYS,
  isMailResortKey,
  type MailResortKey,
} from "@/lib/mail/resorts";
import {
  canFetchReservations,
  needsNameToFetch,
  type FetchReservationsResponse,
  type FetchedReservation,
} from "@/lib/mail/reservation";
import { LEAD_DAYS } from "@/components/app-shell/deadline-shared";
import { loadFixedImages, loadPhrases, loadSignature, savePhrases, store } from "./mail-store";
import { serializePhrase } from "./phrase-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

/**
 * 예약확정 메일 생성기.
 *
 * 값을 채우는 길은 **예약 불러오기** 하나다 — 리조트를 고르면 서버가 그 리조트 계정으로 예약내역을
 * 실제로 읽어 오고(`/api/mail/reservations`), 목록에서 사람을 고르면 칸이 채워진다. 채운 칸은 손으로
 * 고칠 수 있다.
 *
 * 2026-11-29 운영자 요청으로 예약 화면 **붙여넣기**(`parseReservationText`로 칸 채우기)를 뺐다.
 * `lib/mail/parse.ts`는 남아 있다 — 소노·롯데·켄싱턴 예약 읽기 모듈이 사이트 글자를 읽는 데 쓴다.
 *
 * **예약 캡처 첨부**(선택)는 같은 날 뺐다가 2026-12-09에 되살렸다. 넣으면 메일의 예약 정보 표 아래에
 * 그대로 들어간다(읽지 않는다). 캡처는 **고른 예약의 것**이다 — 다른 예약을 고르면 비운다.
 * 메일(.eml · 본문 복사)은 전부 이 브라우저 안에서 만들어진다. 불러온 예약 목록은 화면
 * 상태로만 들고 있고, 예약자 정보와 캡처는 어디에도 저장하지 않는다. 캡처가 브라우저를 떠나는
 * 길은 [메일 보내기] 하나다(서버 → Gmail SMTP → 내 메일, 저장 없음).
 *
 * **문구는 미리보기에서 직접 고친다**(2026-12-09). 본문은 문구 블록(`lib/mail/phrases.ts`)으로 나뉘어 있고,
 * 블록을 클릭해 고치면 그 블록의 덮어쓰기가 브라우저에 저장돼 이후 모든 메일의 양식이 된다. 날짜·이름
 * 같은 토큰은 고칠 수 없는 조각으로 남아 예약마다 새로 채워진다. 미리보기 DOM은 React가 아니라
 * 아래 effect가 직접 쓴다 — 고치는 중에 다시 그려 커서를 날리지 않기 위해서다.
 *
 * 목록의 **NEW**는 아직 알림 메일을 보내지 않은 예약이다(서버가 지문과 대조해 붙인다 — `lib/mail/notice.ts`).
 * 그 옆 [메일 보내기]는 서버가 만든 예약확정 메일을 **설정한 내 메일 주소로** 보낸다(`/api/mail/notify/send`).
 * 2026-12-06까지는 크론이 자동으로 보냈고, 운영자 요청으로 이 수동 방식으로 바꿨다.
 */

const FIELD_IDS = [
  "name",
  "resNo",
  "checkin",
  "checkout",
  "price",
  "prepay",
  "region",
  "roomType",
] as const;
type FieldId = (typeof FIELD_IDS)[number];
type Fields = Record<FieldId, string>;
/** auto = 자동으로 채운 칸, miss = 자동으로 채우려 했는데 못 찾은 칸. 사람이 고치면 사라진다. */
type Marks = Partial<Record<FieldId, "auto" | "miss">>;

const EMPTY_FIELDS: Fields = {
  name: "",
  resNo: "",
  checkin: "",
  checkout: "",
  price: "",
  prepay: "",
  region: "",
  roomType: "",
};

const FIELD_LABEL: Record<FieldId, string> = {
  name: "예약자명",
  resNo: "예약번호",
  checkin: "입실일",
  checkout: "퇴실일",
  price: "객실요금",
  prepay: "선결제 기한",
  region: "객실지역",
  roomType: "객실타입",
};

const SIGNATURE_FIELDS: { id: keyof MailSignature; label: string; placeholder?: string }[] = [
  { id: "name", label: "이름", placeholder: "홍길동" },
  { id: "team", label: "인사말 소속" },
  { id: "orgLine", label: "서명 소속 줄" },
  { id: "phone", label: "휴대폰", placeholder: "010-0000-0000" },
  { id: "email", label: "메일 주소" },
  { id: "address", label: "주소" },
  { id: "website", label: "홈페이지" },
  { id: "slogan", label: "문구" },
];

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(file);
  });
}

const extOf = (dataUrl: string) => (dataUrl.startsWith("data:image/jpeg") ? "jpg" : "png");

/** 캡처 한도 — [메일 보내기]의 요청 본문(Vercel 4.5MB)에 실려야 한다. 서버(`notify/send`)도 다시 본다. */
const MAX_CAPTURES = 5;
const MAX_CAPTURE_CHARS = 3_000_000;

const selectClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";
/**
 * NEW(아직 안 보낸 예약)를 목록 맨 위로 — 묶음 안의 순서는 사이트가 준 그대로다(안정 정렬).
 * **불러올 때 한 번만** 부른다. 렌더마다 정렬하면 [메일 보내기]를 누른 행이 "보냄"이 되는 순간
 * 손 밑에서 아래로 튀어 내려간다.
 */
function newFirst<T extends { notice?: string | null }>(list: readonly T[]): T[] {
  return [...list].sort(
    (a, b) => Number(b.notice === "new") - Number(a.notice === "new"),
  );
}

const MARK_CLASS = {
  auto: "border-emerald-300 bg-emerald-50",
  miss: "border-amber-300 bg-amber-50",
} as const;

export function MailComposer() {
  const [resort, setResort] = useState<MailResortKey>(() => {
    const saved = store.get("lastResort");
    return isMailResortKey(saved) ? saved : "daemyung";
  });
  const [fields, setFields] = useState<Fields>(EMPTY_FIELDS);
  const [marks, setMarks] = useState<Marks>({});
  /** 예약 화면 캡처(선택). 고른 예약의 것이다 — 다른 예약·리조트로 바꾸면 비운다. */
  const [captures, setCaptures] = useState<EmlImage[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [status, setStatus] = useState<{ text: string; tone: "ok" | "warn" } | null>(null);
  const [to, setTo] = useState("");
  const [cancelManual, setCancelManual] = useState("");
  const [signature, setSignature] = useState<MailSignature>(loadSignature);
  const [fixedImages, setFixedImages] = useState(loadFixedImages);
  const [logo, setLogo] = useState<string | null>(() => store.get("logo"));
  /** 미리보기에서 고친 문구(블록 id → HTML). 없는 블록은 기본 문구다. */
  const [phrases, setPhrases] = useState<Phrases>(loadPhrases);
  /** 불러온 예약 목록. 리조트를 바꾸면 비운다 — 다른 리조트의 목록이 남아 있으면 안 된다. */
  const [fetched, setFetched] = useState<{
    resort: MailResortKey;
    list: FetchedReservation[];
    at: string;
  } | null>(null);
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [nameQuery, setNameQuery] = useState("");
  /** 사람 이름이 지정된 예약만 — 법인 명의(이름 null)가 대부분이라 기본으로 숨긴다. */
  const [peopleOnly, setPeopleOnly] = useState(true);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  /** [메일 보내기] 중인 예약의 key. 한 번에 한 통만 보낸다. */
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  // 처음 열 때 이름이 비어 있으면 서명 칸을 펼쳐 둔다. 값으로 묶으면 이름을 치는 순간 접힌다.
  const [signatureOpen] = useState(() => !signature.name);

  const fileRef = useRef<HTMLInputElement>(null);
  const fixedFileRef = useRef<HTMLInputElement>(null);
  const logoFileRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  /** 글자가 바뀐 문구 블록 — 포커스가 나갈 때 이것만 저장한다. */
  const dirtyPhrases = useRef(new Set<string>());
  /** 방금 저장한 문구는 DOM이 이미 보여 주고 있다 — 다음 한 번은 미리보기를 다시 쓰지 않는다. */
  const skipPreviewWrite = useRef(false);

  const cfg = MAIL_RESORTS[resort];
  const fixed = fixedImages[resort] ?? null;

  const holidays = useQuery({
    queryKey: HOLIDAYS_QUERY_KEY,
    queryFn: fetchHolidays,
    staleTime: 12 * 60 * 60_000,
    gcTime: 24 * 60 * 60_000,
    retry: 1,
  });

  // 취소 마감일 = 입실일의 달력 10일 전, 주말·공휴일이면 직전 영업일 (`business-days.ts`).
  const cancel = useMemo(() => {
    if (!fields.checkin || !holidays.data) return null;
    return deadlineIso(
      fields.checkin,
      LEAD_DAYS,
      holidayOracle(holidays.data.covered, holidays.data.years),
    );
  }, [fields.checkin, holidays.data]);
  /** 공휴일을 판정하지 못해 계산이 서지 않은 상태 — 이때만 직접 입력 칸을 연다. */
  const cancelFailed =
    Boolean(fields.checkin) && (holidays.isError || (cancel !== null && !cancel.ok));
  const cancelIso = cancel?.ok ? cancel.iso : cancelFailed && cancelManual ? cancelManual : null;

  const priceText = useMemo(() => {
    const digits = fields.price.replace(/[^\d]/g, "");
    return digits ? Number(digits).toLocaleString("ko-KR") : "";
  }, [fields.price]);

  const subject = subjectOf(cfg);

  const bodyFor = useCallback(
    (
      img: { captures: string[]; fixed: string | null; logo: string | null },
      opts: { editable?: boolean } = {},
    ) =>
      buildBody(
        {
          resort: cfg,
          name: fields.name.trim(),
          resNo: fields.resNo.trim(),
          checkin: fields.checkin,
          checkout: fields.checkout,
          prepay: fields.prepay,
          price: priceText,
          region: fields.region.trim(),
          roomType: fields.roomType.trim(),
          cancelIso,
          signature,
        },
        img,
        { phrases, editable: opts.editable },
      ),
    [cfg, fields, priceText, cancelIso, signature, phrases],
  );

  /** 미리보기용 — 문구 블록에 편집 표시가 붙어 있다. 메일로 나가는 것은 `mailHtml`이다. */
  const previewHtml = useMemo(
    () => bodyFor({ captures: captures.map((c) => c.dataUrl), fixed, logo }, { editable: true }),
    [bodyFor, captures, fixed, logo],
  );
  /** 본문 복사에 쓰는 깨끗한 본문(편집용 속성 없음 + Outlook 보정). */
  const mailHtml = useMemo(
    () => bodyFor({ captures: captures.map((c) => c.dataUrl), fixed, logo }),
    [bodyFor, captures, fixed, logo],
  );

  // 미리보기 DOM은 여기서 직접 쓴다. 문구를 저장한 직후의 한 번은 건너뛴다 — 그 사이 운영자가 이미
  // 다른 블록을 고치고 있을 수 있고, 다시 쓰면 커서가 날아간다.
  useEffect(() => {
    if (skipPreviewWrite.current) {
      skipPreviewWrite.current = false;
      return;
    }
    if (previewRef.current) previewRef.current.innerHTML = previewHtml;
    dirtyPhrases.current.clear();
  }, [previewHtml]);

  /** 고친 블록 하나를 양식으로 저장한다. 기본 문구와 같아졌으면 덮어쓰기를 지운다. */
  const commitPhrase = useCallback(
    (block: HTMLElement) => {
      const id = block.dataset.k;
      if (!id || !isPhraseId(id) || !dirtyPhrases.current.delete(id)) return;
      const html = serializePhrase(block);
      if (!isSafePhraseHtml(html)) {
        toast.error("이 문구는 저장하지 못했습니다. 다시 고쳐 주세요.");
        return;
      }
      // 결과가 지금 양식과 같으면 할 일이 없다. (미리보기가 다시 그려지지 않는데 건너뛰기 표시만
      // 세워 두면 다음 진짜 변경이 화면에 안 나타난다.)
      if (html === (phrases[id] ?? PHRASE_DEFAULTS[id])) return;
      const next = { ...phrases };
      if (html === PHRASE_DEFAULTS[id]) delete next[id];
      else next[id] = html;
      skipPreviewWrite.current = true;
      setPhrases(next);
      if (!savePhrases(next)) toast.error("문구를 브라우저에 저장하지 못했습니다. 이번 화면에만 적용됩니다.");
    },
    [phrases],
  );

  const resetPhrases = () => {
    if (!window.confirm("고친 문구를 모두 지우고 기본 양식으로 되돌릴까요?")) return;
    setPhrases({});
    savePhrases({});
    toast.success("기본 양식으로 되돌렸습니다.");
  };
  const phraseCount = Object.keys(phrases).length;

  const pickResort = useCallback((key: MailResortKey) => {
    setResort(key);
    setCaptures([]);
    store.set("lastResort", key);
  }, []);

  const canFetch = canFetchReservations(resort);
  /** 롯데처럼 사이트의 이름 검색으로 불러오는 곳 — 이름 칸이 필수이고, 결과를 화면에서 다시 거르지 않는다. */
  const needName = needsNameToFetch(resort);
  const fetchedList = fetched?.resort === resort ? fetched.list : null;
  /** 법인 명의(사용자 미지정) 예약 수 — 체크박스 옆에 "N건 숨김"으로 보인다. */
  const corporateCount = useMemo(
    () => (fetchedList ? fetchedList.filter((r) => !r.name).length : 0),
    [fetchedList],
  );
  const visibleList = useMemo(() => {
    if (!fetchedList) return null;
    const people = peopleOnly ? fetchedList.filter((r) => r.name) : fetchedList;
    const q = nameQuery.replace(/\s+/g, "");
    if (needName || !q) return people;
    return people.filter((r) => (r.name ?? "").replace(/\s+/g, "").includes(q));
  }, [fetchedList, nameQuery, needName, peopleOnly]);

  const loadReservations = useCallback(async () => {
    setFetching(true);
    setFetchError(null);
    try {
      const q = new URLSearchParams({ resort });
      if (needName) q.set("name", nameQuery.trim());
      const res = await fetch(`/api/mail/reservations?${q}`, { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message ?? body?.error ?? `HTTP ${res.status}`);
      const data = body as FetchReservationsResponse;
      setFetched({ resort, list: newFirst(data.reservations), at: data.fetchedAt });
      setPickedKey(null);
      setCaptures([]);
    } catch (e) {
      setFetchError(e instanceof Error ? e.message : String(e));
    } finally {
      setFetching(false);
    }
  }, [resort, needName, nameQuery]);

  /** 아직 알림 메일을 보내지 않은 예약 수 — 목록 머리의 "보낼 대상 N건". */
  const newCount = useMemo(
    () => (fetchedList ? fetchedList.filter((r) => r.notice === "new").length : 0),
    [fetchedList],
  );

  /**
   * NEW 예약 한 건의 예약확정 메일을 **설정한 내 메일 주소로** 보낸다(`/api/mail/notify/send`).
   * 본문은 서버가 불러온 값 그대로 만든다 — 아래 칸에서 고친 값은 실리지 않는다.
   * 보내면 그 행을 "보냄"으로 바꾼다(서버에도 지문으로 적혀 다시 불러와도 NEW가 아니다).
   */
  const sendNotice = useCallback(
    async (r: FetchedReservation) => {
      const forResort = resort;
      // 캡처는 고른 예약의 것이다 — 다른 행의 메일에 싣지 않는다.
      const mine = r.key === pickedKey ? captures.map((c) => c.dataUrl) : [];
      if (
        captures.length > 0 &&
        mine.length === 0 &&
        !window.confirm(
          `올린 캡처는 이 예약(${r.name ?? "이름 없음"})에 실리지 않습니다 — 캡처는 목록에서 고른 예약의 것입니다.\n캡처 없이 보낼까요?`,
        )
      ) {
        return;
      }
      setSendingKey(r.key);
      try {
        const res = await fetch("/api/mail/notify/send", {
          method: "POST",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resort: forResort, reservation: r, captures: mine, phrases }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.message ?? body?.error ?? `HTTP ${res.status}`);
        const sentAt = (body?.sentAt as string | undefined) ?? new Date().toISOString();
        setFetched((prev) =>
          prev && prev.resort === forResort
            ? {
                ...prev,
                list: prev.list.map((x) => (x.key === r.key ? { ...x, notice: "sent", sentAt } : x)),
              }
            : prev,
        );
        toast.success(
          `${r.name ?? "예약"} 님 예약확정 메일을 내 메일로 보냈습니다.${
            mine.length ? ` (캡처 ${mine.length}장 포함)` : ""
          }`,
        );
      } catch (e) {
        toast.error(`보내지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setSendingKey(null);
      }
    },
    [resort, pickedKey, captures, phrases],
  );

  /** 목록에서 고른 예약으로 칸을 **통째로** 채운다 — 고른 한 건이 출처라 이전 값을 남기지 않는다. */
  const applyReservation = useCallback(
    (r: FetchedReservation) => {
      const next: Fields = {
        name: r.name ?? "",
        resNo: r.resNo ?? "",
        checkin: r.checkin,
        checkout: r.checkout,
        price: r.price ? r.price.toLocaleString("ko-KR") : "",
        prepay: "",
        region: r.region ?? "",
        roomType: r.roomType ?? "",
      };
      const wanted = FIELD_IDS.filter((id) => id !== "prepay" || cfg.prepay);
      setFields(next);
      setMarks(Object.fromEntries(wanted.map((id) => [id, next[id] ? "auto" : "miss"])) as Marks);
      // 다른 예약으로 바꿔 고르면 앞 예약의 캡처를 버린다. 아직 아무것도 안 골랐을 때 올린 캡처는
      // 처음 고르는 이 예약의 것으로 본다.
      if (pickedKey !== null && pickedKey !== r.key) setCaptures([]);
      setPickedKey(r.key);
      const missing = wanted.filter((id) => !next[id]).map((id) => FIELD_LABEL[id]);
      setStatus(
        missing.length
          ? {
              text: r.name
                ? `채웠습니다. 비어 있는 칸(${missing.join(", ")})은 직접 넣어 주세요.`
                : `채웠습니다. 이 예약은 아직 법인 명의라 예약자명이 없습니다 — 직접 넣어 주세요.${
                    missing.length > 1 ? ` (그 밖에 ${missing.filter((m) => m !== "예약자명").join(", ")})` : ""
                  }`,
              tone: "warn",
            }
          : { text: "예약정보를 모두 채웠습니다.", tone: "ok" },
      );
    },
    [cfg.prepay, pickedKey],
  );

  const addImages = useCallback(
    async (files: File[]) => {
      const images = files.filter((f) => f.type.startsWith("image/"));
      if (!images.length) return;
      const urls = await Promise.all(images.map(readAsDataUrl));
      const have = captures.reduce((n, c) => n + c.dataUrl.length, 0);
      const adding = urls.reduce((n, u) => n + u.length, 0);
      if (captures.length + urls.length > MAX_CAPTURES) {
        toast.error(`캡처는 ${MAX_CAPTURES}장까지 넣을 수 있습니다.`);
        return;
      }
      if (have + adding > MAX_CAPTURE_CHARS) {
        toast.error("캡처가 너무 큽니다(합계 약 2MB까지). 필요한 부분만 잘라서 넣어 주세요.");
        return;
      }
      setCaptures((prev) => [
        ...prev,
        ...urls.map((dataUrl, i) => ({
          dataUrl,
          name: `capture${prev.length + i + 1}.${extOf(dataUrl)}`,
        })),
      ]);
    },
    [captures],
  );

  // 화면 어디서든 Ctrl+V로 캡처를 넣는다. 클립보드에 이미지가 있을 때만 가로채고, 글자 붙여넣기는 건드리지 않는다.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.items ?? [])]
        .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter((f): f is File => f !== null);
      // 미리보기 문구에 글자를 붙여넣는 중이면(이미 처리됨) 캡처로 가로채지 않는다.
      if (!files.length || e.defaultPrevented) return;
      e.preventDefault();
      void addImages(files);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [addImages]);

  const setField = (id: FieldId, value: string) => {
    setFields((prev) => ({ ...prev, [id]: value }));
    setMarks((prev) => ({ ...prev, [id]: undefined }));
  };

  const updateSignature = (id: keyof MailSignature, value: string) => {
    const next = { ...signature, [id]: value };
    setSignature(next);
    store.set("signature", JSON.stringify(next));
  };

  const saveFixed = async (file: File | undefined) => {
    if (!file) return;
    const dataUrl = await readAsDataUrl(file);
    if (!store.set(`fixed.${resort}`, dataUrl)) {
      toast.error("이미지가 커서 저장하지 못했습니다. 이번 메일에만 들어갑니다.");
    }
    setFixedImages((prev) => ({ ...prev, [resort]: dataUrl }));
  };
  const clearFixed = () => {
    store.del(`fixed.${resort}`);
    setFixedImages((prev) => ({ ...prev, [resort]: undefined }));
  };
  const saveLogo = async (file: File | undefined) => {
    if (!file) return;
    const dataUrl = await readAsDataUrl(file);
    if (!store.set("logo", dataUrl)) {
      toast.error("이미지가 커서 저장하지 못했습니다. 이번 메일에만 들어갑니다.");
    }
    setLogo(dataUrl);
  };

  /** 빈 칸이 있으면 물어본다. 메일에는 빈칸 표시(□□)가 그대로 나가기 때문이다. */
  const confirmMissing = (): boolean => {
    const miss: string[] = [];
    for (const id of FIELD_IDS) {
      if (id === "prepay" && !cfg.prepay) continue;
      if (!fields[id].trim()) miss.push(FIELD_LABEL[id]);
    }
    if (fields.checkin && !cancelIso) miss.push("취소 마감일");
    if (!signature.name.trim()) miss.push("서명 이름");
    return miss.length
      ? window.confirm(`아직 비어 있습니다: ${miss.join(", ")}\n그래도 진행할까요?`)
      : true;
  };

  const downloadEml = () => {
    if (!confirmMissing()) return;
    const images: EmlImage[] = [
      ...captures,
      ...(fixed ? [{ dataUrl: fixed, name: `guide.${extOf(fixed)}` }] : []),
      ...(logo ? [{ dataUrl: logo, name: `logo.${extOf(logo)}` }] : []),
    ];
    const eml = buildEml({
      subject,
      to,
      images,
      buildHtml: (cids) => {
        const rest = cids.slice(captures.length);
        return bodyFor({
          captures: cids.slice(0, captures.length),
          fixed: fixed ? rest[0] : null,
          logo: logo ? rest[fixed ? 1 : 0] : null,
        });
      },
    });
    const url = URL.createObjectURL(new Blob([eml], { type: "message/rfc822" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `[휴양소] 예약확정_${cfg.name}_${fields.name.trim() || "예약자"}.eml`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast.success(".eml 파일을 받았습니다. 열면 Outlook 새 메일로 열립니다.");
  };

  const copyBody = () => {
    if (!confirmMissing()) return;
    // copy 이벤트에서 HTML을 직접 넣어야 브라우저가 인라인 스타일을 지우지 않는다.
    const html = `<html><head><meta charset="utf-8"></head><body>${mailHtml}</body></html>`;
    const onCopy = (e: ClipboardEvent) => {
      e.clipboardData?.setData("text/html", html);
      e.clipboardData?.setData("text/plain", previewRef.current?.innerText ?? "");
      e.preventDefault();
    };
    document.addEventListener("copy", onCopy);
    const ok = document.execCommand("copy");
    document.removeEventListener("copy", onCopy);
    if (ok) toast.success("본문을 복사했습니다. Outlook 본문에 Ctrl+V 하세요.");
    else toast.error("복사하지 못했습니다. .eml 만들기를 사용해 주세요.");
  };

  const copySubject = async () => {
    try {
      await navigator.clipboard.writeText(subject);
      toast.success("제목을 복사했습니다.");
    } catch {
      toast.error("제목을 복사하지 못했습니다.");
    }
  };

  const reset = () => {
    setFields(EMPTY_FIELDS);
    setMarks({});
    setCaptures([]);
    setStatus(null);
    setTo("");
    setCancelManual("");
    setPickedKey(null);
  };

  const fieldInput = (id: FieldId, props: React.ComponentProps<"input"> = {}) => (
    <Field label={FIELD_LABEL[id]}>
      <Input
        value={fields[id]}
        onChange={(e) => setField(id, e.target.value)}
        className={cn(marks[id] && MARK_CLASS[marks[id]])}
        {...props}
      />
    </Field>
  );

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
      <div className="space-y-5">
        <Card>
          <CardHeader>
            <CardTitle>1. 예약 불러오기</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Field label="리조트">
              <select
                value={resort}
                onChange={(e) => {
                  if (isMailResortKey(e.target.value)) pickResort(e.target.value);
                }}
                className={selectClass}
              >
                {MAIL_RESORT_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {MAIL_RESORTS[key].label}
                  </option>
                ))}
              </select>
            </Field>

            {canFetch ? (
              <div className="space-y-2">
                <Input
                  value={nameQuery}
                  onChange={(e) => setNameQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && needName && nameQuery.trim() && !fetching) {
                      void loadReservations();
                    }
                  }}
                  placeholder={needName ? "예약자 이름 (필수)" : "이름으로 찾기 (선택)"}
                />
                {needName && (
                  <p className="text-xs text-muted-foreground">
                    {cfg.name}는 예약이 많아 이름으로 찾아서 불러옵니다.
                  </p>
                )}
                <Button
                  className="w-full"
                  onClick={() => void loadReservations()}
                  disabled={fetching || (needName && !nameQuery.trim())}
                >
                  {fetching ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <CloudDownload className="size-4" />
                  )}
                  {fetching
                    ? `${cfg.name}에 접속하는 중… (최대 1분)`
                    : fetchedList
                      ? "다시 불러오기"
                      : `${cfg.name} 예약 불러오기`}
                </Button>
                {fetchError && (
                  <p className="text-xs text-amber-700">
                    불러오지 못했습니다: {fetchError}
                    <br />
                    다시 시도하거나 아래 칸에 직접 입력해 주세요.
                  </p>
                )}
                {fetchedList && visibleList && (
                  <div className="space-y-2">
                    <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                      <Checkbox
                        checked={peopleOnly}
                        onCheckedChange={(checked) => setPeopleOnly(checked)}
                      />
                      사람 이름만 보기
                      {peopleOnly && corporateCount > 0 && (
                        <span className="text-xs font-normal text-muted-foreground">
                          (법인 명의{" "}
                          <span className="font-mono tabular-nums">{corporateCount}</span>건 숨김)
                        </span>
                      )}
                    </label>
                    <p className="text-xs text-muted-foreground">
                      {needName && fetched ? "검색된 예약" : "앞으로의 예약"}{" "}
                      <span className="font-mono tabular-nums">{fetchedList.length}</span>건
                      {visibleList.length !== fetchedList.length && (
                        <>
                          {" "}
                          중 <span className="font-mono tabular-nums">{visibleList.length}</span>건
                        </>
                      )}{" "}
                      · 예약을 누르면 아래 칸이 채워집니다
                    </p>
                    {newCount > 0 && (
                      <p className="flex items-center gap-1.5 text-xs font-medium text-primary">
                        <Badge className="h-4 px-1.5 text-[10px] font-semibold">NEW</Badge>
                        보낼 대상 <span className="font-mono tabular-nums">{newCount}</span>건 — 메일 보내기를
                        누르면 내 메일로 갑니다
                      </p>
                    )}
                    <ul className="max-h-80 space-y-1 overflow-y-auto pr-1">
                      {visibleList.length === 0 && (
                        <li className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
                          {fetchedList.length === 0
                            ? "앞으로의 예약이 없습니다."
                            : nameQuery && !needName
                              ? "그 이름의 예약이 없습니다."
                              : "이름이 지정된 예약이 없습니다. 체크를 풀면 법인 명의 예약도 보입니다."}
                        </li>
                      )}
                      {visibleList.map((r) => (
                        <li
                          key={r.key}
                          className={cn(
                            "flex items-stretch rounded-lg border transition-colors",
                            pickedKey === r.key && "border-primary bg-primary/5",
                            r.notice === "new" && pickedKey !== r.key && "border-primary/40",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => applyReservation(r)}
                            className="min-w-0 flex-1 rounded-lg px-3 py-2 text-left text-sm hover:bg-muted"
                          >
                            <span className="flex items-baseline justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-1.5">
                                <span className={cn("truncate font-medium", !r.name && "text-muted-foreground")}>
                                  {r.name ?? "법인 명의 (사용자 미지정)"}
                                </span>
                                {r.notice === "new" && (
                                  <Badge className="h-4 px-1.5 text-[10px] font-semibold">NEW</Badge>
                                )}
                                {r.notice === "sent" && r.sentAt && (
                                  <span className="shrink-0 text-[11px] text-muted-foreground">
                                    보냄{" "}
                                    <span className="font-mono tabular-nums">
                                      {new Date(r.sentAt).toLocaleDateString("ko-KR", {
                                        timeZone: "Asia/Seoul",
                                        month: "numeric",
                                        day: "numeric",
                                      })}
                                    </span>
                                  </span>
                                )}
                              </span>
                              <span className="shrink-0 font-mono text-xs tabular-nums">
                                {fmtDot(r.checkin)} · {diffDaysIso(r.checkin, r.checkout)}박
                              </span>
                            </span>
                            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                              {[r.region, r.roomType, r.status].filter(Boolean).join(" · ")}
                            </span>
                          </button>
                          {r.notice === "new" && (
                            <div className="flex shrink-0 items-center pr-2">
                              <Button
                                size="sm"
                                disabled={sendingKey !== null}
                                onClick={() => void sendNotice(r)}
                              >
                                {sendingKey === r.key ? (
                                  <Loader2 className="animate-spin" />
                                ) : (
                                  <Send />
                                )}
                                메일 보내기
                              </Button>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
                {cfg.label}는 아직 불러오기를 지원하지 않습니다. 아래 칸에 직접 입력해 주세요.
              </p>
            )}

            <p className="pt-1 text-xs font-medium text-muted-foreground">예약 캡처 첨부 (선택)</p>
            <div
              role="button"
              tabIndex={0}
              onClick={() => fileRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  fileRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void addImages([...e.dataTransfer.files]);
              }}
              className={cn(
                "cursor-pointer rounded-lg border-2 border-dashed border-border px-4 py-3 text-center text-xs text-muted-foreground transition-colors hover:bg-muted",
                dragOver && "border-primary bg-primary/5",
              )}
            >
              <p className="text-sm">
                <ImagePlus className="mr-1 inline size-4 align-text-bottom" />
                예약 화면 <b className="text-foreground">캡처 이미지</b> 올리기
              </p>
              <p className="mt-1">
                클릭해서 선택 · 끌어다 놓기 · Ctrl+V — 메일의 예약 정보 표 아래에 들어갑니다
              </p>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                void addImages([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
            {captures.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap gap-2">
                  {captures.map((c, i) => (
                    <Thumb
                      key={`${c.name}-${i}`}
                      src={c.dataUrl}
                      order={i + 1}
                      onRemove={() => setCaptures((prev) => prev.filter((_, j) => j !== i))}
                    />
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  {pickedKey
                    ? "고른 예약의 [메일 보내기]에도 함께 실립니다. 다른 예약을 고르면 비워집니다."
                    : "예약을 고르면 그 예약의 캡처로 봅니다."}
                </p>
              </div>
            )}

            {status && (
              <p
                className={cn(
                  "text-xs",
                  status.tone === "ok" ? "text-emerald-700" : "text-amber-700",
                )}
              >
                {status.text}
              </p>
            )}

          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>2. 예약정보 확인</CardTitle>
            <p className="text-xs text-muted-foreground">
              <span className="rounded bg-emerald-50 px-1 text-emerald-700">초록</span> 자동으로
              채움 · <span className="rounded bg-amber-50 px-1 text-amber-700">주황</span> 확인 필요
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              {fieldInput("name")}
              {fieldInput("resNo")}
              {fieldInput("checkin", { type: "date" })}
              {fieldInput("checkout", { type: "date" })}
              {fieldInput("price", { inputMode: "numeric", placeholder: "196000" })}
              {cfg.prepay ? fieldInput("prepay", { type: "date" }) : <div />}
              {fieldInput("region")}
              {fieldInput("roomType")}
            </div>

            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm">
              {!fields.checkin ? (
                "입실일을 넣으면 취소 마감일이 계산됩니다."
              ) : cancel?.ok ? (
                <>
                  취소 마감일{" "}
                  <b className="font-mono tabular-nums">{fmtDot(cancel.iso)}</b>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {cancel.iso === cancel.rawIso
                      ? "입실 10일 전, 평일"
                      : `입실 10일 전 ${fmtDot(cancel.rawIso)} → ${[
                          cancel.resultSkipped.weekend
                            ? `주말 ${cancel.resultSkipped.weekend}일`
                            : "",
                          ...cancel.resultSkipped.holidays.map(
                            (h) => `${fmtMd(h.iso)} ${h.name}`,
                          ),
                        ]
                          .filter(Boolean)
                          .join(", ")} 이라서 앞당김`}
                  </span>
                </>
              ) : cancelFailed ? (
                <div className="space-y-2">
                  <p className="text-amber-800">
                    공휴일 정보를 확인하지 못해 취소 마감일을 계산하지 못했습니다. 직접 넣어
                    주세요.
                  </p>
                  <div className="flex gap-2">
                    <Input
                      type="date"
                      value={cancelManual}
                      onChange={(e) => setCancelManual(e.target.value)}
                      className="bg-background"
                    />
                    <Button variant="outline" onClick={() => void holidays.refetch()}>
                      다시 시도
                    </Button>
                  </div>
                </div>
              ) : (
                "공휴일 정보를 불러오는 중입니다…"
              )}
              {fields.checkin && fields.checkout && fields.checkout <= fields.checkin && (
                <p className="mt-1 font-medium text-amber-800">
                  퇴실일이 입실일보다 빠르거나 같습니다.
                </p>
              )}
            </div>

            <Field label="받는 사람 메일 (선택 · .eml에만 들어감)">
              <Input
                type="email"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder="예약자 메일 주소"
              />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>설정</CardTitle>
            <p className="text-xs text-muted-foreground">
              이 브라우저에만 저장됩니다. 한 번 넣으면 다음에도 그대로 쓰입니다.
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <details open={signatureOpen}>
              <summary className="cursor-pointer text-sm font-medium">보내는 사람 서명</summary>
              <div className="mt-2 grid grid-cols-2 gap-3">
                {SIGNATURE_FIELDS.map((f) => (
                  <Field
                    key={f.id}
                    label={f.label}
                    className={
                      f.id === "orgLine" || f.id === "address" || f.id === "slogan"
                        ? "col-span-2"
                        : undefined
                    }
                  >
                    <Input
                      value={signature[f.id]}
                      placeholder={f.placeholder}
                      onChange={(e) => updateSignature(f.id, e.target.value)}
                    />
                  </Field>
                ))}
              </div>
            </details>

            <div className="space-y-1.5">
              <p className="text-sm font-medium">서명 로고</p>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => logoFileRef.current?.click()}>
                  이미지 선택
                </Button>
                {logo && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      store.del("logo");
                      setLogo(null);
                    }}
                  >
                    지우기
                  </Button>
                )}
              </div>
              {logo && <Thumb src={logo} />}
              <input
                ref={logoFileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  void saveLogo(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </div>

            <div className="space-y-1.5">
              <p className="text-sm font-medium">{cfg.label} 고정 안내 이미지</p>
              <p className="text-xs text-muted-foreground">
                이 리조트 메일에 항상 들어갑니다 (예: 펫 등록 안내, 스파 할인 안내).{" "}
                {fixed ? "예약 정보 표 아래에 들어갑니다." : "지금은 없습니다."}
              </p>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => fixedFileRef.current?.click()}>
                  이미지 선택
                </Button>
                {fixed && (
                  <Button variant="ghost" size="sm" onClick={clearFixed}>
                    지우기
                  </Button>
                )}
              </div>
              {fixed && <Thumb src={fixed} />}
              <input
                ref={fixedFileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  void saveFixed(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="space-y-2">
        <Card className="gap-0 py-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
            <p className="min-w-0 text-sm">
              <span className="text-muted-foreground">제목 </span>
              <span className="font-medium">{subject}</span>
            </p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={downloadEml}>
                <Mail />
                Outlook 메일(.eml) 만들기
              </Button>
              <Button variant="outline" onClick={copyBody}>
                <Copy />
                본문 복사
              </Button>
              <Button variant="outline" onClick={() => void copySubject()}>
                제목 복사
              </Button>
              <Button variant="ghost" onClick={reset}>
                <RotateCcw />새 예약
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-6 py-2 text-xs text-muted-foreground">
            <p>
              <Pencil className="mr-1 inline size-3.5 align-text-bottom" />
              문구를 클릭하면 바로 고칠 수 있습니다. 고친 문구는 이 브라우저에 양식으로 저장됩니다
              (점선 밑줄은 자동으로 채워지는 값).
            </p>
            {phraseCount > 0 && (
              <Button variant="ghost" size="sm" onClick={resetPhrases}>
                <RotateCcw />
                문구 원래대로 (<span className="font-mono tabular-nums">{phraseCount}</span>곳)
              </Button>
            )}
          </div>
          {/* 메일 본문은 받는 쪽(Outlook) 기준의 인라인 스타일 HTML이다. 사람이 친 값은 `esc`를 거친다.
              안쪽 DOM은 위 effect가 쓴다(React가 다시 그리면 고치던 커서가 날아간다). */}
          <div
            ref={previewRef}
            className={cn(
              "overflow-x-auto bg-white px-6 py-5 [&_a]:text-[#0563C1] [&_a]:underline [&_img]:h-auto [&_img]:max-w-full",
              "[&_[data-k]]:cursor-text [&_[data-k]]:rounded-sm [&_[data-k]]:outline-offset-2 [&_[data-k]:hover]:outline [&_[data-k]:hover]:outline-1 [&_[data-k]:hover]:outline-primary/40 [&_[data-k]:focus]:outline [&_[data-k]:focus]:outline-2 [&_[data-k]:focus]:outline-primary",
              "[&_[data-t]]:cursor-default [&_[data-t]]:underline [&_[data-t]]:decoration-dotted [&_[data-t]]:decoration-muted-foreground [&_[data-t]]:underline-offset-2",
            )}
            onInput={(e) => {
              const block = (e.target as HTMLElement).closest<HTMLElement>("[data-k]");
              if (block?.dataset.k) dirtyPhrases.current.add(block.dataset.k);
            }}
            onBlur={(e) => {
              const block = (e.target as HTMLElement).closest<HTMLElement>("[data-k]");
              if (block) commitPhrase(block);
            }}
            onKeyDown={(e) => {
              // Enter는 문단을 쪼개지 않고 줄만 바꾼다. 한글 조합 중의 Enter는 건드리지 않는다.
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              document.execCommand("insertLineBreak");
            }}
            onPaste={(e) => {
              // 서식 없이 글자만 — 워드·웹의 서식이 양식에 섞이면 안 된다.
              const text = e.clipboardData.getData("text/plain");
              if (!text) return;
              e.preventDefault();
              document.execCommand("insertText", false, text);
            }}
            onDrop={(e) => e.preventDefault()}
          />
        </Card>
        <p className="px-1 text-xs leading-relaxed text-muted-foreground">
          <b>.eml</b> 파일을 열면 Outlook에서 새 메일(보내기 전 상태)로 열립니다.
          받는 사람만 확인하고 보내면 됩니다. <b>본문 복사</b>는 Outlook 새 메일 본문에 Ctrl+V —
          이미지가 안 붙으면 .eml 만들기를 사용해 주세요.
        </p>
      </div>
    </div>
  );
}

function Field({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={cn("block space-y-1", className)}>
      <span className="block text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function Thumb({
  src,
  order,
  onRemove,
}: {
  src: string;
  order?: number;
  onRemove?: () => void;
}) {
  return (
    <div className="relative inline-block overflow-hidden rounded-md border bg-muted">
      {/* data URL이라 next/image가 할 일이 없다. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" className="block h-20" />
      {order !== undefined && (
        <span className="absolute top-0.5 left-0.5 rounded bg-black/60 px-1 font-mono text-[11px] text-white">
          {order}
        </span>
      )}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label="캡처 삭제"
          className="absolute top-0.5 right-0.5 rounded bg-black/60 p-0.5 text-white"
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  );
}
