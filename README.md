# Iskaje: pretraga starih zagorskih knjiga

Jedna tražilica za OCR tekst četiriju knjiga o Krapini i Zagorju:

| Knjiga | Godina | Snimke | Izvor snimaka |
|---|---|---|---|
| Pavao Ritter Vitezović: *Kronika aliti szpomen vsega szvieta vikov* | 1696 | 240 | Digitalne zbirke NSK |
| Julije Janković: *Pabirci po povjesti Županije varaždinske* | 1898 | 222 | Digitalne zbirke NSK |
| Stjepan Ortner: *Povjest gradine i trgovišta Krapine* | 1899 | 212 | Digitalne zbirke NSK |
| A. Kozina: *Zbornik dokumenata: Kronika kotara Krapina, sv. 1* | 1960 | 492 | vlastite fotografije (2016) |

Nastala spajanjem dvaju projekata: `kr_vol1` (Kronika kotara Krapina) i `pretraga kajkavskih` (tri knjige iz NSK).

## Što stranica radi

- **Pretraga svih knjiga odjednom**, s policom knjiga na kojoj se svaka knjiga uključuje ili isključuje, a na hrptu piše broj stranica s pogotkom.
- **Četiri razine preciznosti**: *Točno*, *Oblici i pravopis* (padeži, kvačice, stari pravopis: viestnik/vjesnik, družtvo/društvo, obćina/općina, dj/gj/đ; kod Vitezovića i sz = s, cs = č, sh = ž, ly = lj, ſ = s), *Tolerantno* (vjerojatne OCR greške) i *Slobodno* (slične riječi i pojam unutar spojenih riječi). Svaki pogodak je označen bojom prema vrsti podudaranja.
- **Upit**: `krap*` i `kr?pina` (zamjenski znakovi), `"Gajev dom"` (točan izraz), `Gaj Krapina` (sve riječi blizu, ili bilo gdje na stranici).
- **Kontekst**: uz pogodak se vidi 0, 1, 2 ili 4 retka prije i poslije; rezultati se mogu poredati po knjigama ili po kvaliteti pogotka.
- **Izvorna stranica**: snimka stranice s **označenom riječi** (okviri pojedinih riječi iz OCR-a), uz cijeli prepoznati tekst stranice. Klik na redak pokazuje ga na snimci i obrnuto; listanje (← →), povećanje, skok na broj stranice, skok s pogotka na pogodak.
- **Citiranje**: „Kopiraj citat” daje puni bibliografski navod sa stranicom (i brojem snimke u NSK); „Kopiraj ulomak” kopira označeni tekst (ili redak s pogotkom) u navodnicima, sa spojenim rastavljenim riječima, i s navodom izvora.
- **Poveznice**: adresa uvijek sadrži pretragu i otvorenu stranicu (npr. `#q=Keglevich&knjiga=jankovic&snimka=32`).
- Cijeli OCR tekst svake knjige može se preuzeti kao `.txt` (mapa `tekst/`).
- Radi i bez poslužitelja: dovoljno je dvaput kliknuti `index.html`.

## Objava na GitHub Pages

1. **Snimke.** Pokrenite `pripremi_slike.bat` (dvoklik). Kopira snimke iz `D:\Claude work\kr_vol1-main\...\images` i `D:\Claude work\pretraga kajkavskih\...` u `slike\`. Na kraju ispiše broj datoteka po knjizi (očekivano 492, 240, 222, 212). Snimke zauzimaju oko 510 MB, što je unutar ograničenja GitHub Pagesa (1 GB).
2. **Push:**
   ```
   cd "D:\Claude work\iskaje"
   git init -b main
   git add .
   git commit -m "Iskaje: objedinjena pretraga četiriju knjiga"
   git remote add origin https://github.com/T-Keglevic/iskaje.git
   git push -u origin main
   ```
   Zbog veličine snimaka prvi push traje nekoliko minuta.
3. Na GitHubu: **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`**. Stranica će biti na `https://t-keglevic.github.io/iskaje/`.

## Struktura

```
index.html          stranica
stil.css            izgled
aplikacija.js       sučelje (rezultati, polica, pregled stranice, citiranje, adresa)
pretraga.js         tražilica (razine, oblici riječi, stari pravopis, OCR greške, izrazi, blizina)
data/<knjiga>.js    tekst, retci i okviri riječi svake knjige (generirano)
tekst/<knjiga>.txt  cijeli OCR tekst za preuzimanje (generirano)
slike/<knjiga>/     snimke stranica (kopira ih pripremi_slike.bat)
alati/              OCR i sastavljanje podataka (vidi dolje)
```

## Kako su dobiveni podaci

### Obrada snimaka (OCR)

Isti postupak za sve knjige, prvo razvijen za fotografije Kronike i isproban na ručno prepisanim stranicama:

1. siva slika, **povećanje 2×** (Tesseract najbolje čita kad su slova visoka oko 30 px; na snimkama od 2000 px mala slova imaju 13 do 15 px),
2. **izravnavanje rasvjete**: pozadina procijenjena median filtrom (61 px) i podijeljena iz slike, pa nestaju žutilo papira, sjene pregiba i neravnomjerno svjetlo,
3. uklanjanje šuma (non-local means),
4. **Tesseract 5, LSTM modeli `tessdata_best`, jezici `hrv+Latin`, psm 4**, s izlazom u TSV obliku: za svaku riječ okvir u pikselima i pouzdanost. Kod Vitezovića samo `hrv` (u pilotu isti rezultat, dvostruko brže): `--jezik hrv`.

5. **dopuna propuštenih redaka**: redak koji je Tesseract pronašao, ali u njemu nije prepoznao nijednu riječ (najčešće ga „proguta” ukrasni inicijal ili slika), čita se još jednom kao zaseban blok teksta.

Iz TSV-a se slažu retci. Uz svaki redak spremaju se okviri riječi, pa se pogodak može označiti točno na riječi, ne samo na retku. Kod Kronike (strojopis, svi znakovi iste širine) položaj riječi računa se iz okvira retka.

Čišćenje nakon OCR-a:
- s rubova redaka miču se kratke „riječi” (i, d, 4, !) koje OCR pročita u sjeni hrpta, na rubu stranice ili na ukrasnom inicijalu; godine na margini kod Vitezovića (3210) ostaju u retku uz zapis kojem pripadaju,
- izbacuju se retci šuma s ilustracija i rubova (niska pouzdanost i uglavnom komadići od jednog ili dva slova),
- tekst se ne „ispravlja”; stari pravopis i tiskarske osobine ostaju kako jesu, a izjednačava ih tek tražilica.

### Usporedba s prijašnjim tekstom

Ručno prepisani isječci (`alati/provjera/`) uspoređeni su s tekstom iz projekta „pretraga kajkavskih” (udio riječi od 4+ slova iz prijepisa koje se nalaze u OCR tekstu):

| | Janković 1898, str. 30 | Vitezović 1696, str. 13 |
|---|---|---|
| prijašnji tekst | 96,9 % | 88 % |
| novi postupak | **100 %** | 86 % |

Kod Vitezovića je razlika jedna riječ; preostale greške su uglavnom spojene riječi zbog uskog razmaka u tisku (iRemus, matererojena), koje hvata razina *Slobodno*. Kronika je ostala na tekstu OCR v2 (oko 85 % točno prepoznatih riječi na provjerenim stranicama 90 i 390). Detalji: `alati/provjera/rezultati_pilota.md`.

### Ponovna izrada podataka

Potrebni su Python 3, `pip install opencv-python numpy` i Tesseract 5 s modelima `hrv.traineddata` i `script/Latin.traineddata` iz [tessdata_best](https://github.com/tesseract-ocr/tessdata_best).

```
python alati/ocr_stranice.py slike/ortner_krapina_1899 C:\tessdata ocr/ortner_krapina_1899
python alati/sastavi_knjige.py ocr ortner     # podaci iz mape ocr/ (samo Ortner)
python alati/sastavi_knjige.py                # sve knjige, iz alati/ocr_rezultati.zip
```

- `alati/knjige.json`: popis knjiga (naslov, autor, boja, citat, izvor).
- `alati/metapodaci/<knjiga>.json`: za svaku snimku broj stranice u knjizi, poveznica na NSK i napomene.
- `alati/ocr_rezultati.zip`: rezultati OCR-a (TSV s okvirima riječi i pouzdanošću za svaku riječ), da se podaci mogu ponovno složiti, npr. nakon promjene čišćenja, bez ponovnog OCR-a.
- `alati/ocr_kronika/page_lines.json`: retci Kronike (OCR v2).

### Dodavanje nove knjige

1. Snimke u `slike/<nova_knjiga>/`.
2. OCR: `python alati/ocr_stranice.py slike/<nova_knjiga> <tessdata> ocr/<nova_knjiga>` (traje oko 10 s po stranici; prekinuti posao nastavlja se ponovnim pokretanjem).
3. `alati/metapodaci/<nova_knjiga>.json`: `{"p001.jpg": {"p": "1", "url": "..."}, ...}` (broj stranice može biti `null`).
4. Zapis u `alati/knjige.json` (s `"ocr": {"vrsta": "tsv"}`; `"staro": true` za staro pravopisje).
5. `python alati/sastavi_knjige.py ocr <id>` i nova linija `<script src="data/<nova_knjiga>.js" defer></script>` u `index.html`.

## Napomene

- Tekst nije ručno ispravljen. Navode uvijek provjerite na snimci.
- Brojevi stranica su brojevi iz knjiga. U Kronici stranice 219, 269, 355 i 435 nisu snimljene; neke su snimljene dvaput.
- Brojevi stranica Vitezovićeve Kronike ispravljeni su prema otisnutim brojevima (u prijašnjem projektu bili su pogrešni od str. 35 nadalje). U samoj knjizi brojevi 127 i 128 otisnuti su dvaput; druga pojava označena je kao 127bis i 128bis.
- Snimke NSK su javno dobro (Nacionalna i sveučilišna knjižnica u Zagrebu, Digitalne zbirke).
