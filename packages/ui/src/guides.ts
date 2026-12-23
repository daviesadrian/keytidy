export interface ExportGuide {
  id: string;
  label: string;
  steps: string[];
  tip: string;
}

/** Where the export button is in each app. */
export const EXPORT_GUIDES: ExportGuide[] = [
  {
    id: "chrome",
    label: "Chrome or Edge",
    steps: [
      "Go to passwords.google.com and choose Settings.",
      "Beside Export passwords, choose Download file.",
      "Drop that file in the box above.",
    ],
    tip: "Brave is much the same. In Edge, open the menu, choose Passwords, then the three dots and Export passwords.",
  },
  {
    id: "apple",
    label: "Apple Passwords",
    steps: [
      "Open the Passwords app on your Mac.",
      "In the menu bar at the top, choose File, then Export All Passwords to File.",
      "Drop that file in the box above.",
    ],
    tip: "This one has your 2FA codes in it too, which are the 6 digit numbers some websites ask for when you sign in.",
  },
  {
    id: "bitwarden",
    label: "Bitwarden",
    steps: [
      "On the Bitwarden website, choose Settings, then Export. In the desktop app, choose Export in the menu bar.",
      "Pick .json, and leave the encrypted one alone. Keytidy can't open that.",
      "Drop that file in the box above.",
    ],
    tip: "The .json has your cards, notes and passkeys in it as well. Files you've attached to a login aren't in there, so save those separately.",
  },
  {
    id: "1password",
    label: "1Password",
    steps: [
      "In the 1Password desktop app, choose File, then Export, and pick your account.",
      "Choose 1PUX, which holds more than the CSV.",
      "Drop that file in the box above.",
    ],
    tip: "If you're staying with 1Password, there's a way to tidy it up without importing anything. You'll see it when you save.",
  },
  {
    id: "other",
    label: "Something else",
    steps: [
      "Look for Export in the app's settings and choose CSV. Keytidy can read the ones from LastPass, Dashlane, Firefox, NordPass and Proton Pass.",
      "Drop that file in the box above.",
    ],
    tip: "If Keytidy can't read a file safely, it leaves it out and tells you why.",
  },
];
