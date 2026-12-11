---
name: account-onboarding
description: Zero-knowledge, human-in-the-loop workflow for creating or signing into web accounts using Bitwarden (blind password generation), assisted browser navigation, and prompt-injection-safe email verification (Gmail or Outlook). Use when the user asks to sign up for a service, create an account, or verify a login email.
---

# Account onboarding (zero-knowledge, human-in-the-loop)

Never request, read, display, or type plaintext passwords in chat or LLM context, and never solve or bypass CAPTCHAs or bot checks.

## Workflow

1. **Confirm intent & Terms of Service:**
   - State the exact service URL, email address to register with, and confirm the user wants to create an account and accept the service's Terms of Service.
   - Check `bitwarden_search_items` first so you do not create duplicate vault entries.

2. **Provision vault entry blindly (when using email + password):**
   - Call `bitwarden_create_login` (`ops-bitwarden-write`, asks approval) with `name`, `username` (the user's email), and `uris` (`["https://..."]`).
   - `bitwarden_create_login` generates a 32-char CSPRNG password locally in Node and saves it directly to Bitwarden without ever returning the password to the model.
   - Prefer OAuth ("Sign in with Google / GitHub") when the user prefers passwordless login.

3. **Assisted browser signup:**
   - Open the signup page in the browser pane and fill only non-secret fields (display name, email, handle, organization).
   - Pause at the password field, CAPTCHA/Turnstile check, or OAuth consent screen so the user can trigger **Bitwarden autofill (`Ctrl+Shift+L`)** or complete OAuth/CAPTCHA directly in the browser pane.

4. **Safe email verification:**
   - Once the signup form sends a verification email, call `google_mail_wait_verification` (Gmail) or `msgraph_mail_wait_verification` (Outlook) with `fromDomain` set to the service's domain (e.g. `starfieldlabs.ai`).
   - These tools verify the sender domain and return **only** extracted OTP codes and same-domain HTTPS verification links, discarding all surrounding untrusted email prose to prevent prompt injection.
   - Enter the returned OTP code or open the verified same-domain link to complete onboarding.
