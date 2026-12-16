# Form Check iPhone app

The iPhone app is the web app in `docs/` running inside a native iOS shell
([Capacitor](https://capacitorjs.com)). The analysis code is shared, so a fix to
the website is a fix to the app after `npx cap sync ios`.

What the app adds on top of the website:

- Its own icon, name and launch screen, and it works fully offline (the tracking
  models are bundled inside the app).
- **Save / Share video** opens the iPhone share sheet: *Save Video* puts the export in
  Photos; *Save to Files*, AirDrop and Messages work too. The report (.md/.json)
  buttons do the same.
- Picking a video offers the Photo Library, Take Video, or Files, with the
  permission messages Apple requires.
- iPhone only (no iPad build, so the App Store won't ask for iPad screenshots).
- **Form Check Pro** paywall: the first analysis is free, then $4.99/month or
  $29.99/year with a 7-day free trial (see step 6). Until the RevenueCat key is
  filled in, the app stays completely free. The website has no paywall.

Files: `capacitor.config.json` (app id, name, web folder), `package.json`
(Capacitor packages), `ios/` (the Xcode project), `docs/js/native.js` (save/share
inside the app).

## 1. Clean up the Mac (once)

1. **Xcode → Settings → Accounts.** Remove any Apple ID or team that isn't yours,
   then press **+** and sign in with *your* Apple ID.
2. **Keychain Access** (search it with Spotlight) → *My Certificates*: delete any
   "Apple Development" / "Apple Distribution" certificates that aren't in your name.
3. Optional: delete old projects and `~/Library/Developer/Xcode/DerivedData`.

## 2. Install the tools (once)

1. **Node.js 24 or newer** from <https://nodejs.org> (the "LTS" installer).
   Check in Terminal: `node -v` should print v24 or higher.
2. **Xcode 16 or newer** from the Mac App Store, opened once so it finishes installing.
3. **Git**: run `git --version` in Terminal; if it asks to install the command line
   tools, say yes.

## 3. Run it on your iPhone (free, no developer account needed)

In Terminal:

```sh
git clone https://github.com/mydarchives/Form-check.git
cd Form-check
npm install
npx cap sync ios
npx cap open ios
```

Xcode opens the project. Then:

1. Click **App** at the top of the left sidebar → target **App** → **Signing & Capabilities**.
2. **Team:** pick your name ("Personal Team").
3. **Bundle Identifier:** change `com.formcheck.app` to something only you own, e.g.
   `com.yourname.formcheck`. Put the same value in `capacitor.config.json` (`appId`).
   You can't change it after the app is on the App Store.
4. Plug in your iPhone with a cable, unlock it and tap **Trust**.
5. On the iPhone: **Settings → Privacy & Security → Developer Mode → On** (it restarts).
6. In Xcode's top bar, pick your iPhone as the run destination and press **▶ Run**.
7. First time only, on the iPhone: **Settings → General → VPN & Device Management** →
   your Apple ID → **Trust**. Then open Form Check.

With a free Apple ID the app stops opening after 7 days; press Run again to renew it.
A paid developer account removes that limit.

## 4. After any change to the website code

```sh
git pull
npx cap sync ios
```

then press **▶ Run** in Xcode again.

## 5. TestFlight and the App Store

1. Join the **Apple Developer Program** ($99/year) at
   <https://developer.apple.com/programs/enroll/> with your own Apple ID
   (as an individual, or as your company if you set up an LLC; that needs a free
   D-U-N-S number and takes longer).
2. Apply for the **App Store Small Business Program** (15% commission instead of 30%).
3. In **App Store Connect** (<https://appstoreconnect.apple.com>) → *Apps* → **+** → New App:
   platform iOS, name, the bundle id from step 3.3, SKU (anything, e.g. `formcheck1`).
4. In Xcode: top bar destination **Any iOS Device (arm64)** → **Product → Archive** →
   **Distribute App → App Store Connect → Upload**.
5. **TestFlight** tab in App Store Connect: add yourself and testers (up to 10,000
   by email or a public link). No full review needed for your own team.
6. For the public App Store you also need:
   - a **privacy policy URL**: <https://mydarchives.github.io/Form-check/privacy.html>
     (if you move the website, update it there and in `docs/js/purchases.js`),
   - **App Privacy** answers: videos and results are not collected. Because of the
     subscription, declare **Purchases → Purchase History** (used for App Functionality,
     not for tracking); RevenueCat's "App Privacy" guide lists the exact answers,
   - screenshots for a 6.9-inch iPhone (1320 × 2868),
   - a description, keywords, support URL, age rating,
   - review notes explaining how to try it (a short sample video helps).
7. **Submit for Review**. It usually takes 1–3 days.

Every new version: bump **Version** (e.g. 1.1) or **Build** number in Xcode
(target App → General), then Archive and upload again.

## 6. Subscriptions: Form Check Pro

The paywall code is done (`docs/js/purchases.js`). It needs the products set up in
App Store Connect and RevenueCat (free until you make $2,500/month, then 1%).

**App Store Connect**

1. **Business** (top menu): accept the **Paid Apps Agreement** and fill in bank and
   tax details. Subscriptions don't work, even for testing, until this is active.
2. Your app → **Monetization → Subscriptions** → create a group called `Form Check Pro`,
   then two subscriptions in it:

   | Reference name | Product ID | Duration | Price |
   |---|---|---|---|
   | Pro Yearly | `formcheck_pro_yearly` | 1 year | $29.99 |
   | Pro Monthly | `formcheck_pro_monthly` | 1 month | $4.99 |

   For each one: **Introductory Offers → +** → *Free*, *1 week*, all countries.
   Add a display name and description ("Unlimited form checks") and a review
   screenshot (a screenshot of the paywall is fine).
3. **Users and Access → Integrations → In-App Purchase** → generate a key and download
   the `.p8` file (you can download it only once; keep it safe).

**RevenueCat** (<https://app.revenuecat.com>)

1. Create a project → **Apps → + App Store app**: bundle id from step 3.3, upload the
   `.p8` key with its Key ID and Issuer ID.
2. **Product catalog → Products**: import both subscriptions.
3. **Entitlements → +** with identifier `pro`; attach both products.
4. **Offerings**: the `default` offering with two packages: *Annual* → yearly product,
   *Monthly* → monthly product.
5. **API keys**: copy the public **iOS** key (starts with `appl_`) into `RC_IOS_KEY`
   at the top of `docs/js/purchases.js` (it is meant to be public), then
   `npx cap sync ios`.

**Xcode**: target App → **Signing & Capabilities → + Capability → In-App Purchase**.

**Testing purchases without paying**

1. App Store Connect → **Users and Access → Sandbox → +** to create a test Apple ID
   (use an email address you don't use for a real Apple ID).
2. On the iPhone: **Settings → App Store → Sandbox Account** → sign in with it.
3. Run the app from Xcode, analyze one video (free), then a second one: the paywall
   appears and "buying" costs nothing. In the sandbox, time runs fast (a week's trial
   lasts a few minutes, a year about an hour).
4. To see the free analysis again, delete the app from the phone and run it again.
