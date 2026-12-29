# Plan: kart til 3D-panorama i 360°

Mobilapp (installerbar nettapp) for turplanlegging: velg et sted på et norsk kart, sett et punkt,
og se utsikten derfra i 360°. Et foto av et turkart i 1:50 000 kan brukes i stedet for Norgeskart.

## Avklarte valg

| Tema | Valg |
|---|---|
| Formål | Turplanlegging |
| Brukere | Eieren og venner, ikke kommersielt |
| Stil | Naturtro landskap, med kartet drapert over terrenget som valg |
| 360° | Utsikten fra punktet. Modell som kan roteres er en egen visning |
| Plattform | Mobil først, PC støttes med tastatur |
| Andre kart | Norske turkart i 1:50 000 |
| KI-tolkning av kartfoto | Ja, med tolkning på enheten som reserve |

Utenfor omfang: utenlandske kart, historiske kart, fantasikart og ren terrengbygging fra høydekurver.

## Prinsipp

Kartet forteller *hvor* du er. Kartverkets høydemodell forteller *hvordan det ser ut*. Høydekurver på
1:50 000-kart har 20 m ekvidistanse, mens høydemodellen har oppløsning ned til 1 m. Kurvene brukes
derfor til å kontrollere plasseringen, ikke til å bygge terrenget.

## Arkitektur

- **App:** TypeScript, React og Vite som PWA. MapLibre til kartet, Three.js til den roterbare modellen.
- **Panorama:** Hver himmelretning spores gjennom høydemodellen. Det gir riktig horisont og et ferdig 360°-bilde.
- **Uten server i fase 1 og 2:** Nettleseren henter kart og høydedata direkte. Tjenestene tillater dette (CORS `*`).
- **Tung beregning:** GeoTIFF-lesing, terrengnett og siktlinjer kjøres i Web Workers.
- **Lagring:** Turer og nedlastede områder lagres på mobilen (IndexedDB).
- **Publisering:** GitHub Pages via GitHub Actions. Det gir HTTPS, som kamera og bevegelsessensor krever.
- **Fase 3:** En liten serverløs funksjon skjuler KI-nøkkelen, med tilgangskode og månedlig kostnadstak.

## Datakilder

| Behov | Kilde | Status |
|---|---|---|
| Kart | Kartverket WMTS (`topo`, `toporaster`, `topograatone`) | Testet |
| Terreng | Kartverket WCS, `nhm_dtm_topo_25833` | Testet |
| Skog og bygg | Kartverket WCS, `nhm_dom_topo_25833` | Testet |
| Stedsnavn | Geonorge stedsnavn-API | Testet |
| Vann, skog, bre, dyrket mark | Kartverket WMS `wms.topo`, arealdekke og vannflate | Testet |
| Terreng i nabolandene | Terrain Tiles (AWS Open Data), ca. 30 m | Testet |

Flyfoto fra Norge i bilder er ikke med, fordi lisensen er uavklart.

## Brukerflyt på mobil

1. Kartet åpnes der du er, eller du søker på et stedsnavn.
2. Hold fingeren på kartet for å sette punktet. Panoramaet begynner å lastes med en gang.
3. Se rundt ved å dra, eller ved å bevege mobilen.
4. Del 360°-bildet, et skjermbilde eller en lenke med mobilens delemeny.

Alt kan styres fra tastaturet på PC. Tastene står i [README.md](README.md).

## Terreng

| Avstand fra punktet | Oppløsning |
|---|---|
| 0–1 km | 1–2 m |
| 1–5 km | 10 m |
| 5–20 km | 40 m |
| 20–80 km | 160 m |
| 80–250 km | 500 m |

- Grovt terreng vises først og blir skarpere mens detaljene lastes.
- Jordkrumning og lysbrytning korrigeres (ca. 680 m på 100 km avstand).
- Detaljnivå tilpasses mobilens ytelse og datasparing.

## Foto av turkart

1. Ta bilde. Appen finner kartarket og retter opp perspektivet.
2. Rutenettet på 1 km gir målestokk og retning. Stedsnavn og koordinater gir omtrentlig plassering.
3. Plasseringen finjusteres mot Kartverkets eget kart.
4. Kartet vises halvgjennomsiktig over Norgeskart. Brukeren godkjenner med ett trykk, eller flytter 3–4 punkter.

Ved lav sikkerhet går appen alltid til manuell justering i stedet for å gjette.

## Faser og akseptansekriterier

1. **Kjernen (bygget):** kart, søk, punkt, panorama, bevegelsesstyring, eksport og publisering.
   - Beregnet høyde i punktet avviker under 2 m fra Kartverkets punkt-API.
   - Horisonten stemmer med kjente topper: retning innen 0,5° på minst fem kontrollpunkter.
   - Første panorama på under 5 s på 4G. Minst 30 bilder/s på en vanlig mobil.
2. **Tur og realisme (bygget):**
   - Navn med avstand på synlige steder, nordlinje og kompassrose, tre grafikkstiler, skygger, trær og
     bygninger i målt høyde, og trekartotek for alle kommuner. Alt kan slås av og på.
   - Sol og skygge etter dato og klokkeslett. Solhøyden avviker under 0,1° fra Meteorologisk institutts tall.
   - GPX-rute på kartet og i terrenget, med høydeprofil og stopp underveis. Bruk uten nett kom med fase 3.
   - Et navn vises bare når stedet er synlig fra punktet.
3. **Foto av kart:** oppretting, automatisk plassering og godkjenning.
   - **Bygget:** manuell plassering, oppretting av skrå bilder, eget kart over Norgeskart og terreng, terreng av høydekurver
     og bruk uten nett. Alt skjer på enheten.
   - **Gjenstår:** automatisk plassering.
   - Median plasseringsfeil under 50 m på minst ti testfoto. Ingen feilplassering uten varsel.
4. **Finpuss:** animert rundtur, sammenligning av to utsiktspunkter og delbare turer.

## Risiko

| Risiko | Tiltak |
|---|---|
| Mobilen får for lite minne | Fast minnetak og grovere terreng på svake enheter |
| Kartverkets tjenester er trege eller nede | Mellomlagring og tydelig feilmelding |
| Bretter, gjenskinn og skygge på kartfoto | Bildekontroll før tolkning og manuell justering |
| Bevegelsessensor krever tillatelse på iPhone | Egen knapp. Dra-styring virker alltid |

## Rettigheter

- «©Kartverket» legges på kart og alle eksporter (CC BY 4.0, https://www.kartverket.no/api-og-data/vilkar-for-bruk).
- Trykte turkart kan være åndsverk (åndsverkloven § 2 bokstav k). § 26 tillater enkelte eksemplar til privat bruk.
  Kartfoto lagres derfor bare på brukerens enhet. Delte bilder viser terrenget, ikke kartfotoet. Appen stopper deling når kartfotoet er synlig.

## Sikkerhet på tur

Panoramaet er en modell. Det viser ikke skredfare, føre eller vær, og appen skal si dette tydelig.
