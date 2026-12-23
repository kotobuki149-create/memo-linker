/** 本文の文字種からタグ候補を作る(純粋関数。意味は解釈しない) */
export const MAX_CANDIDATES = 10;

// ひらがな・空白・句読点が区切り。漢字・カタカナ・英数字が続く部分は、結合語1つとして扱う
const TOKEN = /(?:[\p{Script=Han}\p{Script=Katakana}\p{Script=Latin}\p{Nd}々ーｰﾞﾟ+#＋＃]|(?<=\p{Script=Latin})[.\-](?=\p{Script=Latin}))+/gu;
const URL_LIKE = /(?:https?:\/\/|www\.)[!-~]+/g;
const QUANTITY = /^(?:\p{Nd}+(?:年|月|日|時|分|秒|円|個|件|回|人))+$/u;

export type Extraction = { tooLong: false; candidates: string[] } | { tooLong: true; candidates: [] };

export function extractCandidates(text: string, max = MAX_CANDIDATES): Extraction {
  const seen = new Map<string, string>(); // 照合用キー → 表示用の原文
  for (const m of text.replace(URL_LIKE, " ").matchAll(TOKEN)) {
    const word = m[0].replace(/^[+#＋＃]+/, "");
    if ([...word].length < 2 || !/\p{L}/u.test(word) || QUANTITY.test(word)) continue;
    const key = word.normalize("NFKC").toLowerCase();
    if (!seen.has(key)) seen.set(key, word);
    if (seen.size > max) return { tooLong: true, candidates: [] };
  }
  return { tooLong: false, candidates: [...seen.values()] };
}
