# Helping with Keytidy

Thanks for having a look. Bug reports, account closing links and code are all welcome.

## Ground rules

- **Keep it offline.** No calls to other services, no analytics, no fonts or scripts from anywhere else.
- **Keep it small.** Use what the browser already has before adding a package, so people can still read all of the code.
- **Never use real logins.** Test files need made up names, made up passwords and addresses like `example.com`.
- **Don't lose anyone's data.** If you change how a file is read or written, or what one tap can bin, add a test showing that 2FA codes, notes, and Bitwarden cards and notes all survive. If something can't be carried across, tell the person using it.

## Getting set up

You need [Bun](https://bun.sh/) 1.4.

```bash
bun install
bun run check
```

`bun run check` runs everything GitHub will run on your pull request, apart from the scans for leaked keys, unsafe code and packages with known problems. `bun audit` does that last one.

## Account closing links

They live in `packages/core/data/closureDirectory.ts`. Please link to the company's own page, use `https://`, and say in the notes what someone will find when they get there.

## Sending a change

Keep each pull request to one thing, and say what you changed and how you tested it. By sending it, you agree it can be shared under the [MIT Licence](LICENSE).
