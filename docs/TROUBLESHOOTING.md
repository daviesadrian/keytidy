# Help and troubleshooting

### Keytidy says my Bitwarden file is encrypted

Export it again and choose the plain `.json`. Keytidy can't open an encrypted one, because it never asks for your master password. Delete the plain file when you've finished.

### Keytidy left my file out

It does that when it can't be sure of reading every password correctly. The message says why. These are the usual reasons.

- **There's no column headed password.** Your app may be in another language, so switch it to English and export again. Keeper's `.csv` has no headings at all, so Keytidy can't read that one.
- **Some characters can't be read, a quote mark is in the wrong place, or a row has slipped.** This often happens after a file has been opened and saved in a spreadsheet. Export it again and leave it as it is.

### Nothing showed up from my file

Keytidy reads `.csv`, Bitwarden `.json` and 1Password `.1pux` files, up to 25 MB and 20,000 logins between all the ones you have open. A `.1pux` can be up to 50 MB if the rest is attachments. For any other app, export a `.csv`. If that doesn't work, [open an issue](https://github.com/daviesadrian/keytidy/issues/new/choose) and tell us which app it came from and the names of the columns in the top row. Please don't send the file.

### My 2FA codes are missing

You probably used the Chrome file, which has nowhere to put them. Go back and save the Bitwarden or Apple file.

### My passkeys didn't come across

Most export files leave them out. [Moving to another app](MOVING-MANAGERS.md#passkeys) explains what you can do.

### I've got two of everything after importing

Importing adds to what's there. Delete the old copies once you've checked the new ones work.

### Deleted passwords came back in Apple Passwords

Look in the **Deleted** list in the Passwords app and clear it there too. Give your other devices a few minutes to catch up.

### The 1Password script says there's no vault with that name

Make the vault in 1Password first, with exactly the same name, then run the script again. It won't have changed anything.

### The 1Password script left some alone

If it says a login isn't the same as what 1Password has now, it's been changed, moved or archived since your export. You'll see that for the ones it's already done if you run it twice. Export again and make a new script. If it says that about every login, update `op` and try again, because an old version may not list everything it checks. It can also happen with logins that were made or changed using `op` itself. Making a small change to one in the 1Password app may put that right, and then you'll need a new export.

It also leaves a login alone when archiving it could leave you without it. Either the matching copy you're keeping is only in another app or an older export, or it's been changed or gone from 1Password since, or you're keeping the same item from another export. If you still want it gone, make sure the right login is in 1Password, then archive the old one there yourself.

### A password has `&amp;` in it

Some apps, LastPass included, write `&` that way when they export. Keytidy leaves it alone, because it can't tell which one is right. If the login won't work, change `&amp;` back to `&`.

### The 1Password script says `op` isn't installed

Install [1Password's command line tool](https://developer.1password.com/docs/cli/get-started/), then turn on **Integrate with 1Password CLI** in the 1Password app's **Developer** settings.

### I binned the wrong one

Press `Z` to undo. If you've already saved your clean file, change your choice and save it again. If you've already run the 1Password script, open **Archive** in 1Password and restore it.

### I closed the page. Are my choices gone?

No. Open the same Keytidy file in the same browser and drop in the same exports. Your choices come back. If you had several open, add all of them before you bin anything else, because what you binned stays on Keep until they're all there. A new export counts as a new file, so it starts with everything on Keep. They won't if you use a private window, clear your browser's data or choose **Clear everything**.

### Can I use it on my phone?

It'll open, but exporting and importing is much easier on a computer.

### Can you get a password back for me?

Sorry, no. We never see your logins. Your backup or your password manager's own bin is the place to look.

### I'm still stuck

[Open an issue](https://github.com/daviesadrian/keytidy/issues/new/choose), or email hello@campfirelabs.co.uk. Please never send a password or an export file.
