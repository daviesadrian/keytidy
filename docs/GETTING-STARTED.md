# Getting started

Allow half an hour or so for a few hundred logins. You can stop and come back, because Keytidy remembers your choices. Keep the export files until you've finished, and add the same ones when you come back.

## 1. Open Keytidy

Download [`keytidy-offline.html`](https://github.com/daviesadrian/keytidy/releases/latest/download/keytidy-offline.html) and double-click it. It opens in your browser. Turn your Wi-Fi off now if you'd like to.

The example has 48 made up logins, so you can see how it works before you use your own.

## 2. Make a backup

Before you change anything, save an encrypted backup from your password manager if it has one. Keep it until you've finished and checked that everything works.

## 3. Export your passwords

Save each file somewhere that doesn't copy itself to iCloud, OneDrive or Google Drive. The file isn't protected, so anyone who opens it can read your passwords.

### Chrome

1. Go to `passwords.google.com`, or open Chrome's settings and choose **Autofill and passwords**, then **Google Password Manager**.
2. Choose **Settings**.
3. Beside **Export passwords**, choose **Download file**.

Brave works in much the same way. In Edge, open the menu, choose **Passwords**, then the three dots and **Export passwords**.

### Apple Passwords

1. Open the **Passwords** app on your Mac.
2. In the menu bar, choose **File**, then **Export All Passwords to File**.
3. Confirm, and choose where to save it.

### Bitwarden

1. In the web vault, choose **Settings**, then **Export**. In the desktop app, choose **Export** in the menu bar.
2. Choose **`.json`**, not the encrypted version. Keytidy can't open an encrypted one, because it never asks for your master password.

The `.csv` works too, but it leaves out cards, identities and passkeys.

### 1Password

1. In the desktop app, choose **File**, then **Export**, and pick your account.
2. Choose **1PUX**. It holds far more than the CSV.

### LastPass, Dashlane, Proton Pass, NordPass and Firefox

Look for **Export** in the settings and choose **CSV**. If the app isn't in English, switch it to English first, or Keytidy won't know which column is which.

## 4. Sort them

Drop your files onto **My passwords**. You can add several together, which is the best way to find copies spread across different apps.

Everything starts on **Keep**. Work through the piles and change the ones you want to.

- **Duplicates** can be cleared in one go when they're exact copies. The rest need a look, because they often have one copy with an old password. If the passwords differ, sign in to the website and find out which one works before you bin the other.
- **Old jobs** is worth a look with your old job in mind. Some of those accounts may not be yours to keep.
- **Junk** can hold real logins, such as one your browser saved on the sign-up page. Check it isn't your only one for that website.
- **Close account** is for accounts you've finished with. Close the account on the company's website, then bin the login.

## 5. Save your clean file

Choose **Save my clean file** at the bottom.

1. If you marked anything **Close account**, save the checklist.
2. Check [what the clean file leaves out](../README.md#what-comes-across-and-what-doesnt).
3. Save the file that suits your password manager.

## 6. Put it back and check

Importing adds logins. It doesn't replace what's already there. [Moving to another app](MOVING-MANAGERS.md) explains what to do for each one.

Sign in to your email, your bank and a few others with the imported logins. Once you're happy, choose **Clear everything** in Keytidy, delete the export files and the clean file, and empty the Bin.
