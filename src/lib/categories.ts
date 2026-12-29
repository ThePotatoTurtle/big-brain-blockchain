/**
 * Categories for main-ledger expenses. Trips keep their own lists in
 * `src/lib/trips/`. Each comes with what belongs in it, which is also what the
 * model that labels new entries is told (see categorise.ts for the tie-breakers).
 * The examples are real item names from the ledger.
 *
 * Entries store the name, so renaming one here needs the old entries updated.
 */
const CATEGORY_GUIDE = {
  "Food & Restaurants":
    'meals out, takeout, delivery, fast food, food courts, bubble tea, coffee, desserts, pastries, whole cakes, catering and party platters. Also ready-made meals from a supermarket (sushi, hot food, sandwiches), and drinks, candy or snacks unless a supermarket, a party or a night in is mentioned. A dish, a cuisine, a meal word such as "dinner", or a note about tipping the restaurant is enough. So is a name with a food in it that reads like a place or a meal out, even if you don\'t know it. Bread, pastries or snacks bought together with a drink count as eaten right then. Examples: "Kokoro Ramen", "10 dollar noods", "Fish grain", "French bread + juice", "Bubble Waffle Dinner", "7-11 Drink", "Movie Drinks", "Candy and drink".',
  Groceries:
    'ingredients, and anything edible from a supermarket that isn\'t a ready-made meal. Also a loaf of bread, meal kits, grocery delivery, meat or boxed snacks from a specialty shop, alcohol from a liquor store or by the case, packaged snacks for a party or a night in, and what a cookout uses up (charcoal, propane, paper plates). A supermarket name alone is enough. Examples: "T&T Hotpot Items", "BBQ: Australian Lamb Loin Chops", "Save On Food", "Hotpot stuff".',
  Activities:
    'the cost of getting in, playing or taking part, including gear or rooms rented for fun, lift passes, classes and gyms. "Night market" alone is the entry fee. Examples: "Movie Tickets", "Rec Room Arcade Credits", "Shoe Rental", "Coal Harbour Bike Rental".',
  Transport:
    'gas, parking, parking fines, transit, taxis, coaches, ferries, flights, car rental and car share, whatever the trip was for. "Gas" alone is car fuel; "Uber" alone is a ride. Examples: "Hiking Gas Money", "Movie Parking", "Cypress Coach lines".',
  Shopping:
    'non-food things for practical or personal use, from any shop: electronics, clothes, toiletries, cleaning supplies, medicine, tools, sports gear. Computer gear stays here even if it is for gaming. Examples: "Monitor", "mouse", "2x microSD cards", "TP-Link travel router (Amazon)", "Premium Bug Spray", "Fabric Freshener (COTTON)".',
  "Games & Hobbies":
    'the thing itself is a game, collectible or fan item: video games, in-game purchases, game subscriptions, trading cards and card grading, board games, figures, model kits, hobby shops, souvenirs, wherever it was bought. Examples: "Battlefield 2042", "Walmart Card Games", "Beckett Card Grading", "Imperial Hobbies", "Japan souvenirs".',
  Gambling:
    'money staked on poker nights, lottery, casino games or sports betting sites. A video game about gambling is a game. Examples: "Poker night", "Keno", "Lotto".',
  "Currency Exchange":
    'foreign cash itself, bought or withdrawn. An exchange rate or list of banknotes in the notes suggests it, but something paid for in foreign money goes by what was bought. Examples: "JPY", "JPY ATM withdrawal".',
  Paybacks:
    'money between friends with nothing bought: shared cashback or points, a lost bet or challenge among friends, a loan. Example: "Cashback + scene points".',
  Other:
    'you know what it was and nothing above fits: streaming, software, phone plans, hotels and Airbnbs, haircuts. Example: "Youtube Premium".',
} as const;

export type Category = keyof typeof CATEGORY_GUIDE;

export const CATEGORIES = Object.keys(CATEGORY_GUIDE) as Category[];

/** Shown for expenses nobody has put in a category yet. They count as spending. */
export const UNCATEGORISED = "Uncategorised";

/**
 * Categories that move money around without anything being bought. They are
 * left out of every "spent" figure: the yen gets counted when it is spent, and
 * a payback is one person handing money back.
 */
export const NOT_SPENDING: readonly Category[] = ["Currency Exchange", "Paybacks"];

export function isCategory(value: unknown): value is Category {
  return typeof value === "string" && Object.hasOwn(CATEGORY_GUIDE, value);
}

export function countsAsSpending(category: string | null | undefined): boolean {
  return !(NOT_SPENDING as readonly (string | null | undefined)[]).includes(category);
}

/** The list as prompt text, one category per line. */
export const CATEGORY_PROMPT_LIST = CATEGORIES.map((c) => `- "${c}": ${CATEGORY_GUIDE[c]}`).join("\n");
