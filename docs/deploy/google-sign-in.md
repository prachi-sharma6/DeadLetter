# Sign in with Google

DeadLetter can offer **Continue with Google** on the sign-in and sign-up pages. It uses the standard OpenID Connect
authorization code flow with PKCE, asks Google only for the basic `openid email profile` scopes, and needs no extra
library. Until both settings below are set, the button stays hidden and nothing changes.

| Setting                               | Where it comes from                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| `GOOGLE_CLIENT_ID`                    | Google Cloud → Google Auth Platform → Clients (ends in `.apps.googleusercontent.com`) |
| `GOOGLE_CLIENT_SECRET`                | The same client (secret: enter it only in the Render dashboard)                       |
| `SUPPORT_EMAIL` (optional)            | An inbox you read; shown on the Privacy Policy and Terms pages                        |
| `GOOGLE_SITE_VERIFICATION` (optional) | Search Console HTML-file name, only if Google asks you to prove you own the site      |

The pages Google asks for already exist in the app:

- Home page: `https://deadletter.onrender.com`
- Privacy policy: `https://deadletter.onrender.com/privacy`
- Terms of service: `https://deadletter.onrender.com/terms`
- Redirect URI (callback): `https://deadletter.onrender.com/api/auth/google/callback`

No billing account or card is needed for any of these steps.

## 1. Create a Google Cloud project

1. Open [console.cloud.google.com](https://console.cloud.google.com) and sign in.
2. Project picker (top bar) → **New project**. Name: `DeadLetter`. Organization: _No organization_ is fine. **Create**.
3. Make sure the new project is selected in the project picker.

## 2. Set up the consent screen (Google Auth Platform)

1. Menu → **APIs & Services** → **OAuth consent screen** (this opens the **Google Auth Platform**). Click **Get started**.
2. **App information**: App name `DeadLetter`; User support email: your email. **Next**.
3. **Audience**: **External**. **Next**.
4. **Contact information**: your email. **Next**, tick the user data policy box, **Continue**, **Create**.
5. **Branding** (left menu):
   - Application home page: `https://deadletter.onrender.com`
   - Application privacy policy link: `https://deadletter.onrender.com/privacy`
   - Application terms of service link: `https://deadletter.onrender.com/terms`
   - Authorized domains: **Add domain** → `deadletter.onrender.com`
     (`onrender.com` is a public suffix, so your own subdomain is the domain Google expects).
   - Leave **App logo** empty: a logo makes Google review the app before it shows, which is not needed here.
   - **Save**.
6. **Data Access**: nothing to add. Without extra scopes the app gets only `openid`, email and profile, which are
   non-sensitive and need no review.
7. **Audience** → **Publish app** → **Confirm**, so the status is **In production**. (In _Testing_, only listed test
   users can sign in, and their sign-in expires after 7 days.)

## 3. Create the OAuth client

1. **Clients** (left menu) → **Create client**.
2. Application type: **Web application**. Name: `DeadLetter web`.
3. **Authorized JavaScript origins**: `https://deadletter.onrender.com`
4. **Authorized redirect URIs** (must match exactly, no trailing slash):
   - `https://deadletter.onrender.com/api/auth/google/callback`
   - `http://localhost:4000/api/auth/google/callback` (only if you also want it on your computer)
5. **Create**. Copy the **Client ID**, and copy or download the **Client secret** right away: Google shows the secret only
   once. Keep it out of chat, git and screenshots.

## 4. Add the settings to Render

1. Render dashboard → the `deadletter` service → **Environment**.
2. Add `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` with the values from step 3, and `SUPPORT_EMAIL` if you want a
   contact address on the legal pages.
3. **Save, rebuild, and deploy**. The app refuses to start if only one of the two Google values is set.

For local development, put the same two values in `.env` (and use the localhost redirect URI from step 3.4).

## 5. Check that it works

1. `https://deadletter.onrender.com/api/client-config` shows `"googleSignIn": true`.
2. Open `/login` in a private window: **Continue with Google** appears above the email form.
3. Sign in with a Google account. A new account lands in the dashboard with its own workspace, email already verified,
   and no password (the user can set one later on the Account page).

## How accounts are matched

- A Google account that signed in before is matched by its Google ID.
- Otherwise, if Google says the email is verified and an account with that email exists, the two are linked. If that
  account had **never verified** its email, someone else may have registered the address first, so its password is
  removed and its other sessions are signed out: only the real inbox owner gets in.
- Otherwise a new account is created.
- A Google account with an unverified email is refused, and so is an email already linked to a different Google account.

## Troubleshooting

| What you see                                        | Cause and fix                                                                                                                                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Google page: `Error 400: redirect_uri_mismatch`     | The redirect URI in step 3.4 differs from `APP_ORIGIN` + `/api/auth/google/callback`. Fix it in the client.                                                                                                  |
| Google page: `Access blocked` / `403 access_denied` | The app is still in **Testing** and the account is not a test user: publish it (step 2.7).                                                                                                                   |
| Back on `/login` with "not available"               | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are not set on the running service.                                                                                                                              |
| Back on `/login` with "expired"                     | The attempt took over 10 minutes, or cookies are blocked for the site. Try again.                                                                                                                            |
| Google asks you to verify domain ownership          | Search Console → add `https://deadletter.onrender.com` → **HTML file** method. Put the file name it gives (e.g. `google1a2b3c4d5e6f7a8b.html`) in `GOOGLE_SITE_VERIFICATION`, deploy, then click **Verify**. |

## Removing it

Delete the two settings in Render and redeploy: the button disappears. Accounts created with Google keep working if
their owners set a password (Account page, or **Forgot your password?**).
