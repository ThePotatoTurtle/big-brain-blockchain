/**
 * Run locally once. The OAuth secret and the temporary command-registration
 * token stay out of Vercel, the repo, command-line arguments and terminal output.
 */
import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { snowflake } from "../src/lib/discord-entry/auth";
import { prisma } from "../src/lib/db";

const api = "https://discord.com/api/v10";

async function register(app: string, guild: string, secret: string) {
  const grant = await fetch(api + "/oauth2/token", {
    method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(app + ":" + secret).toString("base64") },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "applications.commands.update" }),
  });
  if (!grant.ok) throw Error("Check the Application ID and OAuth2 Client Secret (HTTP " + grant.status + ").");
  const { access_token } = await grant.json();
  const result = await fetch(api + "/applications/" + app + "/guilds/" + guild + "/commands", {
    method: "POST",
    headers: { Authorization: "Bearer " + access_token, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "expense", type: 1, description: "Split a CAD expense on the main ledger",
      options: [{ name: "text", type: 3, required: false, max_length: 500,
        description: "Describe the expense or leave blank for the form" }],
    }),
  });
  if (!result.ok) throw Error("Check the server ID and app installation (HTTP " + result.status + ").");
}

async function setup() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("Run in an interactive terminal.");
  const db = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
  if (!db) throw Error("Configure the ledger database in .env first.");
  let hidden = false;
  const output = new Writable({
    write(chunk, _, done) { if (!hidden) process.stdout.write(chunk); done(); },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  rl.on("SIGINT", () => { rl.close(); process.exit(130); });
  async function ask(prompt: string, pattern: RegExp) {
    for (;;) {
      const answer = (await rl.question(prompt + " > ")).trim();
      if (pattern.test(answer)) return answer;
      console.log("Invalid format. Try again.");
    }
  }
  try {
    console.log("Open the new Discord application's General Information page.");
    const app = await ask("Application ID", snowflake);
    const key = await ask("Public Key", /^[a-f\d]{64}$/i);
    const guild = await ask("Discord server ID", snowflake);
    console.log("Enable Guild Install. Open this link to authorise commands in the selected server.");
    console.log("https://discord.com/oauth2/authorize?client_id=" + app +
      "&scope=applications.commands&integration_type=0&guild_id=" + guild + "&disable_guild_select=true");
    console.log("This registers /expense in server " + guild + " and creates the DiscordDraft table if missing on " +
      new URL(db).hostname + ".");
    process.stdout.write("After installing, paste OAuth2 Client Secret (hidden) and press Enter, or Enter alone to quit > ");
    hidden = true;
    const secret = (await rl.question("")).trim();
    hidden = false;
    console.log();
    if (!secret) return;
    await register(app, guild, secret);
    await prisma.$executeRaw`
      CREATE TABLE IF NOT EXISTS "DiscordDraft" (
        "id" TEXT PRIMARY KEY, "owner" TEXT NOT NULL, "version" INTEGER NOT NULL DEFAULT 1,
        "data" JSONB NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL
      )`;
    console.log("Registered /expense. Paste these three lines into Vercel production environment variables.\n");
    console.log("DISCORD_APPLICATION_ID=" + app);
    console.log("DISCORD_PUBLIC_KEY=" + key);
    console.log("DISCORD_GUILD_ID=" + guild);
    console.log("\nDeploy, then set the Interactions Endpoint URL to your production origin + /api/discord/interactions");
  } finally {
    rl.close();
  }
}

setup().catch(error => {
  console.error(error instanceof Error && error.name === "Error" ? error.message : "Setup failed. Check connectivity and database access.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
