# Security

Keytidy handles files full of passwords, so this matters more than anything else in the project.

## Found a problem?

Please **don't** open a public issue. Email **hello@campfirelabs.co.uk** with

- what's wrong, and what someone could do with it
- the steps to see it for ourselves, using made up logins
- a suggested fix, if you have one.

Never send a real password or a real export file. We'll reply as soon as we can, and we're happy to credit you when the fix is out.

Fixes go into the [latest release](https://github.com/daviesadrian/keytidy/releases/latest), so please check you're using that one.

## How Keytidy protects your logins

- **It's set up not to send anything in the background.** The page carries a rule (`default-src 'none'; connect-src 'none'`) that tells your browser to block it. The build fails if that rule changes at all, or if the code contains any of the usual ways to send something out. That's a safety net and not a guarantee, so all the code is here for anyone to read.
- **Only our code can run.** The same rule names the exact fingerprint of the script, so nothing hidden in a file you load can run. Someone who rewrote the whole page could rewrite the rule too, which is why it's worth checking your download.
- **Passwords stay in the open page.** They're never saved in the browser and never logged. Keytidy finds matching passwords by comparing fingerprints of them in memory.
- **Files are treated as hostile.** There are size limits on everything it opens, and text from your files is made safe before it goes on the checklist or into a script. If something looks wrong, or there's far more in one than a password export should hold, it's left out completely. We test it with some made to freeze the page, but there may be tricks we haven't thought of.
- **Nothing is binned unless you say so.** Every login starts on Keep, and Keytidy never changes the file you gave it. The one tap buttons only bin a copy when the login you're keeping has everything the copy has, apart from its name, folder and settings like favourites. [How it works](README.md#how-it-works) says what counts as a copy. The 1Password script only shows its plan until you add `--apply`, and it archives items instead of deleting them. Nothing is touched unless its ID, name, username, website and the day it last changed all match what 1Password has now. The script never reads your passwords, so it can't check those. If a file has been tampered with, it could still be wrong about which password or note is inside a login, so only use an export you made yourself.

## What it can't protect you from

- Someone who can already get into your computer, or a browser extension that can read the pages you open. If you have extensions you don't trust, use a private window with them turned off.
- Export files left lying around. They're plain text, so delete them when you've finished.
- Opening an export or a clean file in a spreadsheet. The clean `.csv` files hold your logins exactly as they were, and a spreadsheet can change some of them or run them as a formula.
- A copy of Keytidy from somewhere else. Only download it from [our releases](https://github.com/daviesadrian/keytidy/releases), and check the fingerprint.
