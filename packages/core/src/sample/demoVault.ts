import type { VaultItem } from "../types";
import { extractEmailDomain, getCanonicalDomain } from "../utils/domain";
import { stableItemId } from "../utils/hash";

interface SeedRow {
  title: string;
  url: string;
  username: string;
  password: string;
  sourceLabel: string;
  vaultOrFolder: string;
  hasTotp?: boolean;
  updatedAt?: string;
  notesPreview?: string;
}

const DEMO_SEEDS: SeedRow[] = [
  // --- DUPLICATES (scattered across Chrome, Apple Passwords, Bitwarden, 1Password) ---
  { title: "Amazon UK", url: "https://www.amazon.co.uk/ap/signin", username: "sam.taylor@example.com", password: "demo-pw-amazon-2024", sourceLabel: "1Password", vaultOrFolder: "Personal", hasTotp: true, updatedAt: "2026-10-12" },
  { title: "amazon.co.uk", url: "https://amazon.co.uk/", username: "sam.taylor@example.com", password: "demo-pw-amazon-2024", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2023-06-04" },
  { title: "Amazon UK (Safari)", url: "https://m.amazon.co.uk/gp/sign-in.html", username: "sam.taylor@example.com", password: "demo-pw-amazon-old", sourceLabel: "Apple Passwords", vaultOrFolder: "iCloud", updatedAt: "2021-11-19" },

  { title: "Netflix", url: "https://www.netflix.com/gb/login", username: "sam.taylor@example.com", password: "demo-pw-netflix-1", sourceLabel: "1Password", vaultOrFolder: "Personal", updatedAt: "2026-08-03" },
  { title: "Netflix (Chrome)", url: "https://netflix.com/login", username: "sam.taylor@example.com", password: "demo-pw-netflix-1", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2024-01-22" },

  { title: "Spotify", url: "https://accounts.spotify.com/en/login", username: "sam.taylor@example.com", password: "demo-pw-spotify-9", sourceLabel: "1Password", vaultOrFolder: "Personal", updatedAt: "2026-05-14" },
  { title: "spotify.com", url: "https://www.spotify.com/uk/", username: "sam.taylor@example.com", password: "demo-pw-spotify-9", sourceLabel: "Bitwarden", vaultOrFolder: "Imported", updatedAt: "2022-09-10" },

  { title: "Trainline", url: "https://www.thetrainline.com/login", username: "sam.taylor@example.com", password: "demo-pw-train-new", sourceLabel: "Apple Passwords", vaultOrFolder: "iCloud", updatedAt: "2026-11-02" },
  { title: "thetrainline.com", url: "https://www.thetrainline.com/", username: "sam.taylor@example.com", password: "demo-pw-train-old", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2020-03-11" },

  { title: "GitHub", url: "https://github.com/login", username: "sam.taylor@example.com", password: "demo-pw-gh-strong", sourceLabel: "1Password", vaultOrFolder: "Personal", hasTotp: true, updatedAt: "2026-11-28" },
  { title: "github.com (old Bitwarden)", url: "https://github.com/session", username: "sam.taylor@example.com", password: "demo-pw-gh-strong", sourceLabel: "Bitwarden", vaultOrFolder: "Dev", updatedAt: "2023-02-09" },

  { title: "ASOS", url: "https://my.asos.com/identity/login", username: "sam.taylor@example.com", password: "demo-pw-asos-1", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2024-04-17" },
  { title: "asos.com", url: "https://www.asos.com/", username: "sam.taylor@example.com", password: "demo-pw-asos-1", sourceLabel: "Apple Passwords", vaultOrFolder: "iCloud", updatedAt: "2022-08-29" },

  { title: "X (Twitter)", url: "https://x.com/login", username: "sam.taylor@example.com", password: "demo-pw-x-2026", sourceLabel: "1Password", vaultOrFolder: "Personal", hasTotp: true, updatedAt: "2026-12-01" },
  { title: "twitter.com", url: "https://twitter.com/login", username: "sam.taylor@example.com", password: "demo-pw-x-2026", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2025-03-15" },

  // --- OLD EMPLOYER / WORK (@northgate-studio.example + @meridian-digital.example) ---
  { title: "Slack (Northgate Studio)", url: "https://app.slack.com/client/northgate", username: "sam@northgate-studio.example", password: "demo-pw-ng-1", sourceLabel: "1Password", vaultOrFolder: "Personal", updatedAt: "2024-09-30" },
  { title: "Figma (Northgate)", url: "https://www.figma.com/login", username: "sam@northgate-studio.example", password: "demo-pw-ng-2", sourceLabel: "1Password", vaultOrFolder: "Personal", updatedAt: "2024-09-25" },
  { title: "Atlassian Jira", url: "https://id.atlassian.com/login", username: "sam@northgate-studio.example", password: "demo-pw-ng-3", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2024-09-12" },
  { title: "Notion (Northgate Wiki)", url: "https://www.notion.so/login", username: "sam@northgate-studio.example", password: "demo-pw-ng-4", sourceLabel: "1Password", vaultOrFolder: "Work (Old)", updatedAt: "2024-08-19" },
  { title: "Zoom Work", url: "https://zoom.us/signin", username: "sam@northgate-studio.example", password: "demo-pw-ng-5", sourceLabel: "Apple Passwords", vaultOrFolder: "iCloud", updatedAt: "2024-07-11" },
  { title: "Miro Boards", url: "https://miro.com/login/", username: "sam@northgate-studio.example", password: "demo-pw-ng-6", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2024-06-02" },
  { title: "HubSpot CRM", url: "https://app.hubspot.com/login", username: "sam@northgate-studio.example", password: "demo-pw-ng-7", sourceLabel: "Bitwarden", vaultOrFolder: "Imported", updatedAt: "2024-04-14" },
  { title: "Xero Expenses (Old Job)", url: "https://login.xero.com/", username: "sam@meridian-digital.example", password: "demo-pw-md-1", sourceLabel: "Bitwarden", vaultOrFolder: "Imported", updatedAt: "2022-05-08" },
  { title: "Mailchimp Meridian", url: "https://login.mailchimp.com/", username: "sam@meridian-digital.example", password: "demo-pw-md-2", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2022-03-21" },
  { title: "Asana Meridian", url: "https://app.asana.com/", username: "sam@meridian-digital.example", password: "demo-pw-md-3", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2022-01-17" },

  // --- JUNK URLs (localhost, dev ports, signup/reset pages, staging) ---
  { title: "localhost:3000", url: "http://localhost:3000/login", username: "admin@test.local", password: "password123", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2025-11-04" },
  { title: "127.0.0.1:8080", url: "http://127.0.0.1:8080/admin", username: "dev", password: "dev", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2025-07-19" },
  { title: "Home Router", url: "http://192.168.1.1/", username: "admin", password: "router-old-pw", sourceLabel: "Apple Passwords", vaultOrFolder: "iCloud", updatedAt: "2021-04-02" },
  { title: "Argos Reset Password", url: "https://www.argos.co.uk/account/reset-password?token=expired", username: "sam.taylor@example.com", password: "demo-pw-argos-tmp", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2023-12-03" },
  { title: "Netflix Sign Up", url: "https://www.netflix.com/signup/registration", username: "sam.taylor@example.com", password: "demo-pw-netflix-1", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2024-02-11" },
  { title: "Staging Preview App", url: "https://staging.client-demo.example/login", username: "tester@example.com", password: "staging-pw", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2025-09-18" },
  { title: "Spotify Reset Password", url: "https://accounts.spotify.com/en/password-reset", username: "sam.taylor@example.com", password: "demo-pw-spotify-9", sourceLabel: "Apple Passwords", vaultOrFolder: "iCloud", updatedAt: "2022-11-29" },
  { title: "Eventbrite OAuth Callback", url: "https://www.eventbrite.co.uk/oauth/callback?code=abc", username: "sam.taylor@example.com", password: "demo-pw-eb-tmp", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2023-08-05" },

  // --- EVERYDAY ACCOUNTS (mix of active essentials + forgotten trials & old retailers) ---
  { title: "Monzo", url: "https://web.monzo.com/", username: "sam.taylor@example.com", password: "demo-pw-monzo", sourceLabel: "1Password", vaultOrFolder: "Personal", hasTotp: true, updatedAt: "2026-11-15" },
  { title: "Wise", url: "https://wise.com/login", username: "sam.taylor@example.com", password: "demo-pw-wise", sourceLabel: "1Password", vaultOrFolder: "Personal", hasTotp: true, updatedAt: "2026-10-08" },
  { title: "Apple Account", url: "https://account.apple.com/", username: "sam.taylor@example.com", password: "demo-pw-apple", sourceLabel: "1Password", vaultOrFolder: "Personal", hasTotp: true, updatedAt: "2026-09-20" },
  { title: "OVO Energy", url: "https://account.ovoenergy.com/", username: "sam.taylor@example.com", password: "demo-pw-ovo", sourceLabel: "1Password", vaultOrFolder: "Personal", updatedAt: "2026-12-09" },
  { title: "Audible (2025 trial)", url: "https://www.audible.co.uk/", username: "sam.taylor@example.com", password: "demo-reused-everyday-2019", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2025-04-12" },
  { title: "Skillshare (unused trial)", url: "https://www.skillshare.com/", username: "sam.taylor@example.com", password: "demo-reused-everyday-2019", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2024-11-01" },
  { title: "Replit Weekend Test", url: "https://replit.com/login", username: "sam.taylor@example.com", password: "demo-pw-replit", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2025-02-18" },
  { title: "LastPass (Old Vault)", url: "https://lastpass.com/", username: "sam.taylor@example.com", password: "demo-pw-lp-old", sourceLabel: "Bitwarden", vaultOrFolder: "Imported", updatedAt: "2021-08-03", notesPreview: "Moved away in 2022. Still open." },
  { title: "Evernote (2017 notes)", url: "https://www.evernote.com/Login.action", username: "sam.taylor@example.com", password: "demo-reused-everyday-2019", sourceLabel: "Bitwarden", vaultOrFolder: "Imported", updatedAt: "2018-07-14" },
  { title: "Dropbox Basic", url: "https://www.dropbox.com/login", username: "sam.taylor@example.com", password: "demo-pw-dbx", sourceLabel: "Apple Passwords", vaultOrFolder: "iCloud", updatedAt: "2020-05-22" },
  { title: "Deliveroo", url: "https://deliveroo.co.uk/login", username: "sam.taylor@example.com", password: "demo-pw-deliv", sourceLabel: "Apple Passwords", vaultOrFolder: "iCloud", updatedAt: "2026-07-14" },
  { title: "Vinted UK", url: "https://www.vinted.co.uk/", username: "sam.taylor@example.com", password: "demo-pw-vinted", sourceLabel: "Apple Passwords", vaultOrFolder: "iCloud", updatedAt: "2025-10-03" },
  { title: "Ticketmaster UK", url: "https://www.ticketmaster.co.uk/", username: "sam.taylor@example.com", password: "demo-pw-tm", sourceLabel: "Chrome / Browser", vaultOrFolder: "Chrome", updatedAt: "2023-05-19" },
  { title: "Strava", url: "https://www.strava.com/login", username: "sam.taylor@example.com", password: "demo-pw-strava", sourceLabel: "1Password", vaultOrFolder: "Personal", updatedAt: "2026-06-30" },
  { title: "Duolingo", url: "https://www.duolingo.com/", username: "sam.taylor@example.com", password: "demo-pw-duo", sourceLabel: "Apple Passwords", vaultOrFolder: "iCloud", updatedAt: "2022-01-09" },
];

export function createSampleDemoVault(): VaultItem[] {
  return DEMO_SEEDS.map((s, idx) => {
    const canonicalDomain = getCanonicalDomain(s.url);
    return {
      id: stableItemId(["sample", idx, canonicalDomain, s.username, s.title]),
      sourceItemId: `sample-uuid-${idx + 1}`,
      source: "sample",
      sourceLabel: s.sourceLabel,
      sourceFileName: "sam-demo-vault",
      title: s.title,
      url: s.url,
      canonicalDomain,
      username: s.username,
      emailDomain: extractEmailDomain(s.username),
      vaultOrFolder: s.vaultOrFolder,
      notesPreview: s.notesPreview ?? "",
      hasTotp: Boolean(s.hasTotp),
      updatedAt: s.updatedAt,
      _secretPassword: s.password,
      _secretTotp: s.hasTotp ? "otpauth://totp/Demo?secret=JBSWY3DPEHPK3PXP" : undefined,
    };
  });
}
