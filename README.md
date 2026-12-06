# Print 3D · Control

Panou de administrare pentru afacerea de printare 3D (o imprimantă **Bambu Lab A1**).
Comenzi, coadă de printare cu estimări automate, clienți, încasări, statistici și export CSV.
Totul în română, cu sume în RON, instalabil pe telefon ca aplicație (PWA).

**Tehnologii (toate gratuite):** React + Vite + TypeScript + Tailwind CSS · Supabase (bază de date, autentificare, stocare poze) · Recharts · Cloudflare Pages sau Netlify (hosting).

---

## Cuprins

1. [Ce îți trebuie](#1-ce-îți-trebuie)
2. [Creează contul și proiectul Supabase](#2-creează-contul-și-proiectul-supabase)
3. [Rulează migrațiile SQL (creează baza de date)](#3-rulează-migrațiile-sql)
4. [Creează userul admin](#4-creează-userul-admin)
5. [(Opțional) Încarcă datele de test](#5-opțional-încarcă-datele-de-test)
6. [Pornește aplicația pe calculator](#6-pornește-aplicația-pe-calculator)
7. [Publică aplicația pe internet](#7-publică-aplicația-pe-internet)
8. [Instalează aplicația pe telefon](#8-instalează-aplicația-pe-telefon)
9. [Cum se folosește](#9-cum-se-folosește)
10. [Întrebări frecvente și probleme](#10-întrebări-frecvente-și-probleme)
11. [Pentru dezvoltare](#11-pentru-dezvoltare)
12. [Imprimanta live (Bambu Lab)](#12-imprimanta-live-bambu-lab)
13. [Asistentul AI](#13-asistentul-ai)

---

## 1. Ce îți trebuie

- **Node.js 22** (versiunea „LTS”) — descarcă de pe <https://nodejs.org> și instalează cu opțiunile implicite.
  Verifică: deschide un terminal (pe Windows: *PowerShell*) și scrie `node -v`. Trebuie să apară `v22...` sau mai nou.
- Un cont **GitHub** (gratuit) — <https://github.com> — necesar pentru publicare.
- Un cont **Supabase** (gratuit) — <https://supabase.com>.
- Un cont **Cloudflare** *sau* **Netlify** (gratuit) — pentru publicare.

## 2. Creează contul și proiectul Supabase

1. Intră pe <https://supabase.com> → **Start your project** → autentifică-te (cel mai simplu: cu GitHub).
2. Apasă **New project**.
3. Completează:
   - **Name:** de ex. `print3d`
   - **Database Password:** apasă *Generate a password* și **salveaz-o** undeva sigur.
   - **Region:** `Central EU (Frankfurt)` — cel mai aproape de România.
4. Apasă **Create new project** și așteaptă 1–2 minute.

## 3. Rulează migrațiile SQL

Migrațiile creează tabelele (clienți, comenzi, încasări, setări, istoric), regulile de securitate și spațiul pentru poze.

1. În proiectul Supabase, din meniul din stânga, deschide **SQL Editor**.
2. Apasă **New query** (sau **+**).
3. Deschide pe calculator fișierul `supabase/migrations/0001_schema.sql`, copiază **tot** conținutul și lipește-l în editor.
4. Apasă **Run** (sau `Ctrl + Enter`). Trebuie să apară *Success. No rows returned*.
5. Repetă pașii 2–4 cu fișierul `supabase/migrations/0002_storage.sql`, apoi cu `supabase/migrations/0003_grants.sql`, apoi cu `supabase/migrations/0004_proiectare_stoc_catalog.sql`.

> **Ai deja aplicația instalată?** Rulează doar `0004_proiectare_stoc_catalog.sql` (o singură dată). Adaugă taxa de proiectare, comenzile cu mai multe culori, stocul de filament și catalogul. Până o rulezi, restul aplicației merge normal, iar paginile Catalog și Filament îți arată ce ai de făcut.

> **Automatizări cu imprimanta (scăderea filamentului după fiecare print):** rulează `0006_automatizari.sql` și `0007_notificari.sql` (vezi secțiunea 12, pasul 4). După fiecare print terminat pe Bambu, gramele reale se scad din stoc, iar comanda printului devine „Finalizată” singură. Se pornește / oprește din **Setări → Automatizări Bambu**.

> Migrațiile pot fi rulate de mai multe ori fără probleme.

## 4. Creează userul admin

Aplicația e doar pentru tine, deci contul se creează manual, din Supabase:

1. Meniul din stânga → **Authentication** → **Users** → **Add user** → **Create new user**.
2. Scrie emailul și o parolă puternică.
3. Bifează **Auto Confirm User** (altfel trebuie să confirmi emailul).
4. Apasă **Create user**.

**Foarte important — oprește înregistrările publice**, ca nimeni altcineva să nu-și poată face cont:

- **Authentication** → **Sign In / Providers** (în unele versiuni: *Providers* → *Email*) → dezactivează **Allow new users to sign up** → **Save**.

> Chiar dacă cineva ar reuși să-și facă un cont, regulile de securitate (Row Level Security) îl împiedică să vadă datele tale: fiecare utilizator vede doar rândurile lui.

### Login cu utilizator (ex. `admin`) în loc de email

Supabase se autentifică doar cu email, așa că aplicația transformă un nume de utilizator într-o adresă internă:
`admin` → `admin@putinaltfel3d.local`. Pe pagina de login poți scrie fie numele, fie un email complet.

Ca să intri cu `admin`, contul din Supabase trebuie să aibă adresa `admin@putinaltfel3d.local`.
Ai deja un cont cu date? **Schimbă-i adresa** (nu crea unul nou — comenzile și clienții sunt legați de cont).
În Supabase → **SQL Editor** (înlocuiește emailul vechi și parola):

```sql
update auth.users
set email = 'admin@putinaltfel3d.local',
    encrypted_password = extensions.crypt('ParolaTaNoua', extensions.gen_salt('bf')),
    updated_at = now()
where email = 'emailul-vechi@exemplu.ro';

update auth.identities
set identity_data = jsonb_set(identity_data, '{email}', '"admin@putinaltfel3d.local"')
where provider = 'email'
  and user_id = (select id from auth.users where email = 'admin@putinaltfel3d.local');
```

**Doar schimbarea parolei** (păstrezi adresa):

```sql
update auth.users
set encrypted_password = extensions.crypt('ParolaTaNoua', extensions.gen_salt('bf')), updated_at = now()
where email = 'admin@putinaltfel3d.local';
```

> Adresa `.local` nu primește emailuri, deci *Send password recovery* nu funcționează pentru ea — parola se schimbă cu interogarea de mai sus.

## 5. (Opțional) Încarcă datele de test

Ca să vezi aplicația „plină”: 5 clienți și 15 comenzi în toate statusurile, inclusiv una care ratează deadline-ul.

1. **SQL Editor** → **New query**.
2. Copiază conținutul fișierului `supabase/seed.sql` și apasă **Run**.

> ⚠️ Scriptul **șterge comenzile și clienții existenți** ai adminului înainte să adauge datele de test. Rulează-l doar la început.
> Datele sunt relative la ziua în care rulezi scriptul (deadline-urile se calculează de la „azi”).

Când vrei să pornești „de la zero”, rulează în SQL Editor:

```sql
delete from public.orders; delete from public.clients;
```

## 6. Pornește aplicația pe calculator

1. **Ia cheile Supabase:** în Supabase → **Project Settings** (rotița din stânga jos) → **API** (sau *Data API* / *API Keys*):
   - **Project URL** — arată ca `https://abcdefgh.supabase.co`
   - cheia **anon public** (în interfața nouă se numește **Publishable key**, începe cu `sb_publishable_`)

   > Nu folosi niciodată cheia **service_role** / **secret** în aplicație.

2. Deschide un terminal în folderul proiectului (în VS Code: *Terminal → New Terminal*).
3. Instalează dependențele (o singură dată):

   ```bash
   npm install
   ```

4. Creează fișierul cu chei: copiază `.env.example` și redenumește copia în `.env.local`. Pe Windows, în PowerShell:

   ```powershell
   Copy-Item .env.example .env.local
   ```

5. Deschide `.env.local` și completează:

   ```
   VITE_SUPABASE_URL=https://abcdefgh.supabase.co
   VITE_SUPABASE_ANON_KEY=cheia-ta-anon-sau-publishable
   ```

   > `.env.local` este în `.gitignore`, deci **nu ajunge niciodată pe GitHub**.

6. Pornește aplicația:

   ```bash
   npm run dev
   ```

7. Deschide în browser adresa afișată (de obicei <http://localhost:5173>) și autentifică-te cu userul admin.

## 7. Publică aplicația pe internet

### 7.1. Pune codul pe GitHub

1. Pe <https://github.com> → **New repository** → nume `print3d` → alege **Private** → **Create repository**.
2. În terminal, în folderul proiectului (înlocuiește `UTILIZATOR` cu numele tău de GitHub):

   ```bash
   git add .
   git commit -m "Prima versiune"
   git branch -M main
   git remote add origin https://github.com/UTILIZATOR/print3d.git
   git push -u origin main
   ```

   Verifică pe GitHub că fișierul `.env.local` **nu** apare în listă.

### 7.2. Varianta A — Cloudflare Pages (recomandat)

1. <https://dash.cloudflare.com> → **Workers & Pages** → **Create** → tab-ul **Pages** → **Connect to Git**.
2. Autorizează GitHub și alege repository-ul `print3d` → **Begin setup**.
3. Setări de build:
   - **Framework preset:** `React (Vite)` (sau *None*)
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
4. Deschide **Environment variables (advanced)** și adaugă:
   - `VITE_SUPABASE_URL` = Project URL-ul tău
   - `VITE_SUPABASE_ANON_KEY` = cheia anon / publishable
   - `NODE_VERSION` = `22`
5. **Save and Deploy**. După 1–2 minute primești o adresă de forma `https://print3d.pages.dev`.

### 7.3. Varianta B — Netlify

1. <https://app.netlify.com> → **Add new site** → **Import an existing project** → **GitHub** → alege `print3d`.
2. Setările de build se citesc automat din `netlify.toml` (`npm run build`, folderul `dist`).
3. **Add environment variables** → adaugă `VITE_SUPABASE_URL` și `VITE_SUPABASE_ANON_KEY`.
4. **Deploy**. Primești o adresă de forma `https://print3d.netlify.app`.

> Ambele servicii au plan gratuit care permite uz comercial. Fiecare `git push` pe `main` republică automat aplicația.
> Dacă schimbi variabilele de mediu, refă deploy-ul (*Retry deployment* / *Trigger deploy*).

### 7.4. Spune-i lui Supabase adresa aplicației

Supabase → **Authentication** → **URL Configuration** → **Site URL** = adresa ta (`https://print3d.pages.dev`) → **Save**.

## 8. Instalează aplicația pe telefon

Deschide adresa publicată pe telefon și autentifică-te, apoi:

- **Android (Chrome):** meniul ⋮ → **Instalează aplicația** (sau *Adaugă pe ecranul de pornire*).
- **iPhone (Safari):** butonul **Partajează** (pătratul cu săgeată) → **Adaugă pe ecranul principal** → **Adaugă**.

Aplicația apare cu iconița ei, se deschide pe tot ecranul și se actualizează singură la fiecare publicare nouă.

## 9. Cum se folosește

### Fluxul unei comenzi

`Nouă → În coadă → Se printează → Finalizată → Livrată` (plus `Anulată`)

- Statusul se schimbă rapid apăsând pe eticheta de status (în tabel, carduri sau panoul de detaliu), sau cu butonul „pasul următor” din panoul de detaliu.
- Când pui o comandă **Se printează**, ora de start se salvează automat; la **Finalizată**, ora de final.
- Dacă imprimanta e deja ocupată, aplicația te întreabă dacă finalizezi comanda curentă.

### Comandă nouă → proiectare → date de print

1. **Comandă nouă**: doar titlul e obligatoriu. Completezi clientul, numărul de bucăți, materialul/culoarea, deadline-ul și, dacă e cazul, avansul. Gramele și timpul **nu** se cer (butonul „Am deja datele” le afișează, de ex. la o comandă repetată).
2. Comanda apare la **De proiectat** — card pe Dashboard, filtru în Comenzi, secțiune în Coadă. Dacă deadline-ul e la mai puțin de 3 zile, apare și o atenționare.
3. După proiectare, apasă **Adaugă gramele și timpul**: pui datele din slicer (pentru toată comanda sau pentru o singură bucată — se înmulțesc automat), prețul sugerat se calculează singur (câmp gol = preț sugerat), vezi când ar fi gata față de deadline și, bifat implicit, comanda intră direct în coadă.
4. Dacă clientul are telefon, după salvare poți trimite **prețul pe WhatsApp** dintr-o apăsare.

O comandă fără grame/timp nu poate intra în coadă: dacă încerci, se deschide întâi panoul cu datele de print.

### Costuri și prețuri

- **Grame** și **ore** sunt **totale pentru toată comanda** (toate bucățile), exact cum le dă slicer-ul (Bambu Studio) pentru toate plăcile.
- **Cost material** = grame ÷ 1000 × preț lei/kg al materialului (din Setări). Se calculează automat în baza de date.
- **Profit estimat** = preț − material. Costul curentului nu intră în calcule.
- **Preț sugerat** = cost material × (1 + adaos %), rotunjit în sus la 5 lei. Butonul **Aplică** îl copiază în câmpul de preț.
- Când schimbi prețul unui filament în Setări, costul se recalculează automat doar pentru comenzile încă neprintate (Nouă / În coadă).

### Taxă de proiectare

În Setări pui **tariful de proiectare** (lei/oră). La fiecare comandă scrii cât ai proiectat („Timp de proiectare”, ex. `1.5` sau `1h 30m`).
**Preț sugerat** = material × (1 + adaos) + ore proiectare × tarif, rotunjit în sus la 5 lei. Adaosul se aplică doar materialului.

### Lipire din Bambu Studio

În „Date de print” (și în formularul de comandă sau de produs) există câmpul **„Lipește aici rezumatul din Bambu Studio”**: copiezi textul cu timpul și gramele din slicer și îl lipești (Ctrl+V). Gramele și durata se completează singure. Dacă textul are mai multe filamente și niciun „total”, gramele se adună.

### Mai multe culori pe o comandă

În „Date de print” → **Mai multe culori**: câte un rând pentru fiecare material/culoare, cu gramele lui. Costul folosește prețul fiecărui material, iar stocul scade separat pentru fiecare culoare.

### Stoc de filament (pagina Filament)

- **Rolă nouă**: material, culoare, grame (de obicei 1000 g) și câte role.
- Când o comandă devine **Finalizată**, gramele ei se scad automat din stoc. Dacă o readuci înapoi (ex. „Anulează”), consumul se anulează.
- **Corectează**: cântărești rola și scrii câte grame ai de fapt.
- Pe Dashboard apare o atenționare dacă **nu ajunge filamentul** pentru comenzile din coadă sau dacă o rolă are sub 150 g.
- Stocul se ține doar pentru combinațiile material + culoare pentru care ai adăugat role. Culorile se potrivesc fără să conteze literele mari/mici.

### Catalog de produse

Produsele pe care le faci des, cu valori **pe bucată** (grame, timp, preț). Din Catalog → **Comandă**, sau din formularul de comandă nouă → „Din catalog…”: gramele, timpul și prețul se înmulțesc automat cu numărul de bucăți. Din panoul unei comenzi, iconița 📖 o salvează în catalog (valorile se împart la numărul de bucăți).

### Notificări când e gata printul

Setări → **Pornește notificările**. Primești un anunț la ora estimată de final cât timp aplicația e deschisă (sau în fundal, pe calculator / Android). Pentru o alarmă sigură pe telefon, chiar cu aplicația închisă, apasă în comanda care se printează **„Alarmă în calendar la final”**: se descarcă un eveniment de calendar cu alarmă.

### Încasări

O comandă poate fi plătită în mai multe tranșe. Din panoul de detaliu: **Încasează restul** sau **Altă sumă**.
Statusul de plată (plătit / parțial / neplătit) și suma încasată se calculează automat.

### Coada și estimările

- În pagina **Coadă**, trage de mânerul ⋮⋮ din stânga ca să reordonezi (merge și pe telefon: ține apăsat puțin, apoi trage).
- Imprimanta merge **non-stop, 24/24, în fiecare zi**: comenzile din coadă se printează una după alta, fără pauze sau zile libere (nu mai e nimic de setat).
- Comanda care se printează acum se estimează de la ora reală de start.
- **Roșu** = comanda ratează deadline-ul; **portocaliu** = mai puțin de 24 h rezervă; **verde** = în termen.
- **Cardurile de atenționare** de pe Dashboard propun automat o soluție, de ex. „Mută comanda #12 înaintea #9” — cu un singur buton o aplici.

### Export CSV

Pagina **Comenzi** → **CSV comenzi** (exportă comenzile filtrate) sau **CSV încasări**. Fișierele se deschid direct în Excel (separator `;`, diacritice corecte).

## 10. Întrebări frecvente și probleme

**„Lipsesc cheile Supabase”** — fișierul `.env.local` lipsește sau e greșit (local), ori nu ai adăugat variabilele de mediu în Cloudflare/Netlify. După ce le adaugi online, refă deploy-ul.

**„Utilizator sau parolă greșită”** — verifică userul în Supabase → Authentication → Users. Dacă userul nu e confirmat, șterge-l și creează-l din nou bifând *Auto Confirm User*.

**Aplicația nu mai încarcă datele după o pauză lungă** — pe planul gratuit, Supabase **pune proiectul pe pauză după ~7 zile fără activitate**. Intră pe supabase.com, deschide proiectul și apasă **Restore project**. Folosită zilnic, aplicația nu intră în pauză.

**Am uitat parola** — Supabase → Authentication → Users → cele trei puncte de lângă user → *Send password recovery* (sau șterge userul și creează-l din nou; datele rămân doar dacă refolosești **același** user, deci preferă resetarea parolei).

**Backup** — exportă periodic CSV-urile. Pentru backup complet: Supabase → Database → Backups (planul gratuit nu are backup automat descărcabil, deci CSV-ul e cea mai simplă variantă).

**Pozele** — se micșorează automat în telefon/browser (max. 1600 px) înainte de încărcare și se păstrează privat în Supabase Storage (1 GB gratuit).

## 11. Pentru dezvoltare

```bash
npm run dev        # server local
npm run build      # verificare tipuri + build de producție în dist/
npm test           # teste unitare (programare coadă, calcule) + teste de randare a paginilor
npm run test:sql   # rulează migrațiile + seed-ul pe un Postgres local (PGlite) și verifică RLS, triggere, încasări
```

**Previzualizare fără Supabase:** cu `npm run dev` pornit, deschide <http://localhost:5173/preview.html#/> — aplicația cu date de test, utilă pentru lucrul la design. Rute: `#/comenzi`, `#/coada`, `#/clienti`, `#/statistici`, `#/setari`; `#/comenzi?open=12` deschide panoul comenzii #12, `?new=1` formularul. Această pagină nu intră în build-ul de producție.

### Structura proiectului

```
supabase/
  migrations/0001_schema.sql   tabele, triggere (cost, istoric, încasări), RLS
  migrations/0002_storage.sql  bucket privat pentru poze
  functions/bambu/             imprimanta live + automatizări (funcția „swift-responder”)
  functions/asistent/          asistentul AI (Claude) cu uneltele lui
  seed.sql                     date de test
src/
  types/db.ts                  tipuri TypeScript pentru toate tabelele
  lib/                         logică fără UI: api, calcule, programarea cozii,
                               avertismente, statistici, formatare, CSV
  hooks/                       autentificare, date (context), ceas
  components/
    ui/                        design system: butoane, câmpuri, carduri, status dot, slide-over…
    layout/                    sidebar desktop + navigare jos pe mobil
    orders/                    formular cu calculator, panou de detaliu, meniu status
    dashboard/                 printer board, warning card, grafice
    queue/                     timeline-ul cozii
    clients/                   formular client
    assistant/                 chat-ul cu asistentul AI
  pages/                       Dashboard, Comenzi, Coadă, Clienți, Client, Statistici, Setări, Login
tailwind.config.ts             design tokens: culori, tipografie, spațieri, animații
```

### Design tokens

Definite central în `tailwind.config.ts`: fundal `#0B0D10`, suprafețe `#14171C`, borduri `#22262D`, text `#FFFFFF` / `#8A9099`.
Culorile de accent sunt **doar semnale de status**: roșu `#FF4747` (critic), portocaliu `#F39444` (atenție), verde `#5EC557` (operațional).
Font: Helvetica Neue, cu Inter ca rezervă (inclus în aplicație, funcționează și offline).

---

## 12. Imprimanta live (Bambu Lab)

Pe **Dashboard** apare cardul **„Imprimanta live”**: ce se printează acum, procentul, cât mai durează, ora la care e gata, stratul și temperaturile.
Tab-ul **„Imprimantă”** din meniu arată tot ce trimite Bambu: printul curent cu previzualizarea, temperaturile față de țintă, ventilatoarele, viteza,
filamentul din AMS (culoare, material, cât a rămas, ce slot e în uz), Wi-Fi, lumina, avertizările (coduri HMS) și ultimele 12 printuri din cont.
Dacă contul nu e conectat, îl poți conecta direct de acolo.
Datele vin din **cloud-ul Bambu Lab**, la fel ca în aplicația Bambu Handy. Nu trebuie lăsat niciun calculator pornit acasă și nu schimbi nimic pe imprimantă.
Totul se vede doar în panoul de administrare, după login.

Se face **o singură dată**, în 3 pași:

### Pasul 1: tabelul pentru cont

Supabase → **SQL Editor** → **New query** → lipește tot conținutul fișierului `supabase/migrations/0005_bambu.sql` → **Run**.

### Pasul 2: funcția „bambu”

1. Supabase → meniul din stânga → **Edge Functions** → **Deploy a new function** → **Via Editor**.
2. Numele funcției: `swift-responder`. Dacă îi dai alt nume, schimbă-l și în `src/lib/bambu.ts` (`BAMBU_FUNCTION`).
3. Șterge codul de exemplu, deschide pe calculator `supabase/functions/bambu/index.ts`, copiază **tot** conținutul și lipește-l în editor.
4. Apasă **Deploy function** și așteaptă să apară ca activă.

> Lasă opțiunea **Verify JWT** pornită (e implicită): funcția răspunde doar când ești logat în aplicație.

> **Actualizare:** când `supabase/functions/bambu/index.ts` se schimbă (ex. pentru detaliile din tab-ul „Imprimantă”), deschizi funcția
> `swift-responder` în Supabase → **Code**, înlocuiești tot codul cu cel nou și apeși **Deploy**. Până atunci tab-ul arată doar ce știa și versiunea veche.

### Pasul 3: conectează contul Bambu Lab

În aplicație → **Setări** → cardul **Bambu Lab** → scrie emailul și parola contului Bambu Lab → **Conectează**.
Dacă Bambu îți trimite un cod pe email, îl scrii în câmpul care apare. Gata: Dashboard-ul arată imprimanta.

**Bine de știut**

- Parola **nu se salvează**. Se păstrează doar un token de acces, într-un tabel pe care site-ul nu îl poate citi. Îl folosește doar funcția.
- Tokenul expiră **cam la 3 luni**. Atunci cardul îți spune să reconectezi contul: Setări → Bambu Lab → Deconectează → Conectează.
- Cât timp ai Dashboard-ul deschis, starea se reîmprospătează la **30 de secunde** cât printează și la **2 minute** cât stă. Butonul ↻ o reîmprospătează imediat.
- Funcția doar **citește**. Singurul mesaj trimis imprimantei e cererea de stare (`pushall`), aceeași pe care o trimite Bambu Handy.
- Dacă imprimanta nu răspunde direct, cardul arată o **estimare** calculată din ultimul print pornit (ora de start + durata estimată de Bambu Studio) și scrie asta sub procent.
- Metoda nu e oferită oficial de Bambu Lab. Dacă Bambu schimbă ceva și nu mai merge, restul aplicației funcționează normal.

### Pasul 4: automatizări și notificări (merg și cu aplicația închisă)

1. Supabase → **SQL Editor** → rulează, pe rând, `supabase/migrations/0006_automatizari.sql` și `supabase/migrations/0007_notificari.sql`.
2. Dacă ai instalat funcția înainte de această versiune: **Edge Functions** → `swift-responder` → **Code** → lipește din nou **tot** fișierul
   `supabase/functions/bambu/index.ts` → **Deploy**.
3. Deschide aplicația o dată. Funcția își programează singură un cron care rulează **la 5 minute**. În **Setări → Automatizări Bambu** scrie
   „Rulează pe server la fiecare 5 minute” când e gata.
4. Pe fiecare telefon sau calculator pe care vrei să fii anunțat: **Setări → Notificări → Pornește notificările** (apoi „Trimite un test”).
   Pe iPhone merge doar din aplicația instalată pe ecranul principal (Safari → Partajează → Adaugă pe ecranul principal).

Ce se întâmplă singur, de atunci:

- **Print terminat** → gramele reale trimise de imprimantă se scad din stocul de filament și primești notificare pe telefon.
- Dacă printul e al unei comenzi (marcată „Se printează”, sau fișierul are un nume asemănător cu titlul comenzii), comanda devine **Finalizată**.
- **Print pornit** cu numele unei comenzi din coadă → comanda devine „Se printează”.
- **Rolă pe terminate** (sub 150 g) după un print → notificare.

> Dacă în Setări scrie că cron-ul nu a putut fi programat: Supabase → **Database → Extensions** → pornește `pg_cron` și `pg_net`, apoi rulează din nou `0007_notificari.sql` și redeschide aplicația.

## 13. Asistentul AI

Butonul **✦ Asistent** (în meniul din stânga, sus în dreapta pe telefon, sau tasta **A**) deschide un chat în care îi spui ce să facă, cu cuvintele tale:

- *„La comanda pentru vază am pus filament roz în loc de negru”* → caută comanda și îi schimbă culoarea. Dacă era deja finalizată, mută și consumul din stoc de pe negru pe roz.
- *„Cât ar costa să vând un suport de telefon de 45 g în PETG, cu o oră de proiectare?”* → calculează din setările tale (preț filament, adaos, tarif de proiectare) și îți explică prețul.
- *„Am cumpărat o rolă de 1 kg PLA alb”*, *„Mihai a plătit 50 de lei pe transfer pentru comanda 14”*, *„Ce am în coadă săptămâna asta?”*, *„PLA-ul costă acum 90 lei/kg”*.

Modifică direct, fără să mai întrebe, și îți scrie sub răspuns ce a schimbat. Dacă nu e clar despre ce comandă e vorba, te întreabă. **Nu șterge nimic.** Fiecare schimbare de comandă apare și în istoricul comenzii. Pe telefon poți și dicta (butonul cu microfon).

Folosește modelul Claude de la Anthropic, prin funcția de server `asistent`. Cheia stă doar în Supabase, nu ajunge în site.

### Instalare (o singură dată)

1. Fă-ți cont pe [console.anthropic.com](https://console.anthropic.com), adaugă credit (**Billing**) și creează o cheie: **API Keys → Create Key**. Copiaz-o (începe cu `sk-ant-`).
2. Supabase → **Edge Functions → Secrets** → **Add new secret**: numele `ANTHROPIC_API_KEY`, valoarea = cheia de la pasul 1 → **Save**.
3. Supabase → **Edge Functions → Deploy a new function → Via Editor**. Numele funcției: `asistent` (dacă Supabase îi dă alt nume, schimbă-l și în `src/lib/asistent.ts`, `ASISTENT_FUNCTION`).
4. Șterge codul de exemplu, lipește **tot** conținutul fișierului `supabase/functions/asistent/index.ts` și apasă **Deploy function**. Lasă **Verify JWT** pornit.

Gata: deschide aplicația și apasă ✦.

**Bine de știut**

- Asistentul lucrează cu contul cu care ești logat: vede și modifică doar datele tale, cu aceleași reguli ca site-ul.
- Costă puțin, plătit din creditul Anthropic: de obicei între 2 și 15 cenți (de dolar) pe mesaj, mai mult când caută prin multe comenzi. Poți pune o limită lunară în console.anthropic.com → **Limits**.
- Discuția se păstrează cât ții aplicația deschisă. Butonul ↺ din chat începe una nouă (răspunsurile sunt mai rapide și mai ieftine cu o discuție scurtă).
- Când `supabase/functions/asistent/index.ts` se schimbă, deschizi funcția `asistent` în Supabase → **Code**, lipești din nou tot fișierul și apeși **Deploy**.
