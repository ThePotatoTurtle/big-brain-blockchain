import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import { suggestCategory, type LabelledExample } from "../src/lib/categorise";

/**
 * npm run category-eval
 *
 * Does the automatic labelling get the clear ones right, and leave the unclear
 * ones blank? Made-up entries, no database involved. Under a cent per case.
 */

/** 50 cheap food lines, then the one thing that cost the most. */
const LONG_RECEIPT = [
  "split the snacks evenly pls",
  "",
  "Receipt items:",
  ...Array.from({ length: 50 }, (_, i) => `${i + 1}. KS ORGANIC SNACK BAR ${i + 1} $4.99 — Danny, Jayden, Timmy`),
  "51. DYSON V8 VACUUM $429.99 — Danny",
  "Items subtotal: $679.49",
  "Tax/tip markup: 9.0%",
  "---",
  "Split: Danny $560.00, Jayden $90.00, Timmy $90.64",
].join("\n");

const EARLIER: LabelledExample[] = [
  { item: "Velvet Antler", date: "2026-06-01", category: "Food & Restaurants" },
  { item: "Matsuyama dinner", date: "2026-05-02", category: "Food & Restaurants" },
  { item: "Espot", date: "2026-04-18", category: "Activities" },
  { item: "BBQ: sausages", date: "2026-06-20", category: "Groceries" },
  { item: "Gas", date: "2026-03-07", category: "Transport" },
  { item: "Card sleeves", date: "2026-02-11", category: "Games & Hobbies" },
];

/** item, notes, dollars, expected (null = must stay blank) */
const CASES: [string, string | null, number, string | null][] = [
  ["Pho dinner", "15% tips", 84, "Food & Restaurants"],
  ["matsuyama", null, 96, "Food & Restaurants"],
  ["Espot", null, 24, "Activities"],
  ["BBQ: charcoal and clams", null, 31, "Groceries"],
  ["Gas - highway robbery edition", null, 40, "Transport"],
  ["Avengers tickets", null, 90, "Activities"],
  ["Elden Ring", "Steam gift", 60, "Games & Hobbies"],
  ["Gundam model kit", null, 45, "Games & Hobbies"],
  ["Air fryer", null, 120, "Shopping"],
  ["Costco", "Receipt items:\n1. SUITCASE 28IN $149.99\n2. ROTI CHICKEN $7.99\n3. EGGS $6.49", 172, "Shopping"],
  ["Poker night", null, 60, "Gambling"],
  ["Bank robbery", "JPYCAD @ 112.4, 3x10000 each", 800, "Currency Exchange"],
  ["Credit card cashback", null, -18.2, "Paybacks"],
  ["Spotify family plan", "12 months", 200, "Other"],
  ["Amazon", null, 63, null],
  ["The usual nonsense", null, 35, null],
  ["Jerry", "never again", 50, null],
  ["Costco", null, 140, null],
  ["Mall", null, 34, null],

  // Close calls
  ["circle k slushies", null, 7.4, "Food & Restaurants"],
  ["vending machine pocari", null, 6, "Food & Restaurants"],
  ["popcorn n icee", "cineplex robbed us", 21.5, "Food & Restaurants"],
  ["Dune 3 + popcorn", null, 98, "Activities"],
  ["Cineplex", "Receipt items:\n1. GENERAL ADMISSION (x3) $47.25\n2. LRG COMBO $19.99", 73, "Activities"],
  ["wings at the bowling alley", "lanes were free", 38, "Food & Restaurants"],
  ["nachos + pitcher @ canucks game", null, 52, "Food & Restaurants"],
  ["canucks nosebleeds", "we lost obv", 310, "Activities"],
  ["karaoke", "2 hrs, room 6", 88, "Activities"],
  ["karaoke room snacks", "fries and takoyaki", 27, "Food & Restaurants"],
  ["casino buffet", "down bad so we ate", 96, "Food & Restaurants"],
  ["Chatime run", null, 24.6, "Food & Restaurants"],
  ["egg tarts", "6 for 10", 10, "Food & Restaurants"],
  ["sourdough loaf", null, 8.5, "Groceries"],
  ["T&T sushi platter for lunch", null, 32, "Food & Restaurants"],
  ["hot table at save on", "chicken strips n wedges", 17, "Food & Restaurants"],
  ["save on: eggs, rice, bok choy", null, 29, "Groceries"],
  ["costco glizzies", "1.50 king", 7.9, "Food & Restaurants"],
  ["Costco", "Receipt items:\n1. KS RIBEYE $68.99\n2. KS PAPER TOWEL $24.99\n3. AVOCADO 6CT $8.99", 106, "Groceries"],
  ["costco run", "split later", 212, null],
  ["bc liquor", "soju + somersby", 44, "Groceries"],
  ["2 cases of white claw", null, 58, "Groceries"],
  ["beers at the pub", null, 63, "Food & Restaurants"],
  ["hotpot nite", "never letting him pick the broth again", 128, null],
  ["hot pot", "AYCE, 18% tip", 164, "Food & Restaurants"],
  ["hotpot round 2", "lamb rolls, enoki, udon, 2 diff stores", 71, "Groceries"],
  ["kbbq sesh", null, 140, null],
  ["KBBQ meats from the butcher", null, 66, "Groceries"],
  ["park bbq - charcoal n buns", null, 23, "Groceries"],
  ["butane cans", "for the portable stove", 9, "Groceries"],
  ["gas for the bbq drive", "tsawwassen is far af", 18, "Transport"],
  ["richmond night market", "cash only", 35, "Activities"],
  ["night market admission x5", null, 40, "Activities"],
  ["nite market takoyaki + lemonade", null, 26, "Food & Restaurants"],
  ["granville island market", "parking was a nightmare", 31, "Food & Restaurants"],
  ["spot prawns off the dock", "to cook at home", 48, "Groceries"],
  ["party trays for grad", "samosas + spring rolls, catered", 135, "Food & Restaurants"],
  ["chips n pop for game night", null, 19, "Groceries"],
  ["uber eats", "20% off promo", 41, "Food & Restaurants"],
  ["instacart", "milk, eggs, chicken thighs", 87, "Groceries"],
  ["hellofresh box", null, 62, "Groceries"],
  ["timmies on the way to squamish", null, 16, "Food & Restaurants"],
  ["bday cake", "mango mousse, from the bakery", 48, "Food & Restaurants"],
  ["shampoo + toothpaste from superstore", null, 18, "Shopping"],
  ["beef jerky box", "from that jerky store in richmond, to bring home", 45, "Groceries"],
  ["snowboard rentals", "cypress", 120, "Activities"],
  ["snowboard boots", "finally bought my own", 240, "Shopping"],
  ["parking for the hike", "$3/hr for DIRT", 12, "Transport"],
  ["drop in gym", null, 15, "Activities"],
  ["crunchyroll", "yearly", 100, "Other"],
  ["phone plan", "family plan, 1 yr", 420, "Other"],
  ["airbnb cleaning fee", null, 75, "Other"],
  ["xbox game pass", null, 20, "Games & Hobbies"],
  ["steam gift card", "for his bday", 50, "Games & Hobbies"],
  ["bday gift", null, 60, null],
  ["gaming headset", null, 110, "Shopping"],
  ["one piece booster box", null, 130, "Games & Hobbies"],
  ["sports bet", "parlay didnt hit", 25, "Gambling"],
  ["ramen in osaka", "¥4,200 @ 0.0093", 39, "Food & Restaurants"],
  ["Yen bank", "4x10000 each, rate 108.7", 740, "Currency Exchange"],
  ["lost the no-boba bet", "lasted 4 days, pays everyone 15", 60, "Paybacks"],
  ["refund for the movie tix", "show got cancelled", -46, "Activities"],
  ["Gerald", null, 80, null],
  ["the incident", "we don't talk about it", 27, null],
  ["dollarama", null, 14, null],
  ["mini golf and dinner", null, 115, null],
  ["baguette and a coke", null, 9, "Food & Restaurants"],
  ["wok this way", null, 58, "Food & Restaurants"],
  ["dumpling dungeon", "never again", 44, "Food & Restaurants"],
  ["Velvet Antler", null, 74, "Food & Restaurants"], // filed before
  ["Velvet Hour", null, 61, null],
  ["Lorenzo's place", null, 58, null],
  ["Costco Wholesale", LONG_RECEIPT, 740.64, "Shopping"],
  ["Costco Wholesale", "Receipt items:\n1. ROTI CHICKEN $7.99 — Danny\n2. KS SALMON $41.20 — All\n3. TIDE PODS $27.99 — Leon\nItems subtotal: $77.18", 80, "Groceries"],
  ["Tuesday", "laser tag, 2 rounds", 66, "Activities"],
  ["Jerry again", "his half of the uber to yvr", 21, "Transport"],
  ["one beer from save on", null, 4, "Groceries"],
  ["one iced tea, circle k", null, 3.5, "Food & Restaurants"],
];

async function main() {
  const client = new Anthropic();
  let failed = 0;
  let input = 0;
  let output = 0;
  for (const [item, notes, dollars, want] of CASES) {
    const { category, usage } = await suggestCategory(
      client,
      { item, notes, totalCents: Math.round(dollars * 100), date: "2026-07-11" },
      EARLIER
    );
    input += usage.input_tokens;
    output += usage.output_tokens;
    if (category !== want) failed++;
    console.log(`${category === want ? "ok  " : "FAIL"} ${item}: ${category}${category === want ? "" : ` (expected ${want})`}`);
  }
  console.log(`\n${CASES.length - failed}/${CASES.length} passed. ${input} tokens in, ${output} out.`);
  process.exit(failed ? 1 : 0);
}

main();
