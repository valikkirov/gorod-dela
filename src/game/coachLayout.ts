/** Независимая от DOM геометрия размещения обучающей подсказки. */
export interface CoachRect {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface CoachPlacement {
  left: number;
  top: number;
  arrow: 'above' | 'below' | null;
}

export function placeCoachBubble(
  viewportWidth: number,
  viewportHeight: number,
  bubbleWidth: number,
  bubbleHeight: number,
  safeTop: number,
  target: CoachRect | null,
): CoachPlacement {
  const edge = 12;
  const gap = 16;
  const topBound = Math.max(edge, safeTop);
  const bottomBound = viewportHeight - edge - bubbleHeight;
  const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, Math.max(lo, hi)));
  const x = (n: number) => clamp(n, edge, viewportWidth - edge - bubbleWidth);
  const y = (n: number) => clamp(n, topBound, bottomBound);
  if (!target) return { left: x((viewportWidth - bubbleWidth) / 2), top: topBound, arrow: null };
  const middleX = target.left + target.width / 2;
  const middleY = target.top + target.height / 2;
  // viewportWidth может быть границей карты, а цель — внутри панели справа.
  // При таком ограничении держим подсказку у границы панели, а не у левого края карты.
  if (target.left >= viewportWidth - edge)
    return { left: x(viewportWidth - edge - bubbleWidth), top: y(middleY - bubbleHeight / 2), arrow: null };
  const above = { left: middleX - bubbleWidth / 2, top: target.top - bubbleHeight - gap, arrow: 'below' as const };
  const below = { left: middleX - bubbleWidth / 2, top: target.top + target.height + gap, arrow: 'above' as const };
  const left = { left: target.left - bubbleWidth - gap, top: middleY - bubbleHeight / 2, arrow: null };
  const right = { left: target.left + target.width + gap, top: middleY - bubbleHeight / 2, arrow: null };
  // На десктопе лучше разместить пояснение со стороны карты, чтобы не перекрывать содержимое панели.
  const order = target.left > viewportWidth * 0.48 ? [left, above, below, right] : [above, below, right, left];
  for (const candidate of order) {
    if (
      candidate.left >= edge &&
      candidate.left + bubbleWidth <= viewportWidth - edge &&
      candidate.top >= topBound &&
      candidate.top + bubbleHeight <= viewportHeight - edge
    ) {
      return candidate;
    }
  }
  // Для узких экранов держим карточку в безопасной зоне, не уводим её за пределы окна.
  const fallbackX = target.left > viewportWidth / 2 ? edge : viewportWidth - edge - bubbleWidth;
  const fallbackTop = target.top - bubbleHeight - gap >= topBound
    ? target.top - bubbleHeight - gap
    : target.top + target.height + gap <= bottomBound
      ? target.top + target.height + gap
      : topBound;
  return { left: x(fallbackX), top: y(fallbackTop), arrow: null };
}
