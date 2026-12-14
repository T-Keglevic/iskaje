"""OCR skenova/fotografija stranica: izravnaj osvjetljenje, povećaj, Tesseract, spremi okvire riječi.

upotreba:
  python ocr_stranice.py <mapa_sa_slikama> <tessdata> <izlazna_mapa> [--jezik hrv+Latin] [--psm 4]
                         [--povecanje 2.0] [--radnika 4] [--samo-dopuna]

Za svaku sliku zapisuje <ime>.tsv (okviri riječi u pikselima IZVORNE slike) i <ime>.size.json.
Već obrađene slike preskače, pa se prekinuti posao može samo ponovno pokrenuti.

Postupak (isproban na Kronici i na skenovima NSK, vidi README):
  1. siva slika, povećanje 2x (Tesseract najbolje čita kad su slova visoka ~30 px)
  2. pozadina = median blur 61 px -> dijeljenje s pozadinom (ravna rasvjeta, nema žutila ni sjena pregiba)
  3. uklanjanje šuma (fastNlMeans)
  4. Tesseract 5, LSTM modeli tessdata_best, hrv + Latin
  5. dopuna: redak koji je Tesseract našao, ali u njemu nije prepoznao nijednu riječ (najčešće uz ukrasni
     inicijal ili sliku, koje ga "progutaju"), čita se još jednom kao zaseban blok teksta (psm 6)

--samo-dopuna: ne radi OCR ispočetka, nego samo korak 5 na već postojećim .tsv datotekama.
"""
import argparse, json, os, subprocess, tempfile
from concurrent.futures import ProcessPoolExecutor
import cv2


def preprocess(path, scale):
    gray = cv2.imread(path, cv2.IMREAD_GRAYSCALE)
    g = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC) if scale != 1 else gray
    bg = cv2.medianBlur(g, 61)
    flat = cv2.divide(g, bg, scale=255)
    return cv2.fastNlMeansDenoising(flat, None, 10, 7, 21), gray.shape


def tesseract_tsv(img, a, psm, td, name):
    tmp = os.path.join(td, name + ".png")
    cv2.imwrite(tmp, img)
    env = dict(os.environ, TESSDATA_PREFIX=a.tessdata, OMP_THREAD_LIMIT="1")
    base = os.path.join(td, name)
    subprocess.run(["tesseract", tmp, base, "-l", a.jezik, "--psm", str(psm),
                    "-c", "preserve_interword_spaces=0", "tsv"], capture_output=True, env=env, check=True)
    return open(base + ".tsv", encoding="utf-8").read().splitlines()


def empty_line(c, worded, a, W):
    if len(c) < 12 or c[0] != "4" or tuple(c[2:5]) in worded:
        return False
    w, h = int(c[8]), int(c[9])
    return w >= 0.4 * W * a.povecanje and 15 * a.povecanje < h < 90 * a.povecanje


def has_empty_lines(rows, a, W):
    cells = [r.split("\t") for r in rows[1:]]
    worded = {tuple(c[2:5]) for c in cells if len(c) >= 12 and c[0] == "5" and c[11].strip()}
    return any(empty_line(c, worded, a, W) for c in cells)


def fill_empty_lines(img, rows, a, td, W):
    """rows: TSV retci u koordinatama povećane slike. Vraća nove retke i broj dopunjenih redaka.
    Prazan redak (okvir bez ijedne riječi) čita se ponovno kao blok teksta (psm 6); od pročitanih
    redaka dodaju se samo oni koji se ne preklapaju s već pročitanim retcima."""
    cells = [r.split("\t") for r in rows]
    worded = {}
    for c in cells[1:]:
        if len(c) >= 12 and c[0] == "5" and c[11].strip():
            worded.setdefault(tuple(c[2:5]), []).append([int(v) for v in c[6:10]])
    boxes = []
    for ws in worded.values():
        x0 = min(b[0] for b in ws); y0 = min(b[1] for b in ws)
        boxes.append((x0, y0, max(b[0] + b[2] for b in ws), max(b[1] + b[3] for b in ws)))

    def overlaps(x0, cy, x1):
        # isti redak kao već pročitani: sredina novog retka pada u njegov okvir, a vodoravno se preklapaju
        return any(by0 <= cy <= by1 and min(x1, bx1) > max(x0, bx0) for bx0, by0, bx1, by1 in boxes)

    out, filled = [rows[0]], 0
    for r, c in zip(rows[1:], cells[1:]):
        out.append(r)
        if not empty_line(c, worded, a, W):
            continue
        x, y, w, h = (int(v) for v in c[6:10])
        pad = int(6 * a.povecanje)
        y0, y1 = max(0, y - pad), min(img.shape[0], y + h + pad)
        x0, x1 = max(0, x - pad), min(img.shape[1], x + w + pad)
        sub = [sr.split("\t") for sr in tesseract_tsv(img[y0:y1, x0:x1], a, 6, td, "dop")[1:]]
        lines = {}
        for s in sub:
            if len(s) >= 12 and s[0] == "5" and s[11].strip():
                s[6] = str(int(s[6]) + x0); s[7] = str(int(s[7]) + y0)
                lines.setdefault(tuple(s[2:5]), []).append(s)
        k = 0
        for ws in lines.values():
            bx = [[int(v) for v in s[6:10]] for s in ws]
            lx0 = min(b[0] for b in bx); ly0 = min(b[1] for b in bx)
            lx1 = max(b[0] + b[2] for b in bx); ly1 = max(b[1] + b[3] for b in bx)
            cy = sorted(b[1] + b[3] / 2 for b in bx)[len(bx) // 2]     # medijan, ne smetaju visoke mrlje
            if overlaps(lx0, cy, lx1):
                continue
            k += 1
            for n, s in enumerate(ws, 1):
                s[2], s[3], s[4], s[5] = c[2], c[3], str(int(c[4]) * 100 + k), str(n)
                out.append("\t".join(s))
            boxes.append((lx0, ly0, lx1, ly1))
        filled += k
    return out, filled


def rescale(rows, scale):
    out = [rows[0]]
    for r in rows[1:]:
        c = r.split("\t")
        if len(c) >= 12:
            for i in (6, 7, 8, 9):
                c[i] = str(int(round(int(c[i]) / scale)))
        out.append("\t".join(c))
    return out


def run(job):
    path, a = job
    stem = os.path.splitext(os.path.basename(path))[0]
    tsv_path = os.path.join(a.izlaz, stem + ".tsv")
    done = os.path.exists(tsv_path)
    if done and not a.samo_dopuna:
        return stem, "preskočeno"
    if a.samo_dopuna and not done:
        return stem, "nema OCR-a"
    if a.samo_dopuna:
        # postojeći TSV je u koordinatama izvorne slike: vrati ga na povećanu sliku
        rows = rescale(open(tsv_path, encoding="utf-8").read().splitlines(), 1 / a.povecanje)
        sz = json.load(open(os.path.join(a.izlaz, stem + ".size.json")))
        if not has_empty_lines(rows, a, sz["w"]):
            return stem, "bez promjene"
    with tempfile.TemporaryDirectory() as td:
        img, (h, w) = preprocess(path, a.povecanje)
        if not a.samo_dopuna:
            rows = tesseract_tsv(img, a, a.psm, td, "o")
        rows, filled = fill_empty_lines(img, rows, a, td, w)
    if a.samo_dopuna and not filled:
        return stem, "bez promjene"
    with open(tsv_path, "w", encoding="utf-8") as f:
        f.write("\n".join(rescale(rows, a.povecanje)) + "\n")
    json.dump({"w": w, "h": h}, open(os.path.join(a.izlaz, stem + ".size.json"), "w"))
    return stem, "ok" + (f", dopunjeno redaka: {filled}" if filled else "")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("slike"); p.add_argument("tessdata"); p.add_argument("izlaz")
    p.add_argument("--jezik", default="hrv+Latin")
    p.add_argument("--psm", type=int, default=4)
    p.add_argument("--povecanje", type=float, default=2.0)
    p.add_argument("--radnika", type=int, default=os.cpu_count())
    p.add_argument("--samo-dopuna", action="store_true")
    a = p.parse_args()
    os.makedirs(a.izlaz, exist_ok=True)
    files = sorted(f for f in os.listdir(a.slike) if f.lower().endswith((".jpg", ".jpeg", ".png", ".tif", ".tiff")))
    jobs = [(os.path.join(a.slike, f), a) for f in files]
    with ProcessPoolExecutor(a.radnika) as ex:
        for n, (stem, st) in enumerate(ex.map(run, jobs), 1):
            print(f"{n}/{len(jobs)} {stem} {st}", flush=True)
