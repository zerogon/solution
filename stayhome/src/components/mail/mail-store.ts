import type { MailSignature } from "@/lib/mail/body";
import { MAIL_RESORT_KEYS, type MailResortKey } from "@/lib/mail/resorts";

/**
 * `/mail`의 브라우저 저장소(`localStorage`, 키 접두사 `stayhome.mail.`).
 * 서명·로고·고정 안내 이미지가 여기 산다. 메일 화면(`MailComposer`)과 자동 알림 카드
 * (`MailNotifyCard` — 이 값의 사본을 서버에 올린다)가 같이 읽는다.
 */

/** 이름·휴대폰·메일은 기본값이 없다 — 개인 정보라 소스에 두지 않는다. */
export const DEFAULT_SIGNATURE: MailSignature = {
  name: "",
  team: "사내복지기금운영국",
  orgLine: "사내복지기금운영국, 조직문화그룹, 기업문화실 /  SK쉴더스",
  phone: "",
  address: "서울시 강남구 봉은사로 613 5층",
  email: "",
  website: "www.skshieldus.co.kr",
  slogan: "‘수직보다 수평이 더 넓은 세상을 봅니다’",
};

/** 저장소가 막혀 있어도(시크릿 창 등) 화면은 돌아야 한다. */
export const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(`stayhome.mail.${key}`);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): boolean {
    try {
      localStorage.setItem(`stayhome.mail.${key}`, value);
      return true;
    } catch {
      return false;
    }
  },
  del(key: string) {
    try {
      localStorage.removeItem(`stayhome.mail.${key}`);
    } catch {
      // 지울 수 없으면 남을 뿐이다.
    }
  },
};

export function loadSignature(): MailSignature {
  try {
    const saved = JSON.parse(store.get("signature") ?? "{}") as Partial<MailSignature>;
    return { ...DEFAULT_SIGNATURE, ...saved };
  } catch {
    return DEFAULT_SIGNATURE;
  }
}

export function loadFixedImages(): Partial<Record<MailResortKey, string>> {
  const out: Partial<Record<MailResortKey, string>> = {};
  for (const key of MAIL_RESORT_KEYS) {
    const v = store.get(`fixed.${key}`);
    if (v) out[key] = v;
  }
  return out;
}
