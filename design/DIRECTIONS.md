# Visual directions: pick one

Nat asked for a look that's less generic and more Singaporean, without being kitsch. Here are three directions, each shown on the real app at phone width (390 px) and desktop width (1280 px), in three moments: bidding, a hand in play, and the hot-seat hand-over screen.

**Nothing in the live UI has changed.** Each direction is one stylesheet in `design/directions/`, layered over today's `web/style.css` for these screenshots only. Once Nat picks one, it gets built properly in its own PR, and the PWA's icon, colours and splash screen come from that pick.

How to compare:
- Each direction is in a collapsed section below; open it to see its screenshots.
- To see one live, run `npm start`, then `node design/shoot.cjs kopitiam`. You can use `shophouse`, `voiddeck` or `current` instead of `kopitiam`. The screenshots are written to `design/shots/`.

All three share these rules:
- Only original art: SVGs drawn or generated for this project (`design/directions/art/`). No brands, logos, real tile designs or real places.
- Text contrast passes WCAG AA (at least 4.5:1) for every pair checked by `node design/contrast.mjs`, including the four-colour suit option.
- Fonts: **Inter**, **Inter Display** and **JetBrains Mono**, all under the SIL Open Font License. They'll be bundled with the site as subsetted `.woff2` files, with no font CDN.
- Motion stays as it is today: small, and off under `prefers-reduced-motion`.
- On phones, the top bar becomes one row of four buttons. Today it wraps into tall tiles.

---

## Today, for reference

| Bidding | In play | Hand-over |
|---|---|---|
| ![](shots/current-bidding-390.jpg) | ![](shots/current-table-390.jpg) | ![](shots/current-handoff-390.jpg) |

---

## A. Kopitiam, 2 a.m.

The late game at the coffee shop: a round white-marble table under one warm bulb, a green-rimmed cup at the corner, the bidding written on an order chit, and the totals set out like the bill.

- **Palette:** kopi brown `#6b3f22`, jade rim `#2f7d5b`, condensed-milk cream `#f2ead9`, tungsten amber `#f0b45a`, on near-black `#17110d`.
- **Table:** procedural marble with fine grey veins, a dark steel edge and a soft vignette from the bulb.
- **Cards:** porcelain white with a thin jade rim line inset from the edge, like the cups.
- **Bidding:** a perforated order chit with ruled lines and monospaced figures. Bids you can't make are struck through, not just greyed out.
- **Hand-over:** the room goes dark, the cup sits under the light, and the next player is named.
- **Character:** warm, nocturnal and intimate. The most "you had to be there" of the three.

<details open><summary>Screenshots</summary>

| | Bidding | In play | Hand-over |
|---|---|---|---|
| 390 px | ![](shots/kopitiam-bidding-390.jpg) | ![](shots/kopitiam-table-390.jpg) | ![](shots/kopitiam-handoff-390.jpg) |
| 1280 px | ![](shots/kopitiam-bidding-1280.jpg) | ![](shots/kopitiam-table-1280.jpg) | ![](shots/kopitiam-handoff-1280.jpg) |

</details>

## B. Five-foot way

Daytime under the shophouse arcade: lime-washed pastel walls, louvred shutters, arched windows, and an original encaustic-style tile.

- **Palette:** indigo ink `#26324f`, teal `#2c7a78`, coral `#b84a31`, mustard `#f2c14e`, mint plaster `#cfe3d6`, on cream.
- **Tile:** my own geometry. Corner quarter-circles join into rings when the tile repeats, with an eight-point star from two squares and a seed at the centre. It's drawn for this project and isn't based on any real tile.
- **Table:** mint plaster inside a tiled frame.
- **Seats:** arched window plates with faint shutter stripes. Each opponent shows a small fan of tiled card backs.
- **Cards:** cream, with a tiny tile mark in the corner.
- **Bidding:** each column has its own pastel wall colour: mint for clubs, salmon for diamonds and hearts, blue-grey for spades, butter for no trump.
- **Hand-over:** the whole screen becomes the card back, with an arched plaque on top.
- **Character:** bright, crafted and heritage. The most ornamental of the three, and the easiest to make an app icon from.

<details><summary>Screenshots</summary>

| | Bidding | In play | Hand-over |
|---|---|---|---|
| 390 px | ![](shots/shophouse-bidding-390.jpg) | ![](shots/shophouse-table-390.jpg) | ![](shots/shophouse-handoff-390.jpg) |
| 1280 px | ![](shots/shophouse-bidding-1280.jpg) | ![](shots/shophouse-table-1280.jpg) | ![](shots/shophouse-handoff-1280.jpg) |

</details>

## C. Void deck, 7.40 p.m.

The ground floor of the block after dinner: a round terrazzo table, one fluorescent tube, painted signage with colour bands, and the lit windows of the blocks around.

- **Palette:** dusk indigo `#23283a`, concrete `#e9e6df`, terracotta `#b4553b` and sage `#7f9a86` bands, tube-light white.
- **Table:** generated terrazzo speckle, with a glowing tube above it.
- **Signage:** heavy display type with two-colour bands. The title carries a block-number plate, "BLK 13", which is made up.
- **Cards:** plain and crisp, with a painted band along the foot. The card backs have diagonal stripes in the block colours.
- **Bidding:** a notice-board card with a hard shadow and a painted label.
- **Hand-over:** generic slab blocks at dusk, with windows lit at random.
- **Character:** graphic, everyday and a bit nostalgic. The boldest typography of the three.

<details><summary>Screenshots</summary>

| | Bidding | In play | Hand-over |
|---|---|---|---|
| 390 px | ![](shots/voiddeck-bidding-390.jpg) | ![](shots/voiddeck-table-390.jpg) | ![](shots/voiddeck-handoff-390.jpg) |
| 1280 px | ![](shots/voiddeck-bidding-1280.jpg) | ![](shots/voiddeck-table-1280.jpg) | ![](shots/voiddeck-handoff-1280.jpg) |

</details>

---

## Optional table talk, off by default

Two of the "in play" screenshots show a speech bubble from a bot. That bubble is a mock-up for this proposal only. If Nat wants table talk, it becomes a setting, **off by default**, under **Rules → Display**: "Table talk (Singlish)".

The idea is short, friendly lines tied to real events, never mocking anyone. A bot speaks at most once a trick, and every line is announced to screen readers like any other event. Examples:

| When | Line |
|---|---|
| Trumps are broken | "Wah, trump already ah?" |
| The partner card is played | "Surprise! I'm your partner lah." |
| Declarer wins a trick | "Steady lah, partner." |
| A king falls to an ace | "Aiyo, my king kena eaten." |
| Wash is called | "Wash, wash. Can't play this one." |
| Contract made | "Shiok. Next hand?" |
| Contract set | "Never mind, next round we take back." |

Bridge terms stay as they're used at the table everywhere: *call partner*, *wash*, *trump*, *no trump*.

## What Nat needs to decide

1. **Which direction:** A, B or C. Elements can also be mixed, for example A's order-chit bidding inside C.
2. **Table talk:** build it (off by default), or leave it out.
3. **Typography:** keep the Inter family, or add one bundled OFL display face with more character for headings only. A display face would be fetched and committed in the build PR, because this sandbox can't download fonts.

The PWA follows the pick. Its icon, theme colour and splash screen come from the chosen direction: the cup for A, the tile for B, the block plate for C.
