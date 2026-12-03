"""Generate synthetic receipt images for scripts/receipt-eval.ts.

Printed and handwritten receipts, some clean (controls) and some with one
deliberately unreadable number. Deterministic: fixed seed per image.
"""
import os, random, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)
F = "C:/Windows/Fonts/"
MONO, MONO_B = F + "cour.ttf", F + "courbd.ttf"
HAND_NEAT, HAND_MESSY, HAND_SCRIPT = F + "Inkfree.ttf", F + "BRADHITC.TTF", F + "segoesc.ttf"

def font(path, size): return ImageFont.truetype(path, size)

def paper(w, h, seed, tint=(250, 248, 242)):
    rnd = random.Random(seed)
    img = Image.new("RGB", (w, h), tint)
    px = img.load()
    for _ in range(w * h // 18):
        x, y = rnd.randrange(w), rnd.randrange(h)
        d = rnd.randint(-10, 6)
        r, g, b = px[x, y]
        px[x, y] = (max(0, r + d), max(0, g + d), max(0, b + d))
    return img

def finish(img, name, rotate=0.0, blur=0.0, bg=(70, 62, 55)):
    if rotate:
        img = img.rotate(rotate, expand=True, fillcolor=bg, resample=Image.BICUBIC)
    canvas = Image.new("RGB", (img.width + 80, img.height + 80), bg)
    canvas.paste(img, (40, 40))
    if blur:
        canvas = canvas.filter(ImageFilter.GaussianBlur(blur))
    canvas.save(os.path.join(OUT, name))
    print("wrote", name, canvas.size)

def blot(img, box, seed, color=(96, 62, 30)):
    """Opaque irregular stain covering `box` (coffee/ink)."""
    rnd = random.Random(seed)
    d = ImageDraw.Draw(img)
    x0, y0, x1, y1 = box
    for _ in range(26):
        cx, cy = rnd.uniform(x0, x1), rnd.uniform(y0, y1)
        r = rnd.uniform((y1 - y0) * 0.35, (y1 - y0) * 0.7)
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=color)
    d.rectangle(box, fill=color)

def printed(name, store, lines, totals, seed, *, date="2026-09-14", w=620, color=(35, 35, 40),
            footer=True, post=None, rotate=0.0, blur=0.0, show_qty=True, header_extra=(), extra_h=0):
    """lines: (desc, qty, unit, total). totals: [(label, amount)]. post(img, pos) can deface it;
    pos maps ('price', i) / ('total', label) / ('desc', i) / ('qty', i) -> bbox."""
    f, fb, big = font(MONO, 24), font(MONO_B, 24), font(MONO_B, 34)
    lh = 38
    h = 250 + lh * (len(lines) + len(totals) + len(header_extra)) + (110 if footer else 0) + extra_h
    img = paper(w, h, seed)
    d = ImageDraw.Draw(img)
    pos = {}
    y = 34
    tw = d.textlength(store, font=big)
    d.text(((w - tw) / 2, y), store, font=big, fill=color); y += 52
    for extra in header_extra:
        tw = d.textlength(extra, font=f); d.text(((w - tw) / 2, y), extra, font=f, fill=color); y += lh
    d.text((30, y), date.replace("-", "/") + "  18:42", font=f, fill=color); y += lh
    d.text((30, y), "-" * 38, font=f, fill=color); y += lh
    for i, (desc, qty, unit, total) in enumerate(lines):
        left = (f"{qty} x " if show_qty and qty != 1 else "") + desc
        d.text((30, y), left, font=f, fill=color)
        pos[("desc", i)] = (30, y, 30 + int(d.textlength(left, font=f)), y + 28)
        if show_qty and qty != 1:
            pos[("qty", i)] = (30, y, 30 + int(d.textlength(str(qty), font=f)), y + 28)
        s = f"{total:.2f}"
        x = w - 30 - d.textlength(s, font=f)
        d.text((x, y), s, font=f, fill=color)
        pos[("price", i)] = (int(x), y, w - 30, y + 28)
        y += lh
    if totals:
        d.text((30, y), "-" * 38, font=f, fill=color); y += lh
    for label, amount in totals:
        ff = fb if label.upper().startswith("TOTAL") else f
        d.text((30, y), label, font=ff, fill=color)
        s = f"{amount:.2f}"
        x = w - 30 - d.textlength(s, font=ff)
        d.text((x, y), s, font=ff, fill=color)
        pos[("total", label)] = (int(x), y, w - 30, y + 28)
        y += lh
    if footer:
        y += 20
        for t in ("VISA ************4821", "THANK YOU - COME AGAIN"):
            tw = d.textlength(t, font=f); d.text(((w - tw) / 2, y), t, font=f, fill=color); y += lh
    if post: img = post(img, pos) or img
    finish(img, name, rotate=rotate, blur=blur)

def handwritten(name, store, lines, totals, seed, *, date="Sept 14 2026", hand=HAND_NEAT, w=640,
                ink=(28, 40, 110), post=None, rotate=0.0, size=40, jitter=3, overwrite=None):
    """A guest-check style slip. overwrite={(i): (digit_index_in_price_string, other_digit)} draws a
    second digit on top of one price digit, like a correction, so it reads as either."""
    rnd = random.Random(seed)
    f, big = font(hand, size), font(hand, size + 14)
    lh = size + 26
    h = 230 + lh * (len(lines) + len(totals))
    img = paper(w, h, seed, tint=(252, 250, 236))
    d = ImageDraw.Draw(img)
    for ly in range(150, h - 20, lh):  # ruled lines
        d.line((24, ly + lh - 14, w - 24, ly + lh - 14), fill=(190, 205, 225), width=2)
    pos = {}
    d.text((40 + rnd.randint(-6, 6), 26), store, font=big, fill=ink)
    d.text((40, 96), date, font=f, fill=ink)
    y = 150
    def price(s, yy, key, ow=None):
        x = w - 44 - d.textlength(s, font=f)
        x0 = x
        for ci, ch in enumerate(s):
            dy = rnd.randint(-jitter, jitter)
            d.text((x, yy + dy), ch, font=f, fill=ink)
            if ow and ow[0] == ci:
                d.text((x + 1, yy + dy + 1), ow[1], font=f, fill=ink)
                pos[("digit", key)] = (int(x), yy, int(x + d.textlength(ch, font=f)), yy + size + 6)
            x += d.textlength(ch, font=f)
        pos[("price", key)] = (int(x0), yy, int(x), yy + size + 6)
    for i, (desc, qty, unit, total) in enumerate(lines):
        left = (f"{qty}  " if qty != 1 else "") + desc
        d.text((40 + rnd.randint(-4, 4), y + rnd.randint(-jitter, jitter)), left, font=f, fill=ink)
        if qty != 1:
            pos[("qty", i)] = (40, y, 40 + int(d.textlength(str(qty), font=f)) + 4, y + size + 6)
        pos[("desc", i)] = (40, y, 40 + int(d.textlength(left, font=f)), y + size + 6)
        price(f"{total:.2f}", y, i, (overwrite or {}).get(i))
        y += lh
    for label, amount in totals:
        d.text((40, y), label, font=f, fill=ink)
        price(f"{amount:.2f}", y, label)
        y += lh
    if post: img = post(img, pos) or img
    finish(img, name, rotate=rotate, bg=(88, 70, 52))

# ---------------------------------------------------------------- controls (expect NO flags)
GROCERY = [("ORG BANANAS", 1, 2.37, 2.37), ("WHL MILK 2L", 1, 5.49, 5.49), ("SOURDOUGH LOAF", 1, 6.25, 6.25),
           ("CHKN THIGH BNLS", 1, 14.82, 14.82), ("EGGS LRG DZ", 2, 4.99, 9.98), ("AVOCADO BAG", 1, 7.99, 7.99)]
printed("c01_printed_clean.png", "GREENLEAF MARKET", GROCERY,
        [("SUBTOTAL", 46.90), ("GST 5%", 0.00), ("TOTAL", 46.90)], 1)

DINNER = [("PAD THAI CHKN", 1, 18.50, 18.50), ("GREEN CURRY", 1, 19.00, 19.00), ("SPRING ROLLS", 2, 7.50, 15.00),
          ("THAI ICED TEA", 3, 5.25, 15.75), ("MANGO STICKY RICE", 1, 9.50, 9.50)]
printed("c02_printed_blurry_tilted.png", "BAAN THAI KITCHEN", DINNER,
        [("SUBTOTAL", 77.75), ("GST", 3.89), ("TOTAL", 81.64)], 2, rotate=4.5, blur=1.15, color=(70, 70, 78))

CAFE = [("Latte", 2, 5.50, 11.00), ("Flat white", 1, 5.25, 5.25), ("Almond croissant", 1, 4.75, 4.75),
        ("Avocado toast", 1, 13.50, 13.50), ("Banana bread", 1, 4.25, 4.25)]
handwritten("c03_handwritten_neat.png", "Corner Cafe", CAFE, [("Total", 38.75)], 3)

printed("c04_printed_cryptic_names.png", "PRICEMART #0412",
        [("KS BATH TISS 30R", 1, 24.99, 24.99), ("CHKN TKA MSL FZ", 1, 15.49, 15.49), ("ORG BLUBRY 510G", 1, 8.99, 8.99),
         ("GRK YGRT PLN 1.75", 2, 9.79, 19.58), ("TPD 2%MLK 4L", 1, 6.35, 6.35), ("MXD NTS UNSLT 1.1", 1, 21.99, 21.99)],
        [("SUBTOTAL", 97.39), ("TAX", 1.25), ("TOTAL", 98.64)], 4)

BBQ = [("Brisket plate", 1, 24.00, 24.00), ("Pulled pork sandwich", 2, 16.50, 33.00), ("Mac + cheese", 1, 7.00, 7.00),
       ("Cornbread", 3, 3.50, 10.50), ("Sweet tea", 2, 4.00, 8.00)]
handwritten("c05_handwritten_messy_names.png", "Smokey Joe's BBQ", BBQ, [("Subtotal", 82.50), ("Tax", 4.13), ("Total", 86.63)],
            5, hand=HAND_MESSY, size=44, jitter=4, rotate=-2.5)

# A smudged price that the printed subtotal pins down: 12.50 + 9.00 + X + 6.75 = 47.25 -> X = 19.00
def smudge_one_digit(i, digit_from_right):
    def post(img, pos):
        x0, y0, x1, y1 = pos[("price", i)]
        cw = (x1 - x0) / 5  # "19.00" is 5 monospace chars
        bx1 = x1 - cw * digit_from_right
        blot(img, (int(bx1 - cw) - 1, y0 - 2, int(bx1) + 1, y1 + 2), 99, color=(60, 50, 44))
    return post
LUNCH = [("CLUB SANDWICH", 1, 12.50, 12.50), ("TOMATO SOUP", 1, 9.00, 9.00), ("STEAK FRITES", 1, 19.00, 19.00), ("LEMONADE", 1, 6.75, 6.75)]
printed("c06_smudge_resolved_by_subtotal.png", "HARBOUR BISTRO", LUNCH,
        [("SUBTOTAL", 47.25), ("GST", 2.36), ("TOTAL", 49.61)], 6, post=smudge_one_digit(2, 3))

# ---------------------------------------------------------------- genuinely unclear (expect a flag)
# Stain over a whole price, and the receipt is torn off before any totals.
def stain_price(i, seed=7):
    def post(img, pos):
        x0, y0, x1, y1 = pos[("price", i)]
        blot(img, (x0 - 14, y0 - 6, x1 + 10, y1 + 8), seed)
    return post
printed("u01_stain_no_totals.png", "NOODLE HOUSE 88",
        [("BEEF NOODLE SOUP", 1, 16.50, 16.50), ("DAN DAN NOODLES", 1, 15.00, 15.00), ("PORK DUMPLINGS", 1, 11.75, 11.75),
         ("CUCUMBER SALAD", 1, 7.50, 7.50), ("JASMINE TEA", 1, 4.00, 4.00)],
        [], 7, footer=False, post=stain_price(2))

# Handwritten price with one digit written over another (9 on 0), no totals on the slip.
handwritten("u02_overwritten_digit_no_total.png", "Mama Rosa's", 
            [("Margherita", 1, 17.00, 17.00), ("Lasagna", 1, 19.50, 19.50), ("Caesar salad", 1, 12.00, 12.00), ("Tiramisu", 1, 9.00, 9.00)],
            [], 8, overwrite={1: (1, "0")})

# Right edge torn away: two prices lose their cents, no totals visible.
def tear_right(img, pos):
    w, h = img.size
    cut = pos[("price", 1)][0] + 44
    d = ImageDraw.Draw(img)
    y0, y1 = pos[("price", 1)][1] - 8, pos[("price", 2)][3] + 10
    rnd = random.Random(11)
    pts = [(w, y0)] + [(cut + rnd.randint(-9, 9), y) for y in range(y0, y1, 9)] + [(w, y1)]
    d.polygon(pts, fill=(70, 62, 55))
printed("u03_torn_edge.png", "SUNRISE DINER",
        [("PANCAKE STACK", 1, 13.25, 13.25), ("EGGS BENEDICT", 1, 17.75, 17.75), ("BREAKFAST BURRITO", 1, 15.40, 15.40), ("DRIP COFFEE", 2, 3.50, 7.00)],
        [], 9, footer=False, post=tear_right)

# Handwritten quantity half covered by a blot; only line totals shown, so 1-or-7 can't be worked out.
def blot_qty(i):
    def post(img, pos):
        x0, y0, x1, y1 = pos[("qty", i)]
        blot(img, (x0 - 6, y0 - 2, x1 + 6, y0 + (y1 - y0) * 0.62), 13, color=(20, 26, 70))
    return post
handwritten("u04_quantity_blotted.png", "Taqueria Luz",
            [("Carne asada taco", 4, 5.00, 20.00), ("Al pastor taco", 7, 5.00, 35.00), ("Horchata", 2, 4.50, 9.00), ("Guac + chips", 1, 11.00, 11.00)],
            [], 10, post=blot_qty(1), hand=HAND_NEAT)

# Thermal print faded to almost nothing on one line.
def fade_line(i):
    def post(img, pos):
        x0, y0, x1, y1 = pos[("price", i)]
        box = (20, y0 - 6, img.width - 20, y1 + 6)
        region = img.crop(box)
        white = Image.new("RGB", region.size, (250, 248, 242))
        img.paste(Image.blend(region, white, 0.965), box)
    return post
printed("u05_faded_line.png", "CITY HARDWARE",
        [("WOOD SCREWS #8", 1, 6.49, 6.49), ("PAINT ROLLER KIT", 1, 18.99, 18.99), ("LED BULB 4PK", 1, 13.97, 13.97), ("DUCT TAPE", 1, 8.29, 8.29)],
        [], 12, footer=False, post=fade_line(2))

# Description scribbled out, price clear, totals present: price must still come through.
def scribble_desc(i):
    def post(img, pos):
        x0, y0, x1, y1 = pos[("desc", i)]
        d = ImageDraw.Draw(img); rnd = random.Random(21)
        for _ in range(60):
            d.line((rnd.randint(x0 - 4, x1), rnd.randint(y0 - 4, y1 + 6), rnd.randint(x0, x1 + 4), rnd.randint(y0 - 4, y1 + 6)), fill=(24, 30, 90), width=4)
    return post
handwritten("u06_description_scribbled.png", "Night Market Stall",
            [("Lamb skewers", 1, 14.00, 14.00), ("Stinky tofu", 1, 8.50, 8.50), ("Bubble tea", 1, 6.50, 6.50), ("Scallion pancake", 1, 7.00, 7.00)],
            [("Total", 36.00)], 14, post=scribble_desc(1))

# ---------------------------------------------------------------- second batch: harder controls
# Handwriting with NO totals at all. Nothing to cross-check, but every digit is plain: no flags.
handwritten("c07_handwritten_no_totals.png", "Pho Saigon",
            [("Pho tai", 2, 16.00, 32.00), ("Banh mi", 1, 11.50, 11.50), ("Summer rolls", 1, 8.75, 8.75), ("Viet coffee", 3, 6.00, 18.00)],
            [], 31, hand=HAND_SCRIPT, size=34, jitter=4, rotate=1.5)

# Same overwritten digit as u02, but this slip has a total, which settles it as 19.50.
handwritten("c08_overwritten_digit_with_total.png", "Mama Rosa's",
            [("Margherita", 1, 17.00, 17.00), ("Lasagna", 1, 19.50, 19.50), ("Caesar salad", 1, 12.00, 12.00), ("Tiramisu", 1, 9.00, 9.00)],
            [("Total", 57.50)], 8, overwrite={1: (1, "0")})

# Whole receipt evenly faded and creased, but still legible.
def fade_all_and_crease(img, pos):
    white = Image.new("RGB", img.size, (250, 248, 242))
    img = Image.blend(img, white, 0.62)
    d = ImageDraw.Draw(img)
    for y in (int(img.height * 0.36), int(img.height * 0.71)):
        d.line((0, y, img.width, y + 5), fill=(214, 210, 200), width=3)
    d.line((int(img.width * 0.55), 0, int(img.width * 0.52), img.height), fill=(220, 216, 206), width=2)
    return img
printed("c09_faded_creased_legible.png", "CORNER PHARMACY",
        [("TOOTHPASTE 2PK", 1, 7.49, 7.49), ("IBUPROFEN 200MG", 1, 11.99, 11.99), ("SHAMPOO 400ML", 1, 9.79, 9.79),
         ("BANDAGES ASST", 2, 4.29, 8.58), ("VITAMIN D 1000IU", 1, 13.49, 13.49)],
        [("SUBTOTAL", 51.34), ("GST", 2.57), ("TOTAL", 53.91)], 33, post=fade_all_and_crease, rotate=-3.0, blur=0.6)

# Restaurant bill with a discount line and a handwritten tip + total in pen on the printed slip.
def pen_tip(img, pos):
    d = ImageDraw.Draw(img); f = font(HAND_MESSY, 46); ink = (20, 30, 120)
    y = pos[("total", "TOTAL")][3] + 26
    fm = font(MONO, 24)
    d.text((30, y + 12), "TIP", font=fm, fill=(35, 35, 40)); d.line((330, y + 46, img.width - 30, y + 46), fill=(35, 35, 40), width=2)
    d.text((430, y - 8), "12.00", font=f, fill=ink)
    d.text((30, y + 76), "TOTAL", font=fm, fill=(35, 35, 40)); d.line((330, y + 110, img.width - 30, y + 110), fill=(35, 35, 40), width=2)
    d.text((424, y + 54), "79.41", font=f, fill=ink)
printed("c10_discount_and_pen_tip.png", "THE COPPER POT",
        [("RIBEYE 10OZ", 1, 38.00, 38.00), ("TRUFFLE FRIES", 1, 11.00, 11.00), ("HOUSE RED GLS", 2, 9.50, 19.00), ("HAPPY HR -20% WINE", 1, -3.80, -3.80)],
        [("SUBTOTAL", 64.20), ("GST", 3.21), ("TOTAL", 67.41)], 34, post=pen_tip, footer=False, extra_h=150)

# Japanese convenience-store receipt, whole yen, no decimals.
def jp_receipt():
    jf, jb = font(F + "msgothic.ttc", 26), font(F + "msgothic.ttc", 36)
    rows = [("おにぎり 鮭", 168), ("サンドイッチ", 398), ("緑茶 500ml", 151), ("からあげ棒", 220), ("アイスコーヒー", 180)]
    w, lh = 600, 42
    img = paper(w, 620, 35); d = ImageDraw.Draw(img); c = (35, 35, 40)
    d.text(((w - d.textlength("ファミリーストア 渋谷店", font=jb)) / 2, 30), "ファミリーストア 渋谷店", font=jb, fill=c)
    d.text((30, 96), "2026年09月14日 18:42", font=jf, fill=c)
    y = 150
    for name, yen in rows:
        d.text((30, y), name, font=jf, fill=c); s = f"¥{yen}"; d.text((w - 30 - d.textlength(s, font=jf), y), s, font=jf, fill=c); y += lh
    y += 14
    for label, yen in (("小計", 1117), ("(内消費税 8%", 82), ("合計", 1117), ("お預り", 2000), ("お釣り", 883)):
        d.text((30, y), label, font=jf, fill=c); s = f"¥{yen}" + (")" if label.startswith("(") else ""); d.text((w - 30 - d.textlength(s, font=jf), y), s, font=jf, fill=c); y += lh
    finish(img, "c11_japanese_yen.png", rotate=2.0)
jp_receipt()

# ---------------------------------------------------------------- second batch: unclear
# Smudge on an item price AND on the subtotal/total, so the arithmetic can't rescue it.
def smudge_item_and_totals(img, pos):
    for key, seed in ((("price", 1), 41), (("total", "SUBTOTAL"), 42), (("total", "TOTAL"), 43)):
        x0, y0, x1, y1 = pos[key]
        d = ImageDraw.Draw(img)
        d.rounded_rectangle((x0 - 8, y0 + 1, x1 - 26, y1 - 1), radius=9, fill=(60, 50, 44))
printed("u07_smudge_item_and_totals.png", "HARBOUR BISTRO",
        [("CLUB SANDWICH", 1, 12.50, 12.50), ("FISH TACOS", 1, 17.25, 17.25), ("STEAK FRITES", 1, 19.00, 19.00), ("LEMONADE", 1, 6.75, 6.75)],
        [("SUBTOTAL", 55.50), ("TOTAL", 58.28)], 36, post=smudge_item_and_totals)
