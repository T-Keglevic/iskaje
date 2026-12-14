"""Sastavlja podatke tražilice (data/<knjiga>.js) iz OCR rezultata i metapodataka.

upotreba:
  python alati/sastavi_knjige.py [mapa_s_ocr_rezultatima] [id ...]

  alati/ocr_rezultati.zip                 izlaz skripte ocr_stranice.py (<dir>/*.tsv i *.size.json) za knjige
                                          s "ocr": {"vrsta": "tsv"}; umjesto zipa može se zadati mapa
                                          s istim sadržajem (prvi argument)
  alati/knjige.json                       popis knjiga: naslov, autor, citat, boja ...
  alati/metapodaci/<dir>.json             po snimci: broj stranice u knjizi (p), poveznica na NSK (url), napomena
  alati/ocr_kronika/page_lines.json       retci Kronike (OCR v2), za knjigu s "ocr": {"vrsta": "linije"}

Piše data/<dir>.js (učitava ga index.html) i tekst/<dir>.txt (cijeli OCR tekst za preuzimanje).
Bez argumenata [id ...] sastavlja sve knjige.

Koordinate su cijeli brojevi u desettisućinkama širine/visine snimke (0-10000), pa vrijede za snimku
bilo koje razlučivosti. Redak: [x, y, š, v, "tekst", [x1, š1, x2, š2, ...]] - zadnji niz su okviri
riječi (samo x i širina; riječi su u tekstu odvojene jednim razmakom, istim redom).
"""
import io, json, os, re, sys, zipfile
from collections import OrderedDict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ALATI = os.path.join(ROOT, "alati")

JUNK = re.compile(r"^[|=_~*`'^\\/<>{}\[\]¦°•·.,:;\"]+$")


def q(v):
    return int(round(v * 10000))


def useful(t):
    letters = sum(c.isalpha() for c in t)
    if letters < 3 or letters / max(len(t), 1) < 0.45:
        return False
    # nizovi ===== ili ----- pročitani kao slova daju jednu predugu "riječ"
    return max((len(w) for w in re.findall(r"\w+", t)), default=0) < 24


# ---------- Kronika: zaglavlja novina (naslov, broj, datum) ----------
YEAR = re.compile(r"\b1[89][0-9oO][0-9oO]\b")
MONTH = re.compile(r"(sie|sije|vel|ožu|ozu|trav|svib|lip|srp|kolov|ruj|listop|stud|prosin)\w*", re.I)
MASTHEAD = re.compile(r"\b(Br|Broj|Broi)\b.*\b(God|Godina|Godište)\b", re.I)
DATELINE = re.compile(r"^[-–=\s]*(U|Iz)\s+\w+,?\s+(dne\s+)?\d", re.I)


def is_header(t):
    if not YEAR.search(t):
        return False
    return bool(MASTHEAD.search(t)) or (bool(DATELINE.search(t)) and bool(MONTH.search(t)))


def is_title(t):
    letters = [c for c in t if c.isalpha()]
    return len(letters) >= 6 and sum(c.isupper() for c in letters) / len(letters) > 0.8


def clean_line_text(t):
    t = re.sub(r"^[\s|=_~*'`.,:;]+", "", t)
    t = re.sub(r"[\s|=_~*`]+$", "", t)
    return re.sub(r"\s+", " ", t).strip()


# ---------- ulaz: Tesseract TSV s okvirima riječi ----------
def strip_edges(ws):
    """Makne šum s ruba retka: kratke "riječi" (i, d, 4, !) koje OCR pročita u sjeni hrpta, na rubu
    stranice ili na ukrasnom inicijalu. Uklanja se početni (i završni) niz kratkih riječi ako je od
    ostatka retka odvojen velikim razmakom ili ako je pročitan s niskom pouzdanošću.
    Godine na margini (3210 kod Vitezovića) ostaju."""
    hs = sorted(w[3] for w in ws if len(w[5]) >= 3) or sorted(w[3] for w in ws)
    mh = hs[len(hs) // 2]

    def short(w):
        t = re.sub(r"\W", "", w[5])
        return len(t) <= 3 and not re.fullmatch(r"\d{3,4}", t)

    def cut(ws):
        k = 0
        while k < len(ws) - 1 and short(ws[k]):
            k += 1
        for j in range(k, 0, -1):          # najdulji početni niz koji je šum
            gap = ws[j][0] - (ws[j - 1][0] + ws[j - 1][2])
            conf = sum(w[4] for w in ws[:j]) / j
            if gap > 2.5 * mh or conf < 50:
                return ws[j:]
        return ws

    ws = cut(ws)
    # zrcalno za kraj retka
    rev = [(-(w[0] + w[2]), w[1], w[2], w[3], w[4], w[5]) for w in reversed(ws)]
    rev = cut(rev)
    keep = len(rev)
    return ws[:keep]


class OcrSource:
    """Rezultati OCR-a iz mape ili iz zip arhive (<dir>/<ime>.tsv, <dir>/<ime>.size.json)."""
    def __init__(self, path):
        self.path = path
        self.zip = zipfile.ZipFile(path) if os.path.isfile(path) else None
        self.names = set(self.zip.namelist()) if self.zip else None

    def has(self, rel):
        return rel in self.names if self.zip else os.path.exists(os.path.join(self.path, rel))

    def text(self, rel):
        if self.zip:
            return self.zip.read(rel).decode("utf-8")
        return open(os.path.join(self.path, rel), encoding="utf-8").read()


def lines_from_tsv(tsv_text, W, H):
    words = OrderedDict()
    f = io.StringIO(tsv_text)
    next(f)
    for row in f:
        c = row.rstrip("\n").split("\t")
        if len(c) < 12 or c[0] != "5":
            continue
        text, conf = c[11].strip(), float(c[10])
        if not text or conf < 0 or JUNK.match(text):
            continue
        key = (int(c[2]), int(c[3]), int(c[4]))
        words.setdefault(key, []).append((int(c[6]), int(c[7]), int(c[8]), int(c[9]), conf, text))
    out, extra = [], []
    for key, ws in words.items():
        ws = strip_edges(ws)
        text = " ".join(w[5] for w in ws)
        conf = sum(w[4] for w in ws) / len(ws)
        letters = [len(re.sub(r"[\W\d_]", "", w[5])) for w in ws]
        share = sum(n >= 3 for n in letters) / len(ws)          # udio "pravih" riječi
        # šum s ilustracija i rubova: niska pouzdanost i uglavnom komadići od 1-2 slova
        if not useful(text) or conf < 40 or (conf < 60 and share < 0.5) or (max(letters) < 4 and conf < 85):
            continue
        x0 = min(w[0] for w in ws); y0 = min(w[1] for w in ws)
        x1 = max(w[0] + w[2] for w in ws); y1 = max(w[1] + w[3] for w in ws)
        boxes = []
        for w in ws:
            boxes += [q(w[0] / W), max(1, q(w[2] / W))]
        line = [q(x0 / W), q(y0 / H), q((x1 - x0) / W), q((y1 - y0) / H), text, boxes]
        (extra if key[2] >= 100 else out).append(line)
    # retci dopunjeni naknadno (ocr_stranice.py, korak 5) idu na svoje mjesto po visini na stranici
    for line in extra:
        cy = line[1] + line[3] / 2
        pos = next((i for i, l in enumerate(out) if l[1] + l[3] / 2 > cy), len(out))
        out.insert(pos, line)
    return out


def build(book, ocr):
    meta = json.load(open(os.path.join(ALATI, "metapodaci", book["dir"] + ".json"), encoding="utf-8"))
    files = sorted(meta)
    src = book["ocr"]
    if src["vrsta"] == "linije":
        page_lines = json.load(open(os.path.join(ALATI, src["datoteka"]), encoding="utf-8"))
    pages = []
    for n, f in enumerate(files, 1):
        m = meta[f]
        stem = os.path.splitext(f)[0]
        rel = book["dir"] + "/" + stem
        if src["vrsta"] == "tsv" and not ocr.has(rel + ".tsv"):
            print(f"  upozorenje: nema OCR-a za {book['dir']}/{f}, stranica ostaje prazna")
            W, H, lines = 1000, 1500, []
        elif src["vrsta"] == "tsv":
            sz = json.loads(ocr.text(rel + ".size.json"))
            W, H = sz["w"], sz["h"]
            lines = lines_from_tsv(ocr.text(rel + ".tsv"), W, H)
        else:
            W, H = m["w"], m["h"]
            lines = []
            for x, y, bw, bh, t in page_lines.get(f, []):
                t = clean_line_text(t)
                if useful(t):
                    lines.append([q(x), q(y), q(bw), q(bh), t])
        pg = {"f": f, "n": n, "p": m.get("p"), "w": W, "h": H, "l": lines}
        if m.get("url"):
            pg["u"] = m["url"]
        if m.get("note"):
            pg["note"] = m["note"]
        if book.get("zaglavlja"):
            hd = []
            for j, l in enumerate(lines):
                if is_header(l[4]):
                    title = [lines[k][4] for k in range(max(0, j - 3), j) if is_title(lines[k][4])]
                    hd.append([j, " · ".join(title[-2:] + [l[4]])])
            if hd:
                pg["hd"] = hd
        pages.append(pg)

    nums = sorted({int(p["p"]) for p in pages if p["p"] and str(p["p"]).isdigit()})
    missing = [k for k in range(nums[0], nums[-1] + 1) if k not in nums] if book.get("zaglavlja") else []
    data = {k: book[k] for k in ("id", "dir", "naslov", "kratko", "autor", "prezime", "godina", "opis",
                                 "staro", "boja", "izvor", "citat") if k in book}
    data["ocr"] = src.get("opis", "Tesseract 5 (hrv+Latin, tessdata_best), skenovi izravnani i povećani 2×; prosinac 2026.")
    data["nedostaju"] = missing
    data["st"] = pages

    os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
    out = os.path.join(ROOT, "data", book["dir"] + ".js")
    with open(out, "w", encoding="utf-8") as fh:
        fh.write("/* Generirano: alati/sastavi_knjige.py - ne mijenjati ručno */\n"
                 "(window.ISKAJE_KNJIGE = window.ISKAJE_KNJIGE || []).push(")
        json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write(");\n")

    os.makedirs(os.path.join(ROOT, "tekst"), exist_ok=True)
    with open(os.path.join(ROOT, "tekst", book["dir"] + ".txt"), "w", encoding="utf-8") as fh:
        fh.write(f"{book['autor']}: {book['naslov']} ({book['godina']})\n")
        fh.write(f"OCR: {data['ocr']} Tekst nije ručno ispravljen.\n")
        for p in pages:
            label = f"str. {p['p']}" if p["p"] else "bez broja stranice"
            fh.write(f"\n===== snimka {p['n']} ({p['f']}) · {label} =====\n")
            fh.write("\n".join(l[4] for l in p["l"]) + "\n")

    n_lines = sum(len(p["l"]) for p in pages)
    n_words = sum(len(l[4].split()) for p in pages for l in p["l"])
    print(f"{book['id']}: {len(pages)} snimaka, {n_lines} redaka, {n_words} riječi"
          f"{', nedostaju str. ' + str(missing) if missing else ''} -> {out} ({os.path.getsize(out) // 1024} KB)")


if __name__ == "__main__":
    args = sys.argv[1:]
    ocr_path = os.path.join(ALATI, "ocr_rezultati.zip")
    if args and (os.path.isdir(args[0]) or args[0].endswith(".zip")):
        ocr_path = args.pop(0)
    ocr = OcrSource(ocr_path)
    only = set(args)
    for b in json.load(open(os.path.join(ALATI, "knjige.json"), encoding="utf-8")):
        if not only or b["id"] in only:
            build(b, ocr)
