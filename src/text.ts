/** 吹き出し・パネルに出す、メモ本文の冒頭の文字数(2行ぶん) */
export const SNIPPET_CHARS = 50;

/** 本文を空白でつないで1続きにし、冒頭だけを返す。長ければ「…」で省略する */
export function snippet(body: string): string {
  const chars = [...body.replace(/\s+/g, " ").trim()];
  return chars.length > SNIPPET_CHARS ? chars.slice(0, SNIPPET_CHARS).join("") + "…" : chars.join("");
}
