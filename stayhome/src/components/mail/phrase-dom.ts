import { esc } from "@/lib/mail/body";
import { isSafeStyleDecl } from "@/lib/mail/phrases";

/**
 * 미리보기에서 고친 문구 블록(DOM) → 저장할 템플릿 HTML.
 *
 * 브라우저의 `contenteditable`은 무엇이든 만들어 낸다(붙여넣은 서식, `div`, 글꼴 `span`…). 그래서
 * `innerHTML`을 그대로 쓰지 않고 DOM을 걸어 **허용 형태만** 다시 적는다 — `b`·`i`·`u`·`br`과 색만
 * 입힌 `span`. 결과는 `isSafePhraseHtml`(`lib/mail/phrases.ts`)을 통과하는 모양이어야 한다.
 * 토큰 조각(`data-t`)은 `{{이름}}`으로 되돌린다.
 */
export function serializePhrase(block: Element): string {
  const html = walk(block)
    // 브라우저가 빈 줄을 잡아 두려고 끝에 붙이는 <br>, 내용 없이 남은 서식 태그.
    .replace(/(?:<br>)+$/, "")
    .replace(/<(b|i|u)><\/\1>/g, "");
  const text = html.replace(/<[^>]*>/g, "").replace(/&nbsp;|\s/g, "");
  return text ? html : "";
}

const WRAP: Record<string, string> = { B: "b", STRONG: "b", I: "i", EM: "i", U: "u" };

function walk(node: Node): string {
  let out = "";
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      out += esc(child.textContent ?? "").replace(/ /g, "&nbsp;");
      continue;
    }
    if (!(child instanceof HTMLElement)) continue;
    const token = child.dataset.t;
    if (token) {
      out += `{{${token}}}`;
      continue;
    }
    const tag = child.tagName;
    if (tag === "BR") {
      out += "<br>";
      continue;
    }
    const inner = walk(child);
    if (WRAP[tag]) {
      out += `<${WRAP[tag]}>${inner}</${WRAP[tag]}>`;
    } else if (tag === "SPAN") {
      const style = safeStyle(child.getAttribute("style") ?? "");
      out += style ? `<span style="${style}">${inner}</span>` : inner;
    } else if (tag === "DIV" || tag === "P") {
      // Enter가 문단을 쪼갠 경우 — 줄바꿈으로 편다.
      out += (out ? "<br>" : "") + inner;
    } else {
      out += inner;
    }
  }
  return out;
}

/** `style` 속성에서 글자색·배경색 선언만 남긴다. `prop:value` 꼴로 붙여 적는다(Outlook 보정 정규식이 이 꼴을 찾는다). */
function safeStyle(raw: string): string {
  return raw
    .split(";")
    .map((decl) => {
      const i = decl.indexOf(":");
      if (i < 0) return null;
      const prop = decl.slice(0, i).trim().toLowerCase();
      const value = decl.slice(i + 1).trim();
      return isSafeStyleDecl(prop, value) ? `${prop}:${value}` : null;
    })
    .filter((d): d is string => d !== null)
    .join(";");
}
