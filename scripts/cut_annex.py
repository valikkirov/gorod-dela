"""Второй зал (присоединённое помещение, slot.ts): пустая комната и кусочки мебели для кафе и бистро.

Как у зала бистро (cut_bistro.py): зал с мебелью L1 нарисован в Magnific (Nano Banana 2.1) по образцу первого зала,
пустая комната empty — его правка «убери мебель», каждая вещь — правка «оставь только её, остальное — пурпур #FF00FF».

Запуск из корня репозитория:  python3 scripts/cut_annex.py
Исходники — art-src/v2/annex/{cafe,bistro}: L1.png, empty.png, iso/<вещь>.png.
Выход: src/game/art/annex/<зал>-room.webp, <место>-<вещь>.webp и src/game/annexFrames.ts.
"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cut_bistro as cb  # noqa: E402  — те же key/pick/align/shift, размеры 1200×896 и кадр комнаты

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'art-src' / 'v2' / 'annex'
OUT = ROOT / 'src' / 'game' / 'art' / 'annex'

# Кусочек: картинка на пурпуре и где лежит его середина (пиксели 1200×896)
PIECES: dict[str, dict[str, tuple[str, tuple[int, int, int, int]]]] = {
    'cafe': {
        'x-sofa-sofa': ('sofa', (340, 310, 640, 500)),
        'x-shelf-bookshelf': ('shelf', (620, 130, 900, 490)),
        'x-plant-monstera': ('plant', (200, 220, 380, 480)),
        'x-bar-bar': ('bar', (890, 180, 1140, 660)),
        'x-table-4-table4': ('table-4', (280, 480, 560, 730)),
        'x-table-2-table2': ('table-2', (690, 560, 940, 720)),
    },
    'bistro': {
        'xb-palm-palm': ('palm', (180, 180, 400, 490)),
        'xb-tv-tv': ('tv', (380, 160, 560, 280)),
        'xb-booth-booth': ('booth', (660, 310, 960, 500)),
        'xb-center-commune': ('center', (340, 450, 730, 630)),
        'xb-front-table2': ('front', (230, 560, 480, 730)),
        'xb-window-stools': ('window', (900, 180, 1140, 650)),
    },
}


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for f in OUT.glob('*.webp'):
        f.unlink()
    frames: dict[str, tuple[int, int, int, int]] = {}
    k = cb.ROOM_W / (cb.CROP[2] - cb.CROP[0])
    for hall, pieces in PIECES.items():
        cb.SRC = SRC / hall
        cb.ISO = SRC / hall / 'iso'
        empty = cb.rgb('empty')
        Image.fromarray(empty.astype(np.uint8)).crop(cb.CROP).resize((cb.ROOM_W, cb.ROOM_H), Image.LANCZOS).save(
            OUT / f'{hall}-room.webp', quality=90
        )
        ref = cb.rgb('L1')
        for name, (iso, box) in pieces.items():
            col, alpha = cb.key(iso)
            alpha = cb.pick(alpha, box)
            dx, dy = cb.align(col, alpha, ref)
            col, alpha = cb.shift(col, dx, dy), cb.shift(alpha, dx, dy)
            ys, xs = np.nonzero(alpha > 0.04)
            if not len(ys):
                print('пусто', name)
                continue
            x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
            rgba = np.dstack([col, alpha * 255]).clip(0, 255).astype(np.uint8)[y0:y1, x0:x1]
            w, h = max(1, round((x1 - x0) * k)), max(1, round((y1 - y0) * k))
            Image.fromarray(rgba).resize((w, h), Image.LANCZOS).save(OUT / f'{name}.webp', quality=92, alpha_quality=100)
            rx, ry = cb.to_room(x0, y0)
            frames[name] = (round(rx), round(ry), w, h)
            print(f'{name}: сдвиг {dx},{dy}, {w}×{h}')
    lines = [
        '// Сгенерировано scripts/cut_annex.py — не править руками',
        f'export const ANNEX_ROOM = {{ w: {cb.ROOM_W}, h: {cb.ROOM_H} }};',
        '/** Кусочки второго зала «место-вещь»: x, y, w, h в пикселях комнаты */',
        'export const ANNEX_FRAMES: Record<string, [number, number, number, number]> = {',
        *[f"  '{n}': [{x}, {y}, {w}, {h}]," for n, (x, y, w, h) in sorted(frames.items())],
        '};',
        '',
    ]
    (ROOT / 'src' / 'game' / 'annexFrames.ts').write_text('\n'.join(lines))


if __name__ == '__main__':
    main()
