/**
 * 日付・期限に関する判定の、唯一の窓口(純粋関数。DOM にも chrome.* にも依存しない)。
 * 仕様を変えるときは、ここの設定(DEFAULT_SCHEDULE)を変える。ほかのファイルに、日数・段階ごとの一致数・日付の計算を書かない
 * (test/schedule.test.mjs が、ここ以外にそれらが書かれていないことを検査する)。
 *
 * 日付の持ち方(Memo.dates / Memo.doneDates):
 *  - "MM-DD"      毎年くり返す日付(これまでの「日付タグ」)
 *  - "YYYY-MM-DD" 単発の日付(これまでの「予定」の日付、新しく設定する日付)
 *  - doneDates    完了した「発生日」("YYYY-MM-DD")。単発なら、その日付。毎年なら、完了した年の発生日。次の年の発生日は、別の日として、また有効になる
 */
export type Tier = "today" | "soon" | "normal";

export interface ScheduleConfig {
  /** 段階ごとに必要な、メモ単位の「異なるタグの一致種類数」(同じタグは何回出ても1種類) */
  kinds: Record<Tier, number>;
  /** 「期限が近い」とする日数(当日は含まない。当日は today) */
  soonDays: number;
  /** ページ上の日付の文字(12月7日 など)に反応させる条件 */
  pageDates: {
    /** 毎年くり返す日付は、いつも反応させるか */
    yearly: boolean;
    /** 単発の日付は、どの段階のときだけ反応させるか(ページ上のマーカーを増やしすぎないため) */
    onceTiers: Tier[];
  };
  /** 閏日(02-29)の毎年の日付を、閏年でない年に、どの日として扱うか */
  leapDayFallback: "02-28" | "03-01";
  /** 完了の記録(doneDates)を残す日数。これより古い記録は、整理してよい */
  doneKeepDays: number;
}

export const DEFAULT_SCHEDULE: ScheduleConfig = {
  kinds: { today: 1, soon: 2, normal: 3 },
  soonDays: 3,
  pageDates: { yearly: true, onceTiers: ["today", "soon"] },
  leapDayFallback: "02-28",
  doneKeepDays: 400,
};

/** 並び順用: 小さいほど緊急 */
export const TIER_RANK: Record<Tier, number> = { today: 0, soon: 1, normal: 2 };

export const requiredKinds = (tier: Tier, cfg: ScheduleConfig = DEFAULT_SCHEDULE): number => cfg.kinds[tier];

// ---------- 日付の形式と検証 ----------
const DAY_MS = 86_400_000;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const MD = /^(\d{2})-(\d{2})$/;
const pad2 = (n: number) => String(n).padStart(2, "0");
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const DIM = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export const isYearly = (s: string): boolean => MD.test(s);

/** "YYYY-MM-DD" として存在する日付か(2月30日などは false) */
export function isValidYmd(s: unknown): boolean {
  if (typeof s !== "string") return false;
  const m = YMD.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= (mo === 2 && !isLeap(y) ? 28 : DIM[mo - 1]);
}

/** "MM-DD" として存在する日付か(02-29 は有効) */
export function isValidMd(s: unknown): boolean {
  if (typeof s !== "string") return false;
  const m = MD.exec(s);
  if (!m) return false;
  const [mo, d] = [Number(m[1]), Number(m[2])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= DIM[mo - 1];
}

export const isValidDateEntry = (s: unknown): boolean => isValidYmd(s) || isValidMd(s);

/** 保存データ・読み込んだファイルの日付を、安全な形に整える(不正な項目と重複を捨てる。順番は保つ) */
export function normalizeDates(raw: unknown): string[] {
  return Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => isValidDateEntry(x)))] : [];
}
export function normalizeDoneDates(raw: unknown): string[] {
  return Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => isValidYmd(x)))] : [];
}

export const ymdOf = (d: Date): string => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const monthDayOf = (d: Date): string => `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const utcOf = (ymd: string): number => {
  const m = YMD.exec(ymd)!;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
};

/** 今日(端末のローカルの日付)から見た、日付までの日数。今日なら0、明日なら1、昨日なら-1。日付が不正なら null */
export function daysUntil(ymd: string, now: Date): number | null {
  if (!isValidYmd(ymd)) return null;
  return Math.round((utcOf(ymd) - utcOf(ymdOf(now))) / DAY_MS); // 夏時間に左右されないよう、UTCの日付で数える
}

/** 毎年の日付 "MM-DD" を、指定した年の "YYYY-MM-DD" にする。閏日は、閏年でない年に、設定の日として扱う */
function resolveYearly(md: string, year: number, cfg: ScheduleConfig): string {
  if (md === "02-29" && !isLeap(year)) return `${year}-${cfg.leapDayFallback}`;
  return `${year}-${md}`;
}

/** 日付の項目の「次に来る(または今日の)発生日」。単発はその日付自身(過ぎていても)。毎年は、今日以降で最も近い日。不正なら null */
export function nextOccurrence(entry: string, now: Date, cfg: ScheduleConfig = DEFAULT_SCHEDULE): string | null {
  if (isValidYmd(entry)) return entry;
  if (!isValidMd(entry)) return null;
  const today = ymdOf(now);
  const thisYear = resolveYearly(entry, now.getFullYear(), cfg);
  return thisYear >= today ? thisYear : resolveYearly(entry, now.getFullYear() + 1, cfg);
}

/** 日付の項目が、その日(ymd)に当たるか(カレンダーに出すかの判定) */
export function occursOn(entry: string, ymd: string, cfg: ScheduleConfig = DEFAULT_SCHEDULE): boolean {
  if (isValidYmd(entry)) return entry === ymd;
  if (!isValidMd(entry) || !isValidYmd(ymd)) return false;
  return resolveYearly(entry, Number(ymd.slice(0, 4)), cfg) === ymd;
}

/** メモがその日に当たるか(日付のどれかが当たれば) */
export const memoOccursOn = (memo: { dates?: string[] }, ymd: string, cfg: ScheduleConfig = DEFAULT_SCHEDULE): boolean => (memo.dates ?? []).some((d) => occursOn(d, ymd, cfg));

// ---------- 段階の判定 ----------
export function tierForDays(days: number, cfg: ScheduleConfig = DEFAULT_SCHEDULE): Tier {
  if (days === 0) return "today";
  return days > 0 && days <= cfg.soonDays ? "soon" : "normal";
}

export interface ScheduleState {
  tier: Tier;
  /** 段階が today / soon のときの、日付までの日数 */
  days: number | null;
  /** 段階を決めた発生日("YYYY-MM-DD")。なければ null */
  date: string | null;
}

/**
 * メモの、いまの段階。日付のうち、完了しておらず、過ぎていない発生日の中で最も近いもので決める。
 * 日付なし・すべて完了・単発の日付がすべて過ぎている(翌日以降)ときは、通常。
 */
export function scheduleOf(memo: { dates?: string[]; doneDates?: string[] }, now: Date, cfg: ScheduleConfig = DEFAULT_SCHEDULE): ScheduleState {
  const done = new Set(memo.doneDates ?? []);
  let best: { date: string; days: number } | null = null;
  for (const entry of memo.dates ?? []) {
    const occ = nextOccurrence(entry, now, cfg);
    const days = occ ? daysUntil(occ, now) : null;
    if (!occ || days === null || days < 0 || done.has(occ)) continue;
    if (!best || days < best.days) best = { date: occ, days };
  }
  const normal: ScheduleState = { tier: "normal", days: null, date: null };
  if (!best) return normal;
  const tier = tierForDays(best.days, cfg);
  return tier === "normal" ? normal : { tier, days: best.days, date: best.date };
}

// ---------- ページ上の日付の文字への反応 ----------
/** ページ上の日付の文字("MM-DD")と照合するキー。毎年の日付は、設定によって、いつも。単発の日付は、設定の段階のときだけ */
export function pageDateKeys(memo: { dates?: string[]; doneDates?: string[] }, now: Date, cfg: ScheduleConfig = DEFAULT_SCHEDULE): string[] {
  const done = new Set(memo.doneDates ?? []);
  const keys = new Set<string>();
  for (const entry of memo.dates ?? []) {
    if (isValidMd(entry)) {
      if (cfg.pageDates.yearly) keys.add(entry);
    } else if (isValidYmd(entry) && !done.has(entry)) {
      const days = daysUntil(entry, now);
      if (days !== null && days >= 0 && cfg.pageDates.onceTiers.includes(tierForDays(days, cfg))) keys.add(entry.slice(5));
    }
  }
  return [...keys];
}

// ---------- 完了の記録 ----------
/** 完了の記録に、発生日を加える(古い記録は整理する) */
export function markDone(doneDates: string[], occurrence: string, now: Date, cfg: ScheduleConfig = DEFAULT_SCHEDULE): string[] {
  const limit = ymdOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - cfg.doneKeepDays));
  return [...new Set([...doneDates, occurrence])].filter((d) => d >= limit).sort();
}
export const unmarkDone = (doneDates: string[], occurrence: string): string[] => doneDates.filter((d) => d !== occurrence);

// ---------- 画面に出す文言(設定から生成する) ----------
/** 吹き出し・パネルの、緊急度のラベル(通常は空) */
export function tierLabel(tier: Tier, days: number | null): string {
  if (tier === "today") return "予定当日";
  return tier === "soon" && days !== null ? `予定まであと${days}日` : "";
}

/** 日付の項目の状態を、文字で伝える(当日・あとN日・期限切れ・完了。毎年の日付は、次の発生日で見る) */
export function stateText(entry: string, doneDates: string[], now: Date, cfg: ScheduleConfig = DEFAULT_SCHEDULE): string {
  const occ = nextOccurrence(entry, now, cfg);
  const days = occ ? daysUntil(occ, now) : null;
  if (!occ || days === null) return "";
  if (doneDates.includes(occ)) return "完了";
  if (days < 0) return "期限切れ";
  return days === 0 ? "当日" : `あと${days}日`;
}

/** 日付の項目の見出し("2026年12月20日" / "毎年 12月7日") */
export function entryLabel(entry: string): string {
  if (isValidMd(entry)) return `毎年 ${Number(entry.slice(0, 2))}月${Number(entry.slice(3))}日`;
  const m = YMD.exec(entry);
  return m ? `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日` : entry;
}

/** 「期限が近い」の見出し(設定の画面など) */
export const soonLabel = (cfg: ScheduleConfig = DEFAULT_SCHEDULE): string => `期限が近い(${cfg.soonDays}日以内)`;

/** 日付の説明文。設定の数値から作る(仕様を変えても、説明がずれない) */
export function helpText(cfg: ScheduleConfig = DEFAULT_SCHEDULE): string {
  return (
    `日付を設定すると、日付が近いほど少ないタグの一致で、このメモが表示されます(当日は${cfg.kinds.today}種類、${cfg.soonDays}日以内は${cfg.kinds.soon}種類、それ以外は通常の${cfg.kinds.normal}種類)。` +
    "日付を過ぎた翌日以降と、完了した日付では、通常の条件に戻ります。メモは消えません。「毎年くり返す」を選ぶと、毎年その日に当たります(完了は、その年の分だけです)。" +
    "ページ上の日付の文字(12月7日 など)にも反応します(毎年の日付は、いつも。単発の日付は、期限が近いあいだだけ)。"
  );
}
