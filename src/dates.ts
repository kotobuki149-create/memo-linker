/** Web上の文章から月日の表記を見つける。年は無視し、"MM-DD" をキーとして返す。 */

/** true にすると「12/27」のような年なしスラッシュ表記も対象にする(分数・スコア等を誤検出しやすい) */
export const ALLOW_BARE_SLASH = false;

export interface DateHit {
  start: number;
  end: number;
  key: string;
  /** 表記に年があるとき */
  year?: number;
}

const DIM = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const pad2 = (n: number) => String(n).padStart(2, "0");
const valid = (m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= DIM[m - 1];
const MONTHS: Record<string, number> = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const MONTH =
  "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";

export const todayKey = (): string => {
  const d = new Date();
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

// 年付きの数字表記(2026/12/27, 2026-12-27, 2026.12.27)。年が必須なので分数やスコアとは混同しない
const P_YEAR_NUM = /(?<![\d./-])(?:19|20|21)\d{2}([/.-])(\d{1,2})\1(\d{1,2})(?!\d)/g;
// 日本語表記(12月27日, 2026年12月27日)
const P_JA = /(?<!\d)(?:(\d{4})年\s*)?(\d{1,2})月\s*(\d{1,2})日/g;
// 英語表記(Dec 27 / December 27th / 27 Dec / 27th of December)。月名は大文字始まりのみ
const P_EN1 = new RegExp(`(?<![A-Za-z])${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\w])`, "g");
const P_EN2 = new RegExp(`(?<![\\w])(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}(?![A-Za-z])`, "g");
const P_BARE = /(?<![\d/.])(\d{1,2})\/(\d{1,2})(?![\d/])/g;

// 全角数字を半角にする(文字数は変わらないので位置はそのまま使える)
const normalize = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

export function findDates(text: string): DateHit[] {
  if (!/[0-9０-９]/.test(text)) return [];
  const t = normalize(text);
  const hits: DateHit[] = [];
  const add = (m: RegExpMatchArray, month: number, day: number, year?: number) => {
    if (valid(month, day)) hits.push({ start: m.index!, end: m.index! + m[0].length, key: `${pad2(month)}-${pad2(day)}`, ...(year ? { year } : {}) });
  };
  const after = (m: RegExpMatchArray) => Number(/^,?\s*((?:19|20|21)\d{2})(?!\d)/.exec(t.slice(m.index! + m[0].length))?.[1]) || undefined;
  for (const m of t.matchAll(P_YEAR_NUM)) add(m, +m[2], +m[3], +m[0].slice(0, 4));
  for (const m of t.matchAll(P_JA)) add(m, +m[2], +m[3], m[1] ? +m[1] : undefined);
  for (const m of t.matchAll(P_EN1)) add(m, MONTHS[m[1].slice(0, 3)], +m[2], after(m));
  for (const m of t.matchAll(P_EN2)) add(m, MONTHS[m[2].slice(0, 3)], +m[1], after(m));
  if (ALLOW_BARE_SLASH) for (const m of t.matchAll(P_BARE)) add(m, +m[1], +m[2]);
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: DateHit[] = [];
  for (const h of hits) if (!out.length || h.start >= out[out.length - 1].end) out.push(h);
  return out;
}
