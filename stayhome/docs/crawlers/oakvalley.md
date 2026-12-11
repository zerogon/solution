> `AGENTS.md`에서 옮긴 문서다(2026-10-01, 지침 파일 150k자 한도). 내용은 그대로이고,
> `CLAUDE.md`·코드 주석이 "`AGENTS.md`의 OAKVALLEY 크롤러 절"이라 부르는 곳이 여기다.
> 자동 로드되지 않으므로 이 크롤러를 만질 때 직접 읽을 것.

# OAKVALLEY 크롤러 (reservation.oakvalley.co.kr 회원 콘도 예약)

오크밸리(원주, HDC그룹)는 **호스트가 둘**이다. 로그인은 `oakvalley.co.kr`(Vite/React SPA,
`api.oakvalley.co.kr/api/v1/users/sign-in`), 재고는 `reservation.oakvalley.co.kr`
(2012년식 JSP·Tomcat `JSESSIONID`·jQuery 1.7.2)에 있다. 마케팅 사이트의
`/api/v1/village`·`/api/v1/condo`는 공개지만 **재고가 없다** — 인벤토리 API로 착각하지 말 것.

수집 대상은 **회원 콘도 예약(CONDO) 하나**다. 쿠폰·패키지(GRP1/GRP2)·성수기 추첨(rslot)은
다른 상품이라 같은 테이블에 섞으면 "잔여 객실"의 의미가 리조트마다 달라진다(리솜과 같은 판단).

엔드포인트 (2026-08-11 실계정 검증):

```
POST {apiBase}/users/sign-in                    로그인 (폼 조작으로 유발)
GET  {rsvBase}/common.session.pns?sessionCheck  세션 검증 → session[0].session_yn
POST {rsvBase}/frontoffice/condo/c_100.jsp      회원 콘도 예약 화면 (condo_flag=CONDO)
POST {rsvBase}/condo.calendar.pns?getCalendar   잔여 객실 (월 달력)
```

롯데·소노·리솜과 갈리는 지점은 넷이다.

- **브리지를 걸을 필요가 없다.** SPA가 로그인 도중 스스로
  `POST reservation.oakvalley.co.kr/frontMember.pns?login-oak`을 부르고, 그 직후
  네비게이션 없이 `sessionCheck`가 `session_yn:"Y"`를 답한다. 그래서 `login.ts`는 평범한
  폼 로그인이고, JSP 페이지 로드는 로그인이 아니라 **검색**의 일이다(아래 `ptSignature`).
  · 다만 `performLogin`은 sign-in 성공 후 `session_yn`이 `Y`가 될 때까지 **폴링한 뒤**
    반환한다. `run.ts:181`이 `login()` resolve 즉시 `saveStorageState`를 부르므로, 한 박자
    이른 반환은 `oak-token`은 있고 `JSESSIONID`는 없는 상태를 저장하게 되고, 그건 이후
    모든 패스에서 검증 실패로 나타난다.
  · **낡은 `oak-token`이 남아 있으면 로그인 폼이 뜨지 않는다**(2026-12-11). 저장 세션의
    TTL(6시간)이 Tomcat 세션보다 길어서, `sessionCheck`가 `N`인데 localStorage에는 토큰이
    남은 컨텍스트로 `performLogin`에 들어올 수 있다. 그때 SPA 라우터가 `/account/login`을
    `/`로 돌려보내고(토큰이 가짜여서 API가 401을 내도 똑같고, 토큰도 지우지 않는다) 증상은
    `waitFor … input[placeholder='아이디']` 20초 타임아웃이다. 하루 1회 수집은 저장 세션이
    늘 만료돼 있어 드러나지 않고, `/mail` 예약 불러오기처럼 6시간 안에 다시 올 때만 난다.
    그래서 `performLogin`이 폼을 기다리기 전에 토큰(`login.tokenStorageKey`)과 쿠키를 버리고
    로그인 페이지를 다시 연다. 사이트가 바뀐 것처럼 보이면 `login` 스텝(익명)부터 돌려 볼 것.
  · 실패 메시지는 **"토큰을 못 받았다"와 "토큰은 받았는데 session_yn이 N"을 구분**한다.
    후자가 사이트 쪽 핸드오프 문제이고, 구분하지 않으면 비밀번호 오류로 오진한다.
- **`ptSignature` 때문에 요청을 URL로 조립할 수 없다.** JSP의 모든 `<form>`에 서버 생성
  히든 필드가 있고 매 AJAX POST에 `serialize()`돼 들어간다. **실측: 한 번 수확한 서명으로
  4연속 동일 성공** — 서명은 렌더가 아니라 세션+폼에 묶여 있다. 그래서 크롤러는
  패스당 콘도 화면을 **한 번만** 열어 폼 필드를 수확하고, 이후는 평범한
  `page.request.post`로 쏜다(DOM을 몰지 않는다).
- **id와 name이 다르고, 그게 결정적이다.** `c_handler.js`는 필드를 **id**로 다루고
  (`$("#V_T_MONTH")`) `serialize()`는 **name**으로 제출한다(`T_MONTH`). name으로 덮으면
  id가 그대로 남아 폼이 렌더된 달을 계속 제출하고, 달력은 **어느 달을 물어도 8월을 답한다** —
  그것도 `success:true`로, 에러 하나 없이. 조사 중 실제로 여기에 한 번 걸렸다.
  `search.ts`는 오버라이드를 **id로 키잉**하고 전송 시점에 name으로 매핑한다.
- **응답은 월 달력이고 월말 꼬리가 없다.** `entitys[] = {CD_DATE(일자만), AVA_YN,
  RM_RMTYPE, RM_REF1, …}`. 실측: 08 요청 → 11~31일, 09 → 1~30, 10 → 1~31.
  소노는 `nights-1`일 꼬리를 공짜로 받았지만 여기는 **매달 말일이 다음 달 없이는
  판정 불가**다. 그래서 `search.ts`가 두 달을 받아 하나의 `NightMap`에 병합한 뒤에야
  `parse.ts`가 행을 만든다(수집과 조립이 분리된 유일한 크롤러인 이유).
- **`V_IN_BAKSU`(박수)는 재고에 아무 영향이 없다.** 1박·2박·3박 요청의 공통 84건이
  상태까지 전부 동일했다. 그래서 `parse.ts`가 숙박 일수만큼 AND 한다 — 판정할 밤이
  하나라도 없으면 행을 **안 만든다**. (`getCalendar_baksu_check`는 날짜를 클릭한 *뒤*
  최대 연박을 재는 별도 서블릿이고 이것과 다르다. `c_handler.js`는 `V_IN_BAKSU`를
  한 번도 설정하지 않는다.)

그 밖에:

- **`closingSoon`은 항상 false다. 버그가 아니다.** `AVA_YN`의 관측된 알파벳이 정확히
  `{"Y","N"}`이고 페이로드 어디에도 잔여 수가 없다. 롯데는 실제 잔여 수를 임계값으로,
  소노는 사이트의 `E` 코드를 쓰는데 오크밸리는 둘 다 없다 — 네 크롤러에서 이 필드의
  **세 번째 서로 다른 출처**다. 대기(waitlist)는 "예약 불가인 방에 줄을 설 수 있다"는
  다른 질문이라 매핑하면 `available=false` 행에 마감임박 칩이 붙는다.
- **회원권(회원증) 축은 재고에 존재하지 않는다.** 이 계정은 회원권을 5개 보유하는데,
  5개 전부 **그리고 회원권을 아예 안 보낸 경우까지** 두 빌리지 모두 동일한 달력을 답했다.
  회원권 목록은 `<select>`가 아니라 `POST common.bungyangmember.pns?getRoomMember`로
  오지만, 크롤러는 그걸 부를 필요조차 없다. **요청 수를 이 축으로 곱하지 말 것.**
- 지점 2곳 — 밸리 빌리지(`1101`), 힐스 빌리지(`2101`), 둘 다 **강원**.
  `/api/v1/village`의 세 번째 빌리지 `SEONGMUNAN`(성문안)은 전 필드가 `null`인 미출시
  자리표시자라 제외했다.
- **객실 유형의 평형은 실데이터가 정한다.** `RM_RMTYPE` → `RM_REF1`이 두 빌리지 모두
  1:1이고(`{"AP":["031"],…}`), 이것이 유일하게 믿을 수 있는 출처다 —
  `c_handler.js`는 자기 모순이다(`room_type_fx()`는 037→CE·045→DB인데 달력 렌더러는
  CE를 room_45로, DB를 room_37로 그린다). **데이터는 렌더러 쪽이 맞다: DB=37평, CE=45평.**
  1:1이라 `RM_REF1`을 `roomType`에 덧붙일 필요는 없다. 미등록 코드는 추측하지 않고
  코드 그대로 저장하고, `debug-oakvalley.ts diff`가 보고한다.
- 응답 charset은 UTF-8(`application/x-json;charset=UTF-8`), 깨짐 0.
- **봇 보호가 없다**(넷퍼넬·Imperva·CAPTCHA·Cloudflare 흔적 0건). 롯데와 달리 실패하면
  원인은 문지기가 아니라 요청 조립이거나 세션이다.
- JSP는 네이티브 `alert()`를 남발한다. `bootCondo`가 페이지당 1회 다이얼로그 핸들러를
  무장하지 않으면 이후 모든 네비게이션과 `evaluate`가 **영구히 멈추고**, 증상이
  "출력 없이 정지"라 네트워크 지연으로 오독된다.

실사이트 검증(2026-08-11):

- 콜드 로그인 포함 전 지점 1윈도우 **459행 24.2초** — `/api/resorts/[slug]/refresh`의
  50초 예산 안.
- **핫 윈도우 60개 → 58스킵 · 검색 2회 · 달력 요청 4회 · 부팅 1회, 909행 23.2초**
  (세션 재사용). 2박 패스는 `fetched: 0`으로 1박 패스가 받아둔 달력을 그대로 썼다.
- 1박 51일(8/11~9/30) 구멍 0, 2박 50일 — **하루 적은 것이 정상**이다. 9/30의 둘째 밤이
  없어 추측 대신 행을 만들지 않았다.
- 과거 날짜 0행, "2박 가능인데 1박 불가" 모순 0행, `closing_soon` 0행,
  지점·지역 카탈로그 완전 일치, 객실 유형 9종 각 101행.
- 클라이언트 번들 유출 0건(`complexCd`/`ptSignature`/`V_T_MONTH`).

### 요금은 없다 — 그리고 "키를 다 세어봤다"던 기록이 틀렸었다 (금액 조사, 2026-08-24)

`getCalendar` 엔티티의 실제 키는 **14개**다:
`AVA_YN CD_DATE DAYS IMSI_SORT ORI_RM_DATE RM_COMPLEX RM_DATE RM_REF1 RM_RMTYPE
RMTYPE_DESC ROOM_TYPE_CODE ROOM_TYPE_NAME SEC_DIV WEEK_DAY`. 돈은 없고, `entitys2`는
길이 0이며(파서가 `unknown[]`으로 열어두고 안 보던 자리), 콘도 화면이 부르는 다른 JSON은
공지·이벤트·회원권 셋뿐이다.

📌 **정정**: `debug-oakvalley.ts` 머리말은 엔티티 키를 `{CD_DATE, WEEK_DAY, DAYS, AVA_YN,
RM_RMTYPE, RM_REF1}` **6개로 열거**하고 있었다. 결론("잔여 수도 요금도 없다")은 그대로
유지되지만, 그 결론을 떠받치던 열거가 절반이었다. 다섯 리조트 중 유일하게 "전수 열거가
있어서 단정 가능"하다고 믿었던 곳이 이곳이었다는 점이 이 조사의 교훈이다 —
**세어본 적 없는 목록은 목록처럼 보여도 목록이 아니다.**
(부수 소득: `RMTYPE_DESC`가 "31타입"·"노스48타입"을, `SEC_DIV`가 동을 이미 답하고 있다.
`OAKVALLEY.roomTypes`의 하드코딩과 대조해볼 만한 자리다.)

### 요금표는 공개돼 있다 — 막힌 것은 수집이 아니라 **어느 열인가**다 (`axes`, 2026-08-26)

위 절은 "요금 없음"으로 닫혀 있었고 그건 **예약 API에 대해서** 사실이었다. 다른 문이 있다:

`GET https://api.oakvalley.co.kr/api/v1/village` — **무인증**, 이 파일 머리말이 "재고가
없다, 인벤토리 API로 착각하지 말 것"이라고만 적어둔 그 엔드포인트다. 재고는 정말 없다.
그런데 각 빌리지 객체에 **`roomPriceTable`**이 있고, 그 안에 회원 요금표가 HTML로 들어 있다:

```
객실 타입 × 요금 구분(기명·무기명·회원대여가 + 정상가)
        × 비수기 / 성수기(여름·겨울) / 스페셜 데이
        × 주중(일~목) · 금요일 · 토요일
```

그리고 **힐스 빌리지의 표에는 시즌 달력 자체가 들어 있다** — 비수기·여름성수기·겨울성수기의
날짜 범위, 스페셜 데이 6건(설날·어린이날·광복절·추석·크리스마스·신정), 그리고
`※ 토요일 요금 적용 일자` 예외 목록까지. **시즌을 우리가 발명할 필요가 없다.**
(밸리 빌리지 표에는 달력이 없다 — 두 빌리지에 같은 달력이 적용되는지는 표가 말하지 않는다.)

**조인 키 실측** (`axes`, 로그인 상태):

| | 우리 `roomType` | 요금표 줄 | 판정 |
| --- | --- | --- | --- |
| 힐스 CA·CC·DB·CE·DD | 25·35·37·45·48평 | `25평형 (취사불가)` `35평` `37평` `45평` `48평` | **5/5 1:1** |
| 밸리 NA·SE | 48·52평 | `빌라 N 48평형` `빌라 S 52평형` | **1:1** — 잇는 것은 평형이 아니라 **동**(`SEC_DIV` "N동"·"S동") |
| 밸리 AP·BU | 31·46평 | `31평 (일반)` / `31평 (노블)` 각 2줄 | **모호** |

- `RM_RMTYPE` → (`RMTYPE_DESC`|`ROOM_TYPE_NAME`|`SEC_DIV`)는 **두 빌리지 모두 1:1**이다.
  즉 사이트는 일반/노블을 **한 예약 단위로 접고 있다** — 우리 파서의 문제가 아니라
  재고 자체에 그 축이 없다. 붙인다면 최저가로 접고 화면이 "부터"라고 말해야 한다.
- ⚠️ `ROOM_TYPE_CODE`·`ROOM_TYPE_NAME`은 키 목록에는 있지만 **값이 전부 빈 문자열**이다
  (밸리 24엔티티·힐스 30엔티티 전수). 키가 있다고 값이 있는 게 아니다 — 리솜 `rmAmt`와 같다.

**막힌 곳: 요금표의 어느 열인가.** `getRoomMember`가 답하지 않는다 — 회원권 5개가 전부
`guestType: "콘도회원"` / `complexCd: 2101`(힐스) / `roomTypeCd: 025` / `cdRef1: 10` /
`cdRef5: 5`이고, **기명/무기명을 말하는 필드가 없다.** 밸리 31평 비수기 주중 기준
기명 77,000 · 무기명 80,000 · 회원대여가 98,000으로 최대 **27% 차이**다.

**운영자가 그 한 줄을 답했다: 기명** (2026-08-26). 그래서 붙인다 — `OAKVALLEY.rateFare`가
그 답이고, 관측이 아니라 사람의 답이라는 것이 그 상수의 주석에 적혀 있다. 회원권 구성이
바뀌면 거기를 같이 고쳐야 하고, 안 고치면 증상은 에러가 아니라 4~27% 틀린 금액이다.
(`cdRef1`/`cdRef5`가 그걸 뜻할 수도 있지만 디코딩할 근거가 없고, 근거 없는 디코딩은
27% 틀린 금액을 발행하는 길이다.)

### 요금 수집 — 표를 읽고 밤마다 판정한다 (`rates.ts`, 2026-08-26)

수집기는 `src/crawlers/oakvalley/rates.ts` 하나이고, 다른 넷과 성격이 다르다:
**사이트에 묻지 않고 공표된 표로 계산한다.** 그래서 `price_kind`가 `member`가 아니라
`memberTable`이다 — 견적과 계산은 신뢰 등급이 다르고, 숫자만으로는 구별되지 않는다.

- **패스당 공개 API 한 번.** `ctx.page`로 키잉한 WeakMap 캐시(한화 `booted`와 같은 이유).
  비용이 O(1)이라 **`withPrices` 게이트를 타지 않는다** — 그 게이트가 재는 것은 비용이고,
  리솜처럼 행마다 콜인 경우를 위한 것이다.
- **밤마다 따로 판정해 더한다.** 시즌도 요일도 밤마다 다르므로 한 밤 값에 박수를 곱하면
  주말이 낀 숙박에서 틀린다. 판정할 수 없는 밤이 하나라도 있으면 그 행은 요금이 없다.
- **비수기 목록은 읽지 않는다.** 성수기도 스페셜도 아닌 날이 비수기다. 세 목록을 다 읽으면
  서로 모순될 수 있는 사본이 셋이 된다. 대신 **달력의 사정권**(성수기·스페셜 범위의
  최소~최대) 밖 날짜는 비수기라고 부르지 않는다 — 아직 공표되지 않은 요금을 지어내는 일이다.
- **`※ 토요일 요금 적용 일자`가 이 파일에서 가장 무른 부분이다.** 표 밖의 산문이고
  (`2026년 3/1(일), 5/3(일)~5/4(월), …`), 놓치면 하필 사람이 가장 많이 예약하는 날만
  조용히 싼 값이 나간다. 그래서 문구가 있는데 한 날짜도 못 읽으면 **요금 전체를 포기한다.**
- **달력은 리조트 전체로 본다.** 실제로는 힐스 빌리지 표에만 실려 있다(밸리에는 없다).
  두 빌리지가 서로 다른 달력을 공표하면 `buildRateBook`이 **요금을 0개 만든다** — 어느
  쪽이 맞는지 알 수 없을 때 고르지 않기 위해서다.
- 표의 형태가 기대와 다르면(줄 수, 셀 수, 숫자 파싱 어느 하나라도) 그 빌리지는 요금이
  없다. 표는 개정되고 개정은 통보되지 않는다.

실사이트 검증(2026-08-26): 핫 윈도우 60/60 · 639행 · 22.2초, **매핑된 6종은 `available`
행 100%**에 요금(25평 65/65 · 35평 61/61 · 37평 63/63 · 45평 49/49 · 48평 111/111 ·
52평 16/16), 31평·46평은 의도대로 0. 파서를 표와 직접 대조해 8/8 일치 — 힐스 25평
수 69,000 / 금 90,000 / 토 104,000, 추석 스페셜 135,000, **일요일이지만 토요일 예외일인
10/4에 104,000**, 밸리 빌라 N 48평형 금 161,000. 달력 밖(2028-06-01)은 `null`.
DB 불변식 위반 0건.

### 인원은 아무도 열어보지 않은 문 뒤에 있었다 (`api/v1/room`, 2026-08-31)

예약 API(`getCalendar` 14키)에 정원이 없다는 것도, 공개 `api/v1/village` 전문에
`인원`·`정원`이 0건이라는 것도 사실이었다. 그런데 **셋째 엔드포인트가 있다**:

```
GET api.oakvalley.co.kr/api/v1/condo                  ← 동(棟) 목록, 8건
GET api.oakvalley.co.kr/api/v1/room?idCondo=<동 id>   ← 그 동의 객실, 정원 포함
```

둘 다 **무인증**이다. 객실 하나가 `name`("31평")과 함께 `standardCount`/`maxCount`를 준다.

- ⚠️ **이 파일 머리말이 이 문을 가리고 있었다** — `/api/v1/village`와 `/api/v1/condo`를
  "재고가 없다, 인벤토리 API로 착각하지 말 것"이라고만 적어둔 문장이다. 맞는 말이었고,
  **재고가 없다는 것이 정원도 없다는 뜻은 아니었다.** `api/v1/room`은 그 문장에 이름조차
  없었고 이 저장소가 한 번도 부른 적이 없다.
- **파라미터 `idCondo`는 관측이다.** 마케팅 SPA 번들의 `getRoomTypeList`가
  `xe.get("/api/v1/room",{params:t})`이고 호출부가 `{idCondo: t}`다. 추측으로는 못 찾는다 —
  틀린 이름은 전부 같은 400(`"콘도 정보가 누락되었습니다"`)이라 **이름이 틀린 것과 값이
  틀린 것이 구별되지 않는다.** (`api/v1/condo/{id}`는 404다. 상세는 `condo/detail/{id}`.)

**조인은 평형 라벨이고, 9종이 전부 붙는다** (실측 2026-08-31):

| | 우리 `RM_RMTYPE` | 매칭된 공개 객실명 | 기준/최대 |
| --- | --- | --- | --- |
| 밸리 | AP 31평 | `31평` · `노블 31평 · A` · `노블 31평·B` | **5/5 합의** |
| 밸리 | BU 46평 | `46평` · `노블 46평` | **7/7 합의** |
| 밸리 | NA 48평 / SE 52평 | `48평` / `52평` | 7/7 |
| 힐스 | CA 25평 | `25평` · `25평 (원룸)` | **4/4 합의** |
| 힐스 | CC 35평 / DB 37평 / CE 45평 | 각 1건 | 5/5 · 5/5 · 7/7 |
| 힐스 | DD 48평 | `48평·A` · `48평·B` | **7/7 합의** |

**요금에서 막힌 바로 그 축이 여기서는 뚫린다.** `config.rateRows`의 `AP`·`BU`가 비어 있는
이유는 요금표의 `31평 (일반)`과 `31평 (노블)`이 ~20% 달라 고를 수 없어서인데, **정원은 그
변형들이 같은 값이다.** 그래서 같은 크롤러에서 요금은 7종, 정원은 **9종**이 붙는다.
규칙은 그래도 하나다 — **매칭된 이름들이 한 값에 합의할 때만 붙인다**(`occupancy.ts`의
`record`). 실측에서 9종 전부 합의했고, 합의가 깨지면 그 종은 그냥 정원이 없다.

수집기는 `src/crawlers/oakvalley/occupancy.ts`이고 `rates.ts`와 같은 모양이다 —
`ctx.page`로 키잉한 WeakMap 캐시로 **패스당 한 번**, **절대 throw 하지 않는다**(부가 정보
하나가 `withDeadline`을 넘기면 그 패스의 재고 행 전부를 잃는다). `withPrices` 게이트를
타지 않는 이유도 같다: 그 게이트가 재는 것은 비용이고 여기는 O(1)이다.

실사이트 검증(2026-08-31): 전 지점 1윈도우 **279행 전부 부착**(밸리 124 · 힐스 155),
핫 윈도우 **60/60 · 549행 · 26.5초**, `max < std` 0건, 한쪽만 있는 행 0건,
`available` 양쪽 모두 부착(요금과 다른 점), 요금 불변식 회귀 없음.

### 예약내역 — `/mail`의 예약 불러오기 (2026-11-24, `oakvalley/reservations.ts`)

메일 화면(`/mail`)의 "예약 불러오기"가 읽는다 — 러너 `crawlers/reservations-run.ts`, 라우트 `GET /api/mail/reservations`. 읽기 전용이고 결과는 저장하지 않는다.

- 예약확인은 `c_100.jsp` 안에 끼워 넣는 `c_701.jsp`이고, 그 스크립트가 폼 `data_param_rev_search`를
  `POST /condo.reservation.pns?revSearch_{J|M|C}`로 보낸다. J(지정)·M(미지정)은 사람이 회원권을 고른 뒤에 정해지는데,
  **C(사이버 아이디 기준)가 이 웹 계정의 예약 전부를 준다** — 회원권을 고르지 않고 C를 직접 부른다. 실측 25건, 1.2초.
  (`mypage/my_reslist.jsp`는 404다. `c_handler.js`에 남은 옛 경로다.)
- 폼에 서버 서명 `ptSignature`가 있어 URL만으로 조립할 수 없다 — 재고 크롤러처럼 `c_100.jsp`를 한 번 열어 폼 값과
  `CERTIFICATE_IN_CYBER_ID`를 읽는다. 날짜(`IN_ARR_DATE`/`IN_DEP_DATE`)는 비우면 앞으로의 예약을 준다.
- 쓰는 칸 — 화면 열과 같다: `RES_FOLIO`(예약번호) · `RES_NAME`(투숙자) · `RES_CALLER`(예약자 = 회사명, 25건 중 23건이
  투숙자와 같다) · `RES_ARR`/`RES_DEP`(YYYY-MM-DD) · `RES_COMPLEX`(1101 밸리 / 2101 힐스 → "원주 밸리빌리지"/"원주 힐스빌리지") ·
  `RES_PYNG + RES_RMDESC`(예 `25평 C25타입`) · `RES_RMRATE`(화면 '요금').
- ⚠️ `CANCEL_YN = Y`는 "취소됨"이 아니라 **"취소할 수 있음"**이다(예약완료 25건 전부 Y). 상태는 `RES_TYPE_DESC`로 본다.
- 📌 `RES_RMRATE`가 박수만큼의 총액인지는 실측 표본이 전부 1박이라 확인되지 않았다.

## 로컬 검증

```bash
npx tsx scripts/debug-oakvalley.ts main        # 진입점 · 아웃바운드 호스트
npx tsx scripts/debug-oakvalley.ts login       # 로그인 폼 (로그인하지 않음)
npx tsx scripts/debug-oakvalley.ts doLogin     # 실로그인 → 토큰·쿠키 도메인·session_yn
npx tsx scripts/debug-oakvalley.ts bridge      # SPA→JSP 홉별 session_yn · 폼 필드 · 회원권
npx tsx scripts/debug-oakvalley.ts session     # JSESSIONID TTL 폴링
npx tsx scripts/debug-oakvalley.ts cal         # getCalendar 2방식 대조 + 서명 재사용 ×3
npx tsx scripts/debug-oakvalley.ts probe       # 어떤 오버라이드가 실제로 먹는가
npx tsx scripts/debug-oakvalley.ts span        # 달 범위 · 박수 무영향 · 월 경계 연속성
npx tsx scripts/debug-oakvalley.ts memberships # 회원권이 달력을 바꾸는가
npx tsx scripts/debug-oakvalley.ts rows        # search+parse 단독 실행
npx tsx scripts/debug-oakvalley.ts diff        # 지점·객실유형 ↔ OAKVALLEY config 대조
npx tsx scripts/debug-oakvalley.ts keys        # 응답 키 전수 조사 (금액 조사)
npx tsx scripts/debug-oakvalley.ts axes        # 공개 요금표 ↔ 우리 행의 조인 키 (금액 조사 Q4)
npx tsx scripts/run-crawl.ts OAKVALLEY hot     # 핫 윈도우 60개 — 윈도우 스킵을 보는 유일한 방법
```

`doLogin`만 실계정을 쓰고 나머지는 `/tmp/oakvalley-debug-state.json`을 재사용한다.
리솜의 `seedCrawlerCookie` 같은 변환은 필요 없다 — 오크밸리 인증은 평범한 컨텍스트
쿠키라 저장된 상태가 그대로 크롤러가 원하는 것이다.

**`probe` 스텝이 존재하는 이유**: `ptSignature`가 붙어 있으면 "요청이 성공했다"가
"요청이 반영됐다"의 증거가 되지 못한다. 서명된 필드는 조용히 원래 값으로 되돌아갈 수
있고, 그 결과는 에러가 아니라 **틀린 달의 정답**이다. 한 번에 한 필드씩 바꿔 무엇이
움직이는지 보는 것이 유일한 판별법이다.
