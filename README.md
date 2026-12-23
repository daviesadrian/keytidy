# Keytidy

**Tidy up your saved passwords on your own computer. Free, open source, and it works with the Wi-Fi off.**

[Download Keytidy](https://github.com/daviesadrian/keytidy/releases/latest/download/keytidy-offline.html), [try it on our website](https://campfirelabs.co.uk/keytidy/) or [read how to get started](docs/GETTING-STARTED.md). There's also help with [moving to another app](docs/MOVING-MANAGERS.md) and [when something goes wrong](docs/TROUBLESHOOTING.md).

![Keytidy showing three copies of the same Amazon login, with Keep, Move, Close account and Bin beside each one](docs/images/keytidy.png)

Most of us have hundreds of old logins spread across Chrome, an iPhone, a password manager and a job we left years ago. Keytidy puts them all on one page, spots the copies and the junk, and lets you decide what happens to each one. Then it gives you a clean file to put back.

It's a single web page that you save to your computer. There's no account, no server and nothing to install.

- [How it works](#how-it-works)
- [Before you start](#before-you-start)
- [What comes across and what doesn't](#what-comes-across-and-what-doesnt)
- [How to check it's really offline](#how-to-check-its-really-offline)
- [What Keytidy saves](#what-keytidy-saves)
- [Cleaning up inside 1Password](#cleaning-up-inside-1password)
- [Build it yourself](#build-it-yourself)
- [Your responsibility](#your-responsibility)
- [Who made this](#who-made-this)

## How it works

1. **Download the page.** Save [`keytidy-offline.html`](https://github.com/daviesadrian/keytidy/releases/latest/download/keytidy-offline.html) and double-click it. It opens in your browser. We've tested it on a Mac in Chrome and in the engine Safari runs on. We haven't tried Firefox, Edge, Windows, a phone or anybody's real password file yet. There's a made up example inside, so you can have a play before you use your own logins.
2. **Export your passwords.** Your browser or password manager can save them to a file. Keytidy shows you where the button is. Drop in one file, or several from different apps.
3. **Go through the piles.** Keytidy sorts everything into four.
4. **Save your clean file.** Import it into your password manager, check it worked, then delete the export files.

### The four piles

| Pile | What's in it |
| :--- | :--- |
| **Duplicates** | The same website and username saved more than once. Keytidy tells you whether the passwords match, and what else is in each one. |
| **Old jobs** | Logins using a work email address, or kept in a work folder. |
| **Junk** | Sign-up pages, password reset links, test sites and your router. Some could be your only login for that site, so have a look first. |
| **Everyday** | Everything else. |

Keytidy can bin exact copies in one go. It only does that when the login you're keeping is for the same website, username, password and 2FA code, and has everything else the copy holds, notes and passkeys included. If a copy has anything extra, it stays, and you decide. The name, the folder and settings like favourites can be different, because each app has its own. So can the page, if it's only a sign in page. Capital letters in a username are ignored, and so are the parts of an address that only say where you came from or where to go next. An address like `portal.example/company-a` counts as something extra, and so does one with a username or password in it.

There's also a filter for weak passwords, and for passwords you've used on more than one website.

### The four choices

| Choice | What happens |
| :--- | :--- |
| **Keep** | It goes into your clean file. Everything starts here, so nothing is binned unless you say so. |
| **Move** | It goes into your clean file with a note of the folder or vault you want it in. |
| **Close account** | It stays in your clean file, and goes on a checklist of accounts to close. |
| **Bin** | It's left out of your clean file. |

Deleting a saved password doesn't close the account behind it. The company still has your details. For 102 well known services, Keytidy has a link to the page where you close the account, with a note on how easy it is. Companies move these pages around, so [tell us](https://github.com/daviesadrian/keytidy/issues/new/choose) if one stops working.

### Shortcuts

| Key | What it does |
| :---: | :--- |
| `↑` `↓` | Previous or next login |
| `K` `M` `C` `B` | Keep, Move, Close account, Bin |
| `1` to `4` | Switch pile |
| `/` | Search |
| `Z` | Undo |

The first press only shows you which login is marked, and it does the same if you've scrolled away from it. Press again to choose.

## Before you start

An export file has every password you own in plain, readable text. Anyone who opens it can read them. So please do these five things.

1. **Keep a backup** until you've finished and checked everything. Most password managers can make an encrypted one.
2. **Save the export somewhere that doesn't sync.** On a lot of computers the Desktop and Documents folders copy themselves to iCloud or OneDrive. Don't open it in a spreadsheet either, because that can change what's in it.
3. **Turn the Wi-Fi off** while you work, if you'd like to be sure.
4. **Test the clean file.** Import it, then sign in to your email, your bank and a few others before you delete anything.
5. **Delete the export files** when you're done, and empty the Bin.

Importing adds logins to your password manager. It doesn't replace the ones already there, so the old copies stay until you remove them. [Moving to another app](docs/MOVING-MANAGERS.md) goes through this for each one.

## What comes across and what doesn't

Password managers store different things, and a clean file can't always hold all of them. This is what to expect. If you're staying with 1Password, use [the script](#cleaning-up-inside-1password), which works on your items where they are.

| Clean file | What's in it | What's left out |
| :--- | :--- | :--- |
| **Bitwarden `.json`** from a Bitwarden export | Everything in your export, including cards, notes, extra fields and passkeys | File attachments, because Bitwarden doesn't put them in a `.json` |
| **Bitwarden `.json`** from any other file, such as 1Password, Apple or Chrome | Name, one web address, username, password, notes, 2FA code, and the folder or vault it was in | Everything else, including extra web addresses, extra fields, old passwords, tags, attachments, archived items, cards and secure notes |
| **Apple `.csv`** | Name, one web address, username, password, notes and 2FA code | Everything else, folders included |
| **Chrome `.csv`** | Name, one web address, username, password and note | Everything else, folders and **2FA codes included** |

**2FA codes** are the six digit codes that change every 30 seconds. If your password manager makes them for you, don't use the Chrome file, or you'll lose them.

**Passkeys** are the sign-ins that use your face or fingerprint in place of a password. They aren't in the files that Chrome, Apple Passwords or the 1Password desktop app export. Bitwarden's `.json` does include them. If you're switching apps, keep the old one until each passkey works in the new one.

### Files Keytidy can read

| From | File |
| :--- | :--- |
| Chrome, Edge, Brave, Firefox | `.csv` |
| Apple Passwords and Safari | `.csv` |
| Bitwarden | `.json` (not encrypted), or `.csv` |
| 1Password | `.1pux` |
| LastPass, Dashlane, Proton Pass, NordPass | `.csv` |

If something in a file looks wrong, Keytidy leaves the whole file out and tells you why. It can't spot every mistake, so check a few logins look right before you carry on. If a file has columns it doesn't know, it tells you which ones won't be carried over.

## How to check it's really offline

Please don't take our word for it. Here are three ways to check.

**Turn your Wi-Fi off.** Everything still works.

**Watch it.** Open your browser's developer tools (`F12` on Windows, `Cmd + Option + I` on a Mac), choose the Network tab and use Keytidy. Nothing gets sent.

**Read the rule at the top of the file.** Open `keytidy-offline.html` in a text editor. Near the top there's a line called `Content-Security-Policy`. It's an instruction to your browser, and it includes `connect-src 'none'`, which stops the page sending or fetching anything in the background. It also names the exact code that's allowed to run. Someone who changed the file could change that line too, so check your download as well.

The only way out of the page is a link you click yourself, such as a page for closing an account. Clicking one opens that website in a new tab, the same as any other link. Your logins aren't passed along with it.

### Check your download

Each [release](https://github.com/daviesadrian/keytidy/releases) lists a SHA-256 fingerprint for the file. If yours matches, it's the same file we published.

```bash
# Mac
shasum -a 256 ~/Downloads/keytidy-offline.html

# Linux
sha256sum ~/Downloads/keytidy-offline.html
```

```powershell
# Windows
Get-FileHash $HOME\Downloads\keytidy-offline.html
```

## What Keytidy saves

Your passwords, 2FA codes and notes are only ever held in the open page. Close the tab and they're gone.

So you can take a break and come back, your browser remembers the choices you've made. It saves a scrambled code for each login with the choice beside it, codes for the files you had open, and the name of any folder you typed. The codes are worked out from the whole export file, and they can't be turned back into a login. It never saves a password, a username or a website. **Clear everything** wipes the lot.

Your choices only come back for the same files, so a newer export starts fresh. If you had several open when you binned something, add all of them again before you bin anything else. Until you do, that login goes back to Keep, because the copy you were keeping might be in the missing one. If you carry on without it, you'll need to choose those again.

The files you download are different. A clean `.json` or `.csv` has your passwords in it, because your password manager needs them. The checklist and the 1Password script have names, usernames and websites in them, but no passwords. Some web addresses have a username, a password or other details inside them, and those are left out. The one thing Keytidy can't spot is a password somebody has saved in the wrong place, such as the name, username or website box. So have a look before you share either of them.

## Cleaning up inside 1Password

If you're staying with 1Password, you don't need to export and import. Keytidy can write a short script for [1Password's own command line tool](https://developer.1password.com/docs/cli/) that tidies the items where they are.

```bash
# Shows you the plan and changes nothing
bash ~/Downloads/keytidy-1password-cleanup.sh

# Does it
bash ~/Downloads/keytidy-1password-cleanup.sh --apply
```

- Anything you binned goes to 1Password's **Archive**. You can restore it whenever you like.
- Anything you moved is copied to the new vault and the original goes to **Recently Deleted**, where 1Password keeps it for 30 days. That's how 1Password does every move. The new vault may be shared with other people, so check who can see it.
- It only touches logins that came from your 1Password export, and it checks each one with 1Password first. If the ID, name, username, website and the day it last changed don't all match, it leaves that login alone and tells you. It also leaves out any with no name in 1Password, or with an odd address where there's no telling which website it's for.
- It won't archive a login if the matching copy you're keeping is only in another app, such as Chrome, or has gone from 1Password since your export. It tells you when it leaves any.
- If the same item is in an old export and a new one, it's left alone unless you've binned or moved both. Only the newest one counts as what 1Password holds now.
- It never reads your passwords, so it can't check those. If you've changed any logins since your export, export again before you run it. It leaves alone any with a new date, but it can miss one you changed twice in a day.
- It checks that each new vault exists before it changes anything, so make those in 1Password first.
- If one login fails, it carries on with the rest and gives you a list at the end.

Please read the plan before you use `--apply`. The script is new, and we've tested it with made up logins and a stand-in for 1Password's tool, not on a real account yet. So start small. Bin one login you don't need, run it, and check it's in your Archive before you do the rest.

## Build it yourself

You need [Bun](https://bun.sh/) 1.4.

```bash
git clone https://github.com/daviesadrian/keytidy.git
cd keytidy
bun install
bun run check
```

`bun run check` runs the type checks, the style checks and the tests, builds the page, and then checks the finished file for the usual ways a page can send something out. That catches mistakes. It can't prove the code is safe, so have a read of it too. You'll find it at `dist/keytidy-offline.html`.

| Folder | What's inside |
| :--- | :--- |
| `packages/core/src/parsers` | Reads each kind of export file |
| `packages/core/src/triage` | Sorts logins into piles and finds duplicates |
| `packages/core/src/exporters` | Writes the clean files, the checklist and the 1Password script |
| `packages/core/data` | The list of places to close an account |
| `packages/ui` | What you see on the page |
| `apps/offline-html` | Puts it together into one file |
| `scripts` | Builds the file and checks it |

React draws the page, and a small package called tldts knows where one website's address ends and another begins. Reading files, comparing passwords and writing clean files is all code in this repo, so you can read every line of it.

Would you like to help? [CONTRIBUTING.md](CONTRIBUTING.md) has the details. New account closing links are always welcome.

## Help

- [Getting started](docs/GETTING-STARTED.md) has the export steps for each app.
- [Moving to another app](docs/MOVING-MANAGERS.md) covers switching password manager.
- [Help and troubleshooting](docs/TROUBLESHOOTING.md) has answers to common problems.
- Something broken, or got an idea? [Open an issue](https://github.com/daviesadrian/keytidy/issues/new/choose). Issues are public, so please never post a real password or an export file.
- Found a security problem? Please [tell us privately](SECURITY.md).

## Your responsibility

Keytidy is free, and you use it at your own risk.

- **It comes as it is.** We've tested it carefully with made up logins, but we can't promise it's free of mistakes, that it suits what you need, or that it will read every file from every app.
- **You decide what to keep, move, close or bin.** Check your clean file before you delete anything, and keep a backup until you have. Nobody at Campfire Labs can see your logins, so we can't get them back for you.
- **Your files are yours to look after.** That includes your exports, your clean files and the computer you use.
- **Only use it for logins you're allowed to handle.** If any belong to an employer or a client, follow their rules.
- **Closing an account is between you and that company.** Their pages and rules can change without us knowing.
- **It isn't professional security advice.**

We aren't responsible for loss that comes from what you choose to bin or delete, from not keeping a backup, from a file you lose or share, or from another company's app or website. Keytidy is free, so we also can't cover a mistake in it that we didn't know about and couldn't reasonably have spotted. This applies to Campfire Labs Ltd and to anyone who has contributed. We don't limit our responsibility for death or injury caused by our carelessness, for fraud, or for anything else the law says we can't limit.

The [licence](LICENSE) has the standard open source wording. It doesn't take away rights you have by law.

## Licence

Keytidy is open source under the [MIT Licence](LICENSE). You can use it, change it and share it, as long as you keep the licence with it. © 2026 [Campfire Labs Ltd](https://campfirelabs.co.uk/).

Some of the account closing links come from [JustDeleteMe](https://github.com/jdm-contrib/jdm), the list of website endings comes from the [Public Suffix List](https://publicsuffix.org/), and most of the icons come from [Lucide](https://lucide.dev/). Credits for other people's work are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Keytidy isn't connected to or endorsed by Google, Apple, Bitwarden, 1Password or any other company it mentions. Their names belong to them.

## Who made this

[Campfire Labs](https://campfirelabs.co.uk/) is a small studio in Swansea that builds apps and websites. Keytidy is one of our free tools, and you can see [everything else we've made](https://campfirelabs.co.uk/products/), such as a [free website check](https://campfirelabs.co.uk/vela/).

Got a fiddly job at work that needs a tool like this? [Tell us about it](https://campfirelabs.co.uk/work-with-us/).
