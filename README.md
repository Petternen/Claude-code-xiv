# Utsikt

Sett et punkt på Norgeskart og se utsikten derfra i 360°. Nettapp laget for mobil, uten server.
Se [PLAN.md](PLAN.md) for videre faser.

## Bruk

- **Mobil:** Hold fingeren på kartet. Dra for å se rundt, eller trykk «Beveg» og flytt mobilen.
- **Vis:** Velg grafikk (naturtro, digital eller kart), og slå navn, nord, trær og trehøyde av og på. Valgene huskes,
  følger med lenken og kommer med på bilder du deler.
- **Sol:** Velg dato og klokkeslett og se lys, skygger og solas bane. Appen viser når det er sol akkurat der du står, etter at
  fjell og trær er regnet med. Tidspunktet følger med lenken og står på bilder du deler. «Fast lys» slår det av.
- **Rute:** Legg til en GPX-fil under «Mine kart», eller slipp den på kartet. Ruten tegnes i terrenget, stiplet der den er skjult.
  Gå fra stopp til stopp, eller dra i høydeprofilen. Er sola på, følger klokka gangtiden. Ruten blir på enheten og er
  ikke med i lenker, men den er synlig i bilder du deler når «Rute» er på.
- **Trær:** Målte trehøyder rundt punktet, og kartotek for alle kommuner.
- **Mine kart:** Legg til bilde av et papirkart eller en infotavle, et skjermbilde, en skanning eller en PDF. Legg samme
  sted under kryssene i bildet og på Norgeskart, og sett 4–5 punkter. Kartet kan ligge oppå Norgeskart, brukes med GPS,
  legges over terrenget og gi terreng uten nett. Bildene blir bare liggende på enheten.
- **Målestokk eller kmruter:** Merk to steder på bildet og skriv avstanden, enten cm på papiret og målestokk eller km i
  terrenget. Da holder ett kjent sted. Eller merk hjørnene i et felt av rutenettet. Det retter også opp skrå foto, og med
  koordinatene fra kartkanten trengs verken Norgeskart eller nett. PDF-er har papirstørrelsen med seg, så der holder målestokken.
- **Uten nett:** Appen og utsikter du har åpnet lagres av seg selv. Last ned et område for å åpne nye punkter der.
- **PC:** Alt kan styres fra tastaturet.

| Tast | Kart | Utsikt |
|---|---|---|
| `/` | Søk (sted, «sted kommune» eller koordinater) | |
| `Enter` | Se utsikten fra punktet, eller midten av kartet | |
| Piler, `+`, `-` | Flytt og zoom | Se rundt og zoom |
| `PgUp`, `PgDn` | | Høyde over bakken |
| `K` | Bytt kartlag | Kart eller naturtro |
| `G` | | Bytt grafikk: naturtro, digital, kart |
| `V` | | Åpne «Vis» |
| `1`–`4` | | Fjelltopper, vann og breer, byer og tettsteder, turisthytter |
| `5`, `6`, `7` | | Nord, trær, farge etter trehøyde |
| `8`, `9` | | Solbane, rute |
| `S` | | Sol og skygge |
| `,` `.` | | 15 minutter tilbake eller fram (med `Shift`: én dag) |
| `R` | | Rute og høydeprofil |
| `F`, `B` | | Neste og forrige stopp på ruten |
| `T` | | Trekartotek |
| `H` | | Åpne høydevalget |
| `M` | | Terrengmodell |
| `N` | | Se mot nord |
| `E` | | Del eller lagre |
| `B` | Mine kart og bruk uten nett | |
| `Esc` | Fjern punktet | Tilbake |

Når et kart plasseres: `Tab` bytter mellom bildet og kartet, piler, `+` og `-` flytter, `Enter` setter punkt, `Backspace`
angrer, `M` bytter mellom punkter, målestokk og kmruter, og `L` lagrer. I «Terreng»: piler flytter krysset, `Enter` velger kurven under det og godtar høyden, `L` lager terrenget.

## Utvikling

```
npm ci
npm run dev
npm test
LIVE=1 npx vitest run tests/live.test.ts   # kontroll mot Kartverket og kjente fjelltopper
```

## Publisering

Velg **Settings → Pages → Source: GitHub Actions** én gang. Deretter publiseres `main` automatisk.

## Data

- ©Kartverket (CC BY 4.0): kart, terrengmodell, overflatemodell (trær og bygninger), arealdekke og stedsnavn.
- NIBIO, skogressurskart SR16 (NLOD): treslag og skoghøyder.
- iNaturalist: åpne bilder (CC0 og CC BY) med fotograf oppgitt. Posisjonen avrundes til om lag 10 km før den sendes.
- [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/): terreng utenfor Norge.

`public/places.json` og `public/trees.json` er laget på forhånd med skriptene i `scripts/`. Kjør dem på nytt når
Kartverket eller NIBIO har nye data. De trenger Python med `pyogrio`, `pyproj`, `rasterio` og `shapely`.

### Sol, skygge og gangtid

- Solas plass regnes ut på enheten etter Jean Meeus, *Astronomical Algorithms*, kapittel 25, med lysbrytning etter Sæmundsson. Testene
  sammenligner med [Meteorologisk institutt](https://api.met.no/weatherapi/sunrise/3.0/documentation).
- Tidene for sol gjelder klar himmel. Småting som ikke er med i terrengmodellen, kan gi noen minutters avvik.
- Gangtiden følger Naismiths regel: 5 km i timen, pluss én time per 600 høydemeter. Pauser, last og føre er ikke med.
- Mangler GPX-filen høyder, hentes de fra Kartverket for inntil 300 punkter langs ruten. Har filen høyder, sendes ingenting ved import.

### Hva trehøydene betyr

- **Målt her** er laserhøyde minus bakkehøyde for hver trekrone over 3 m innen 1 km. Laser treffer sjelden selve
  toppskuddet, så enkelttrær er ofte litt høyere enn målt. Skogen kan ha vokst eller blitt hogd siden målingen.
- **Kommunetallene** er overhøyde fra SR16 (de høyeste trærne per arealenhet), som er høyere enn gjennomsnittstreet.
- Trær tegnes inntil 5 km unna. Lenger borte vises skog som farge.
- Formen på greiner og digitale kjegler er illustrasjon. Plassering og høyde kommer fra målingene.

### Terreng av høydekurver

Appen retter opp bildet, finner kurvene og teller dem mellom høydene du oppgir. Hver femte, tykke kurve brukes som
kontroll av ekvidistansen. Kurver som ikke kan bestemmes, blir lilla i stedet for å få en gjettet høyde, og appen spør om de
mest usikre.

Med nett når kartet klargjøres, gjør appen resten selv: den flytter kartet på plass etter terrenget, finner ekvidistansen, leser
av inntil 24 høyder hos Kartverket og viser typisk avvik. Uten nett skriver du høydene selv. Bruk da minst 12. Med 3–5 høyder
kan hele lier bli feil, selv om de fleste kurvene får en høyde.

Målt mot Kartverkets terrengmodell på ett kartblad (Galdhøpiggen, 1:50 000, 20 m ekvidistanse): typisk avvik er 3–4 m, både
på rent kartbilde og på et etterlignet foto som er skjevt og ujevnt belyst. Hver tiende rute avvek 13–23 m eller mer, mest ved
skarpe egger. Ekte foto med bretter og gjenskinn er ikke målt.

### Lagring på enheten

- Utsikter og kartfliser slettes fra de eldste når grensen er nådd. Nedlastede områder og egne kart slettes bare av deg,
  men nettleseren kan tømme lageret hvis enheten er full. På iPhone bør appen legges på hjemskjermen.
- Uten nett bruker nedlastede områder 10 m terreng. Med nett er det 1 m nærmest punktet.

Utsikten er en modell. Den viser ikke skredfare, føre eller vær.
