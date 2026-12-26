# Utsikt

Sett et punkt på Norgeskart og se utsikten derfra i 360°. Nettapp laget for mobil, uten server.
Se [PLAN.md](PLAN.md) for videre faser.

## Bruk

- **Mobil:** Hold fingeren på kartet. Dra for å se rundt, eller trykk «Beveg» og flytt mobilen.
- **Vis:** Velg grafikk (naturtro, digital eller kart), og slå navn, nord, trær og trehøyde av og på. Valgene huskes,
  følger med lenken og kommer med på bilder du deler.
- **Trær:** Målte trehøyder rundt punktet, og kartotek for alle kommuner.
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
| `T` | | Trekartotek |
| `H` | | Åpne høydevalget |
| `M` | | Terrengmodell |
| `N` | | Se mot nord |
| `E` | | Del eller lagre |
| `Esc` | Fjern punktet | Tilbake |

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

### Hva trehøydene betyr

- **Målt her** er laserhøyde minus bakkehøyde for hver trekrone over 3 m innen 1 km. Laser treffer sjelden selve
  toppskuddet, så enkelttrær er ofte litt høyere enn målt. Skogen kan ha vokst eller blitt hogd siden målingen.
- **Kommunetallene** er overhøyde fra SR16 (de høyeste trærne per arealenhet), som er høyere enn gjennomsnittstreet.
- Trær tegnes inntil 5 km unna. Lenger borte vises skog som farge.
- Formen på greiner og digitale kjegler er illustrasjon. Plassering og høyde kommer fra målingene.

Utsikten er en modell. Den viser ikke skredfare, føre eller vær.
