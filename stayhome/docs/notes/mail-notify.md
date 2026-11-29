# 예약 자동 알림 (2026-11-29)

`/mail`의 "새 예약 자동 알림" 카드. 리조트 예약내역에 **전에 없던 예약**이 보이면 예약확정 메일을
만들어 운영자 메일로 보낸다. 운영자가 **받은 메일을 그대로 전달**한다 — 그래서 본문은 "안녕하세요"부터
(양식의 제목 줄·안내 머리말 없음)이고 `.eml` 첨부도 없다. 제목은 양식 제목 + ` — 이름 입실일`
(받은편지함 구별용, 전달할 때 지운다). 2026-11-29 운영자 요청으로 머리말·`.eml`을 뺐다.

## 요구사항이 바뀐 지점

처음 요청은 "그 메일주소로 예약한 사람이 생기면"이었다. 성립하지 않는다 — 6개 리조트 예약내역에는
이름·연락처·회원번호만 있고 이메일 칸이 없으며, 예약은 전부 법인 계정 하나로 잡힌다.
운영자 확인 후 "새 예약 → 내 메일로"로 정했다.

## 운영자 결정 (2026-11-29)

- **구성원 이름이 외부로 나간다** — Gmail SMTP를 거쳐 운영자 메일함으로. 승인됨. DB에는 이름을 남기지 않는다.
- 발송: **Gmail SMTP + 앱 비밀번호** (`SMTP_USER`·`SMTP_PASS`, nodemailer). 받는 주소 제한 없음, 보낸 사람은
  그 Gmail로 고정. 처음엔 Resend였으나 기본 발신 주소가 **가입 메일로만** 보낼 수 있어(403) 같은 날 바꿨다.
- 주기: **매일 13:00 KST 1회**. 09:00 수집 · 12:00 백스톱 뒤라 브라우저가 겹치지 않는다
  (`crawl-resort`의 전역 동시성 1은 함수 단위라 이 함수를 막지 못한다 — 시간대로 뗀다).
- **롯데 제외** — 이름을 넣어야만 불러올 수 있어(목록 한 페이지 5~10초) 새 예약을 알 수 없다.

## 구조

| 조각 | 파일 |
| --- | --- |
| Inngest 함수 `reservation-watch` (크론 + `mail/reservation-watch.requested`) | `src/lib/inngest/functions/reservation-watch.ts` |
| 지문 · 메일 조립(순수) | `src/lib/mail/auto.ts` |
| 발송(Gmail SMTP, nodemailer) | `src/lib/mail/send.ts` |
| 설정 행 읽기·검증 | `src/lib/mail/notify-settings.ts` |
| 공휴일 피드(라우트와 공유) | `src/lib/holidays-server.ts` |
| 설정 / 지금 확인 / 테스트 메일 | `src/app/api/mail/notify/{route,run/route,test/route}.ts` |
| 화면 | `src/components/mail/MailNotifyCard.tsx` |
| 표 | `mail_notify_settings`(1행) · `notified_reservations` |

예약 읽기는 사람이 누르는 "예약 불러오기"와 **같은 함수**(`fetchResortReservations`)이고 본문도 같은
`buildBody`다 — 자동 메일과 손으로 만든 메일이 갈라지지 않는다.

## 지켜야 할 것

- **예약 목록은 한 `step.run` 안에서 읽고·비교하고·보내고 버린다.** step 반환값은 Inngest에
  저장되므로 건수만 돌려준다. 발송을 별도 step으로 떼면 이름이 Inngest에 남는다.
  대신 step 안에서 시간을 재(`STEP_BUDGET_MS` 55초) 남은 발송을 다음 확인으로 미룬다 —
  보내지 않은 예약은 지문을 적지 않으므로 다음에 다시 잡힌다.
- **지문은 HMAC이다**(키 = `RESORT_CRED_SECRET`에서 용도를 섞어 유도). 칸: 리조트·예약번호·
  입퇴실일·지역·객실타입·**이름**. 이름·날짜는 경우의 수가 작아 키 없는 해시는 되짚을 수 있다.
  계정을 옮길 때 `RESORT_CRED_SECRET`이 바뀌면 지문이 전부 새것이 된다 → 알림을 껐다 켜서 기준선을 다시 잡을 것.
- **법인 명의(`name === null`)는 새 예약이 아니다.** 사용자가 배정돼 이름이 붙는 순간 지문이 생겨 그때 알린다.
- **리조트별 첫 확인은 기준선**(`baselinedSlugs`) — 보내지 않고 적기만 한다. 행 수로 판정하지 않는
  이유: 예약 0건인 리조트가 영원히 기준선 상태로 남는다. 알림을 꺼진 상태에서 켜거나 주소를 바꾸면
  기준선을 비운다(그 사이 예약을 몰아 보내지 않는다).
- **재시도 없음**(`retries: 0`). 실패 대부분이 로그인이고 반복 실패는 실계정 잠금 위험이다.
  실패는 요약 메일 한 통으로 알린다.
- 소노 일반/펫 양식은 객실타입에 "펫"이 있는지로 고른다.
- 선결제 기한은 예약내역에 없어 **빈칸**으로 나간다(소노). 공휴일 피드 실패 시 취소 마감일도 빈칸.
  본문의 노란 □□로 보이니 전달 전에 채운다.
- 서명·로고·고정 안내 이미지는 브라우저(`localStorage`) 값의 **사본**이다. 카드의 "저장"이 덮어쓴다.

## 배포 체크리스트

1. `(set -a; . ./.env.production; set +a; npx prisma db push)` — 새 표 둘, 기존 표 무변경. **그냥 `npm run db:push`는 로컬 `.env`의 옛 Neon(us-east-1)에 붙는다**(2026-11-29 실행 완료)
2. Gmail 2단계 인증 → 앱 비밀번호 → Vercel `SMTP_USER`(Gmail 주소)·`SMTP_PASS`(앱 비밀번호) (Production, Sensitive) → 재배포.
   이전 `RESEND_API_KEY`는 더 쓰지 않으니 지워도 된다.
3. `curl -X PUT https://stayhome-one.vercel.app/api/inngest` → `reservation-watch` 등록 확인
4. `/mail` 카드에서 주소 입력 + 켜기 + 저장 → "테스트 메일" → "지금 확인"(첫 회는 기준선, 발송 0)

## 검증

```sql
-- 이름 칸이 없다는 것 자체가 검증이다. 지문은 64자 hex.
SELECT slug, count(*), count(notified_at) AS sent FROM notified_reservations GROUP BY 1;
SELECT last_run_at, last_result FROM mail_notify_settings;
```
