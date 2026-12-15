from __future__ import annotations

import random
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import List, Optional, Sequence, Tuple, Union

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageFont, ImageOps

# A Pi 3B never outputs more than 1080p, so anything larger only costs SD card space.
SCREEN_SIZE = (1920, 1080)
# Instant prints are 1.34x taller than the photo, so 800px keeps the whole print within 1080.
INSTANT_EDGE = 800
THUMB_EDGE = 480

FONT_DIR = Path(__file__).parent / "static" / "fonts"
STAMP_FONTS = [
    FONT_DIR / "typewriter.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
    "/System/Library/Fonts/Menlo.ttc",
]
HAND_FONTS = [
    FONT_DIR / "hand.ttf",
    "/System/Library/Fonts/Supplemental/Bradley Hand Bold.ttf",
    "/System/Library/Fonts/MarkerFelt.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]

STAMP_ORANGE = (255, 150, 50, 235)
INSTANT_PAPER = (243, 240, 232)
INSTANT_INK = (52, 48, 70)
INSTANT_DATE_INK = (120, 116, 132)

CurvePoints = Sequence[Tuple[int, int]]


@dataclass(frozen=True)
class FilmStock:
    key: str
    name: str
    red: CurvePoints
    green: CurvePoints
    blue: CurvePoints
    saturation: float = 1.0
    grain: float = 0.028
    vignette: float = 0.3
    monochrome: bool = False
    halation: float = 0.0
    instant: bool = False
    original: bool = False

    def lookup_table(self) -> List[int]:
        return _curve(self.red) + _curve(self.green) + _curve(self.blue)


_TRI_X_CURVE = ((0, 6), (64, 44), (128, 132), (192, 214), (255, 252))
_IDENTITY_CURVE = ((0, 0), (255, 255))

STOCKS = {
    stock.key: stock
    for stock in (
        FilmStock(
            key="kodachrome64",
            name="Kodachrome 64",
            red=((0, 0), (64, 52), (128, 138), (192, 212), (255, 250)),
            green=((0, 0), (64, 56), (128, 128), (192, 200), (255, 245)),
            blue=((0, 10), (64, 58), (128, 118), (192, 184), (255, 232)),
            saturation=1.28,
            grain=0.02,
            vignette=0.35,
        ),
        FilmStock(
            key="portra400",
            name="Portra 400",
            red=((0, 20), (64, 80), (128, 144), (192, 206), (255, 250)),
            green=((0, 18), (64, 76), (128, 136), (192, 198), (255, 246)),
            blue=((0, 24), (64, 72), (128, 124), (192, 184), (255, 232)),
            saturation=0.9,
            grain=0.028,
            vignette=0.22,
        ),
        FilmStock(
            key="trix400",
            name="Tri-X 400",
            red=_TRI_X_CURVE,
            green=_TRI_X_CURVE,
            blue=_TRI_X_CURVE,
            monochrome=True,
            grain=0.06,
            vignette=0.4,
        ),
        FilmStock(
            key="polaroid",
            name="Polaroid",
            red=((0, 30), (128, 142), (255, 240)),
            green=((0, 28), (128, 134), (255, 236)),
            blue=((0, 42), (128, 128), (255, 212)),
            saturation=0.82,
            grain=0.02,
            vignette=0.25,
            instant=True,
        ),
        FilmStock(
            key="cinestill800t",
            name="CineStill 800T",
            red=((0, 8), (128, 120), (255, 246)),
            green=((0, 14), (128, 130), (255, 246)),
            blue=((0, 28), (128, 146), (255, 252)),
            saturation=1.05,
            grain=0.042,
            vignette=0.32,
            halation=0.85,
        ),
        FilmStock(
            key="original",
            name="Original",
            red=_IDENTITY_CURVE,
            green=_IDENTITY_CURVE,
            blue=_IDENTITY_CURVE,
            original=True,
        ),
    )
}


def random_stock_key() -> str:
    return random.choice([key for key, stock in STOCKS.items() if not stock.original])


def develop(
    original: Image.Image,
    stock: FilmStock,
    *,
    taken: Optional[date] = None,
    stamp: bool = True,
    caption: str = "",
) -> Image.Image:
    image = _frame_for_stock(original.convert("RGB"), stock)
    if stock.original:
        return _date_stamp(image, taken) if stamp and taken else image
    if stock.monochrome:
        image = image.convert("L", (0.35, 0.5, 0.15, 0)).convert("RGB")
    image = image.point(stock.lookup_table())
    if stock.saturation != 1.0 and not stock.monochrome:
        image = ImageEnhance.Color(image).enhance(stock.saturation)
    if stock.halation:
        image = _halation(image, stock.halation)
    image = _vignette(image, stock.vignette)
    image = _grain(image, stock.grain)
    if stock.instant:
        return _instant_print(image, caption, taken if stamp else None)
    if stamp and taken:
        image = _date_stamp(image, taken)
    return image


def thumbnail(image: Image.Image) -> Image.Image:
    small = image.copy()
    small.thumbnail((THUMB_EDGE, THUMB_EDGE), Image.LANCZOS)
    return small


def _curve(points: CurvePoints) -> List[int]:
    xs, ys = zip(*points)
    return np.clip(np.interp(np.arange(256), xs, ys), 0, 255).astype(np.uint8).tolist()


def _frame_for_stock(image: Image.Image, stock: FilmStock) -> Image.Image:
    if stock.instant:
        return ImageOps.fit(image, (INSTANT_EDGE, INSTANT_EDGE), Image.LANCZOS)
    resized = image.copy()
    resized.thumbnail(SCREEN_SIZE, Image.LANCZOS)
    return resized


def _halation(image: Image.Image, strength: float) -> Image.Image:
    width, height = image.size
    highlights = image.convert("L").point(lambda v: max(0, min(255, (v - 190) * 5)))
    # Blurring a downscaled mask is ~100x cheaper than a full-size wide blur on a Pi 3B.
    small = highlights.resize((max(1, width // 10), max(1, height // 10)), Image.BILINEAR)
    glow = small.filter(ImageFilter.GaussianBlur(4)).resize((width, height), Image.BILINEAR)
    tinted = Image.merge(
        "RGB",
        (
            glow.point(lambda v: int(v * strength)),
            glow.point(lambda v: int(v * strength * 0.3)),
            glow.point(lambda v: int(v * strength * 0.15)),
        ),
    )
    return ImageChops.screen(image, tinted)


def _vignette(image: Image.Image, strength: float) -> Image.Image:
    y, x = np.ogrid[-1:1:256j, -1:1:256j]
    distance = np.sqrt(x * x + y * y) / np.sqrt(2)
    t = np.clip((distance - 0.45) / 0.55, 0, 1)
    shade = 1 - strength * t * t * (3 - 2 * t)
    mask = Image.fromarray((shade * 255).astype(np.uint8), "L").resize(image.size, Image.BILINEAR)
    return ImageChops.multiply(image, Image.merge("RGB", (mask, mask, mask)))


def _grain(image: Image.Image, amount: float) -> Image.Image:
    pixels = np.asarray(image, dtype=np.float32)
    height, width = pixels.shape[:2]
    noise = np.random.default_rng().standard_normal((height // 2 + 1, width // 2 + 1))
    clumped = np.asarray(
        Image.fromarray(noise.astype(np.float32), "F").resize((width, height), Image.BILINEAR)
    )
    luminance = pixels.mean(axis=2) / 255
    # Real grain is most visible in midtones and fades in pure blacks and whites.
    weight = 0.35 + 2.6 * luminance * (1 - luminance)
    pixels += (clumped * weight * amount * 255)[..., None]
    return Image.fromarray(np.clip(pixels, 0, 255).astype(np.uint8), "RGB")


def _font(candidates: Sequence[Union[str, Path]], size: int) -> ImageFont.ImageFont:
    for candidate in candidates:
        try:
            return ImageFont.truetype(str(candidate), size)
        except OSError:
            continue
    return ImageFont.load_default(size=size)


def _date_stamp(image: Image.Image, taken: date) -> Image.Image:
    width, height = image.size
    size = max(18, height // 26)
    font = _font(STAMP_FONTS, size)
    text = f"'{taken:%y} {taken.month:>2} {taken.day:>2}"

    layer = Image.new("RGBA", image.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    left, top, right, bottom = draw.textbbox((0, 0), text, font=font)
    position = (width - (right - left) - width * 0.05, height - (bottom - top) - height * 0.07)
    draw.text(position, text, font=font, fill=STAMP_ORANGE)

    glow = layer.filter(ImageFilter.GaussianBlur(size * 0.3))
    stamped = Image.alpha_composite(image.convert("RGBA"), glow)
    return Image.alpha_composite(stamped, layer).convert("RGB")


def _instant_print(image: Image.Image, caption: str, taken: Optional[date]) -> Image.Image:
    side = int(image.width * 0.06)
    bottom = int(image.width * 0.28)
    paper = Image.new("RGB", (image.width + 2 * side, image.height + side + bottom), INSTANT_PAPER)
    paper.paste(image, (side, side))
    draw = ImageDraw.Draw(paper)
    draw.rectangle(
        (side - 1, side - 1, side + image.width, side + image.height), outline=(214, 209, 198)
    )

    text_area_top = side + image.height
    if caption.strip():
        _draw_centered_caption(draw, caption.strip(), paper.width, text_area_top, bottom, image.width)
    if taken:
        font = _font(HAND_FONTS, int(bottom * 0.14))
        label = taken.strftime("%b %Y")
        left, top, right, bottom_edge = draw.textbbox((0, 0), label, font=font)
        draw.text(
            (paper.width - side - (right - left), paper.height - side - (bottom_edge - top)),
            label,
            font=font,
            fill=INSTANT_DATE_INK,
        )
    return paper


def _draw_centered_caption(
    draw: ImageDraw.ImageDraw, caption: str, paper_width: int, area_top: int, area_height: int, max_width: int
) -> None:
    size = int(area_height * 0.3)
    while True:
        font = _font(HAND_FONTS, size)
        left, top, right, bottom = draw.textbbox((0, 0), caption, font=font)
        if right - left <= max_width * 0.92 or size <= 16:
            break
        size = int(size * 0.9)
    x = (paper_width - (right - left)) / 2 - left
    y = area_top + (area_height * 0.42) - (bottom - top) / 2 - top
    draw.text((x, y), caption, font=font, fill=INSTANT_INK)
