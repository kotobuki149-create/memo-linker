/** ドラッグ&ドロップで「どこに差し込むか」を決める計算(画面に依存しない) */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 折り返して並んだ要素(タグ)の中で、ポインタ位置に差し込む番号。要素が尽きたら末尾 */
export function insertIndexFlow(boxes: Box[], x: number, y: number): number {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    // 自分より上の行にいる、または同じ行で要素の左半分にいるなら、その要素の前に入れる
    if (y < b.top || (y <= b.top + b.height && x < b.left + b.width / 2)) return i;
  }
  return boxes.length;
}

/** 縦に並んだ要素(グループ)の中で、ポインタ位置に差し込む番号 */
export function insertIndexColumn(boxes: Box[], y: number): number {
  for (let i = 0; i < boxes.length; i++) if (y < boxes[i].top + boxes[i].height / 2) return i;
  return boxes.length;
}
