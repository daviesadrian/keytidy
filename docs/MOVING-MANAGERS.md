# Moving to another app

Three rules save most people from trouble.

1. **Keep the old app** until you've signed in to your important accounts with the new one.
2. **Importing adds, it doesn't replace.** If you import a clean file into the app it came from, you'll have the old copies and the new ones.
3. **Check your passkeys one by one.** Most export files leave them out.

## Passkeys

Passkeys are the sign-ins that use your face or fingerprint. They aren't in the files that Chrome, Apple Passwords or the 1Password desktop app export. Bitwarden's `.json` does include them, and so does the clean `.json` that Keytidy makes from it.

If yours won't move, sign in to each website with your old app, open its security settings and add a new passkey with your new one. The 1Password apps for [iPhone, iPad and Android](https://support.1password.com/export/) can also hand passkeys straight to some other apps, without a file.

## Into Bitwarden

1. Save the **Bitwarden** file from Keytidy.
2. In Bitwarden's web vault, open the import page. [Bitwarden's guide](https://bitwarden.com/help/import-data/) shows where it is.
3. Choose **Bitwarden (json)** as the format and pick your file.

**Already use Bitwarden?** Importing won't replace what's there. If you only binned a few, it's safer to delete those by hand and skip the import. If there are a lot, do it in this order.

1. **Back up.** Export a `.zip (with attachments)` and check it opens, then save an encrypted backup too. Attached files aren't in a `.json`.
2. **Empty your vault.** Bitwarden can delete everything in it, folders and attached files included.
3. **Import** your clean file.
4. **Check** a few logins, then add back any attached files you need.

Logins shared with you by a company or a family aren't in your own export, so leave those where they are.

## Into 1Password

1. Save the **Apple CSV** from Keytidy, even if your logins didn't come from Apple.
2. In the 1Password desktop app, choose **File**, then **Import**, then **Safari**.
3. Pick your file and the vault you want it in.

1Password [can't open a plain Bitwarden `.json`](https://support.1password.com/import-bitwarden/), so don't use that one here. Its [help page for this route](https://support.1password.com/import-safari/) only promises that logins come across, so check your 2FA codes and notes are there before you delete the old app.

**Already use 1Password?** Don't import a clean file. Use the [script](../README.md#cleaning-up-inside-1password), which tidies your items where they are and keeps their extra details.

## Into Apple Passwords

1. Save the **Apple CSV** from Keytidy. It keeps your 2FA codes.
2. In the Passwords app on your Mac, choose **File**, then **Import Passwords from File**.

Apple Passwords only holds logins, so cards and notes from another app won't come across. If you delete old copies, check the **Deleted** list too.

## Into Chrome

1. Save the **Chrome CSV** from Keytidy.
2. Go to `passwords.google.com`, open **Settings** and choose **Import**.

Chrome's file can't hold 2FA codes. If your current app makes those codes for you, move them somewhere else first.

## When you've finished

Turn off password saving in the browser or app you've stopped using, or you'll soon have two piles again.
