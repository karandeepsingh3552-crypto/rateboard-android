# Rate Board for Android

Checks prices on Amazon, Flipkart, Croma, Reliance Digital, Apple, Zepto and Blinkit **on the phone itself**,
in the background, and alerts that phone. No computer or server needed. Each phone has its own model list
and settings.

## Installing on a phone
1. Open the **Releases** page of this repository and download `RateBoard.apk` from "Rate Board (latest)"
   (or download it on a computer and send it on WhatsApp).
2. Open the file on the phone. If Android asks, allow installing apps from this source.
3. Open Rate Board and allow notifications.
4. **Settings > This phone > Background checking > Allow**, so Android does not stop checking.
5. **Settings > Pincode and sign-in**: open each site once and set your delivery pincode.
6. **Products > Import**: choose the team's Excel file, or add models one by one.

## Sharing the model list with the team
Products > **Export to Excel and share** > WhatsApp. Each person imports the file on their phone.
Models with the same name are updated, not added twice.

## Alerts
* **Price drops and restocks**: a normal notification when a site becomes the lowest in-stock price.
  Tap it to open the deal on the shop's site or app.
* **Urgent big drops**: rings with the phone's **alarm sound** until opened, for rare drops (15%+ below the
  usual price by default), target prices and price errors.

## Battery and data
Each check opens one product page (images are skipped). Hot models every 3 minutes, others every 15.
Several phones checking the same models means more visits to each site and more robot checks, so split the
models between phones or check less often.

## How it is built
* `app/src/main/assets/app/core.js`: reading a page, offers, delivery, final price, profit (ported from the
  desktop Rate Board and checked against it on real page samples)
* `engine.js`: the background checker's decisions and alerts
* `extract.js`: runs inside each product page and hands its text back
* `index.html`, `local.js`, `xlsx.js`: the screen, phone storage and Excel files
* `java/com/lokidom/rateboard/`: the Android parts (background service with a hidden browser, notifications,
  files)

## Updates (no uninstalling)
Every push to `main` builds on GitHub Actions and publishes to the `latest` release:
* `rb-web.json`: the app's screens and checker. Phones download it by themselves (on opening the app, and every
  6 hours in the background) and show **Update ready, Restart**. Nothing is reinstalled; models and settings stay.
  If a new version fails to start, the phone goes back to the previous one by itself.
* `RateBoard.apk`: the full app. Only when the Android (Java) part changes, raise the number in `NATIVE_VERSION`;
  phones then show **Install**, which installs over the old app and keeps all data.
Settings > This phone > App version shows the build and has **Check for updates**.
The signing key is kept only in the repository's encrypted secrets (`RB_KEYSTORE_B64`, `RB_KEYSTORE_PASSWORD`).
