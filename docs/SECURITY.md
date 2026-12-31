# Security

## Before the CRM goes on the internet

1. Use `https://` in `BASE_URL`. Cookies become secure, and administrators and Finance must set up two-step login.
2. Keep the encryption key apart from the data. Set `ENCRYPTION_KEY` to a long random text, or `ENCRYPTION_KEY_FILE` to a file outside the data folder. The live copy does not start without one of them.
   - A copy that already has data must keep its key: move `data/secret.key` to a protected folder and point `ENCRYPTION_KEY_FILE` at it.
3. Keep a copy of the key somewhere else. Without it, passports, bank details and files cannot be opened.
4. Change every demo password, or start empty.
5. Run the CRM under its own user account, and keep the server updated.
6. Optional: set `VIRUS_SCAN` to a scanner on the server, for example `clamdscan --no-summary`.
7. Have someone outside your company test the security before you sell it to others.

## What the CRM does by itself

- Checks what an uploaded file really is, removes place and camera details from pictures and refuses oversized ones.
- Refuses changes sent from another website.
- Asks for the password again, after 15 minutes, before exports, payouts, bank details, roles and keys.
- Holds a vendor's changed bank details until a second person approves.
- Tells a person about a sign-in from a new browser, with a link to sign out everywhere (by email when email is connected).
- Seals the audit log so that an edit or removal shows.
- Names each export after the person, reports unusual ones and asks approval for very large ones.

Settings, Security shows which points are still open on your copy.

## Changing the encryption key

Do this when someone who knew the key leaves, or it may have leaked. Stop the CRM and copy the data folder first.

```bash
NEW_ENCRYPTION_KEY='a long random text' node scripts/rekey.js
```

Then start the CRM with `ENCRYPTION_KEY` set to the new text.

## If something goes wrong

1. **Stop the harm.** Switch off the account (Staff), sign out its devices (Tracking), change API keys and passwords of connected services. If the server itself may be open, disconnect it.
2. **Keep the evidence.** Copy the data folder and server logs before changing anything.
3. **Find out what happened.** Look at the audit log and sign-in history. Settings, Security shows whether the audit log was altered.
4. **Recover.** Restore a backup from before the problem (see "Backups and health" in the README), change the encryption key, and require new passwords.
5. **Tell people.** Customers whose data was seen, your bank if payments are involved, and the authority your country's law names. A lawyer can say which.
6. **Fix the cause** and write down what you changed.

Practise a restore every three months on a spare computer. A backup that was never restored is only a hope.

## Reporting a weakness

Tell the owner of this repository privately. Do not open a public issue.
