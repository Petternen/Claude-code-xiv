# Utsikt

Sett et punkt på Norgeskart og se utsikten derfra i 360°. Nettapp laget for mobil, uten server.
Se [PLAN.md](PLAN.md) for videre faser.

## Bruk

- **Mobil:** Hold fingeren på kartet. Dra for å se rundt, eller trykk «Beveg» og flytt mobilen.
- **PC:** Alt kan styres fra tastaturet.

| Tast | Kart | Utsikt |
|---|---|---|
| `/` | Søk (sted, «sted kommune» eller koordinater) | |
| `Enter` | Se utsikten fra punktet, eller midten av kartet | |
| Piler, `+`, `-` | Flytt og zoom | Se rundt og zoom |
| `PgUp`, `PgDn` | | Høyde over bakken |
| `K` | Bytt kartlag | Kart eller naturtro |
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

©Kartverket (CC BY 4.0): kart, høydemodell, arealdekke og stedsnavn. Terreng utenfor Norge:
[Terrain Tiles](https://registry.opendata.aws/terrain-tiles/).

Utsikten er en modell. Den viser ikke skredfare, føre, vær, bygninger eller trær i full høyde.
