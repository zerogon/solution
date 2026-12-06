# 예약 알림 메일 — NEW 뱃지 + 수동 발송 (2026-11-29 도입, 2026-12-06 수동으로 전환)

`/mail`에서 리조트 예약을 불러오면 **아직 알림 메일을 보내지 않은 예약**에 `NEW` 뱃지가 붙고, 그 옆
**[메일 보내기]**가 예약확정 메일을 운영자 메일(설정 주소)로 보낸다. 운영자가 **받은 메일을 그대로 전달**한다 —
그래서 본문은 "안녕하세요"부터(양식의 제목 줄·안내 머리말 없음)이고 `.eml` 첨부도 없다. 제목은 양식 제목
그대로다(전달하면 "FW:"만 붙는다).

## 경과

- 2026-11-29: 매일 13:00 KST Inngest 크론 `reservation-watch`가 새 예약을 찾아 **자동 발송**.
- **2026-12-06 운영자 요청: 자동 발송 제거.** 크론·"지금 확인"·켜기/끄기를 없애고, 감지는 사람이
  "예약 불러오기"를 누를 때만, 발송은 [메일 보내기]를 누를 때만 한다. 받는 사람은 그대로 내 메일.
  · 그래서 사이드바 같은 곳의 미리 알림은 **없다** — 불러오기 전에는 새 예약이 있는지 모른다.
  · 스키마는 바꾸지 않았다. `mail_notify_settings`의 `enabled`·`last_run_at`·`last_result`는 미사용으로
    남겼다(프로덕션 `db push` 없이 배포하려고). 지울 때는 `.env.production`으로 `prisma db push`.
  · Inngest에서 `reservation-watch`는 배포 후 앱 sync 때 사라진다.

## 요구사항이 바뀐 지점 (2026-11-29)

처음 요청은 "그 메일주소로 예약한 사람이 생기면"이었다. 성립하지 않는다 — 리조트 예약내역에는
이름·연락처·회원번호만 있고 이메일 칸이 없으며, 예약은 전부 법인 계정 하나로 잡힌다.
운영자 확인 후 "새 예약 → 내 메일로"로 정했다.

## 운영자 결정

- **구성원 이름이 외부로 나간다** — Gmail SMTP를 거쳐 운영자 메일함으로. 승인됨(2026-11-29). DB에는 이름을 남기지 않는다.
- 발송: **Gmail SMTP + 앱 비밀번호** (`SMTP_USER`·`SMTP_PASS`, nodemailer). 받는 주소 제한 없음, 보낸 사람은 그 Gmail로 고정.
- 발송 시점: **사람이 버튼을 누를 때만**(2026-12-06).

## 구조

| 조각 | 파일 |
| --- | --- |
| 불러오기 + 알림 상태(`notice`) 붙이기 | `src/app/api/mail/reservations/route.ts` → `src/lib/mail/notice.ts` |
| [메일 보내기] | `src/app/api/mail/notify/send/route.ts` |
| 지문 · 메일 조립(순수) | `src/lib/mail/auto.ts` |
| 발송(Gmail SMTP, nodemailer) | `src/lib/mail/send.ts` |
| 설정 행 읽기·검증 | `src/lib/mail/notify-settings.ts` |
| 설정 / 테스트 메일 | `src/app/api/mail/notify/{route,test/route}.ts` |
| 화면 | 목록·뱃지·버튼 `src/components/mail/MailComposer.tsx`, 설정 카드 `MailNotifyCard.tsx` |
| 표 | `mail_notify_settings`(1행) · `notified_reservations` |

## NEW의 정의

- 이름이 붙은 앞으로의 예약(`name && checkout >= today`) 중 지문이 `notified_reservations`에 **없는** 것.
- 행이 있고 `notifiedAt`이 있으면 "보냄 M.D", `notifiedAt == null`(기준선)이면 표시 없음.
- **법인 명의(`name === null`)는 NEW가 아니다.** 사용자가 배정돼 이름이 붙는 순간 지문이 생겨 그때 NEW가 된다.
- **기준선**: 예약을 통째로 불러오는 리조트(`BASELINE_SLUGS` — 한화·리솜·소노·오크밸리·켄싱턴)는 처음 불러올 때
  그때 있던 예약을 전부 기준선으로 적고 NEW를 달지 않는다(`baselinedSlugs`). 프로덕션은 자동 알림 시절에 이미 잡혀 있다.
- **롯데는 기준선이 없다** — 이름 검색으로만 불러오므로 "그때 있던 전부"가 없다. 안 보낸 것은 전부 NEW다.

## 지켜야 할 것

- **지문은 HMAC이다**(키 = `RESORT_CRED_SECRET`에서 용도를 섞어 유도). 칸: 리조트·예약번호·입퇴실일·지역·
  객실타입·**이름**. 이름·날짜는 경우의 수가 작아 키 없는 해시는 되짚을 수 있다. 응답에 지문을 싣지 않는다.
  계정을 옮길 때 `RESORT_CRED_SECRET`이 바뀌면 지문이 전부 새것이 된다 → 기준선 리조트에서 기존 예약이 전부 NEW로
  뜬다. 그때는 `mail_notify_settings.baselined_slugs`를 비우고 `notified_reservations`를 지운 뒤 다시 불러올 것.
- [메일 보내기]는 화면이 불러온 예약 한 건을 그대로 서버에 돌려보내고, 서버가 같은 지문을 다시 계산해 "보냄"으로
  적는다. **아래 칸에서 고친 값은 실리지 않는다**(빈칸은 메일의 노란 □□ — 전달 전에 채운다).
- 알림 상태 붙이기가 실패해도 목록은 그대로 돌려준다(뱃지만 빠진다).
- 퇴실일이 지난 지문은 그 리조트를 불러올 때 지운다.
- 소노 일반/펫 양식은 객실타입에 "펫"이 있는지로 고른다. 롯데는 `lotte` 양식.
- 선결제 기한은 예약내역에 없어 **빈칸**으로 나간다(소노). 공휴일 피드 실패 시 취소 마감일도 빈칸.
- 서명·로고·고정 안내 이미지는 브라우저(`localStorage`) 값의 **사본**이다. 설정 카드의 "저장"이 덮어쓴다.

## 검증

```sql
-- 이름 칸이 없다는 것 자체가 검증이다. 지문은 64자 hex.
SELECT slug, count(*), count(notified_at) AS sent FROM notified_reservations GROUP BY 1;
SELECT baselined_slugs FROM mail_notify_settings;
```

수동 확인: 기준선 리조트를 불러와 NEW가 없음 → `notified_reservations`에서 한 행을 지우고 다시 불러오면
그 예약에 NEW + [메일 보내기] → 보내면 "보냄", 다시 불러와도 NEW가 아님.
