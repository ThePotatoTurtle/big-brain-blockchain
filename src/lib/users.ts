export const USERS = [
  { id: 1, name: "Andy", email: "andy@example.com", color: "#EF4444" },
  { id: 2, name: "Calvin", email: "calvin@example.com", color: "#f6d7b0" },
  { id: 3, name: "Danny", email: "danny@example.com", color: "#66ffcc" },
  { id: 4, name: "Henry", email: "henry@example.com", color: "#EC4899" },
  { id: 5, name: "Jayden", email: "jayden@example.com", color: "#F59E0B" },
  // Real addresses are deliberately not kept here — this repo is public.
  { id: 6, name: "Leon", email: null, color: "#008000" },
  { id: 7, name: "Timmy", email: "timmy@example.com", color: "#000000" },
] as const;

export type UserEntry = (typeof USERS)[number];
export type UserName = UserEntry["name"];

export function getUserById(id: number): UserEntry | undefined {
  return USERS.find((u) => u.id === id);
}

export function getUserByName(name: string): UserEntry | undefined {
  return USERS.find((u) => u.name === name);
}

/** People pick their own colours, and some (black, dark green) vanish on a dark card. */
export function getUserColor(id: number): string {
  const hex = getUserById(id)?.color ?? "#94A3B8";
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  if (luminance >= 0.38) return hex;
  const lift = luminance < 0.05 ? 0.8 : 0.35;
  const mix = (v: number) =>
    Math.round(v + (255 - v) * lift)
      .toString(16)
      .padStart(2, "0");
  return `#${mix(r)}${mix(g)}${mix(b)}`;
}
