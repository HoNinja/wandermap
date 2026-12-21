# WanderMap — cloud maps and shared travel bookmarks

WanderMap is a mobile-first installable web app for saving restaurants, cafés, attractions and other places found in travel Reels. This version adds Google sign-in, Cloud Firestore sync, multiple maps, invitation links and owner/editor/viewer permissions.

## What's included

- Interactive map with category pins, saved-place list and trip collections.
- Smart Instagram Reel import: checks public metadata first, then can retrieve an accessible public Reel via Apify and analyse its transcript/video with Gemini.
- Manual place search, notes, original Reel links, duplicate checks and Google Maps directions.
- Firebase Authentication with Google sign-in.
- Cloud Firestore storage and real-time updates across signed-in devices.
- Multiple cloud maps per account.
- Shareable invitation links (valid for 7 days).
- Three access levels:
  - **Owner:** can edit the map, invite people, change member access and remove members.
  - **Editor:** can add, edit and remove places and create trip collections.
  - **Viewer:** can view the map and places but cannot change them.
- Local browser cache and JSON export/import backup.

## Firebase setup

### Important: keep WanderMap separate from your Kabuki tracker

The simplest and safest setup is to create a **separate Firebase project for WanderMap**. Firestore security rules apply to the whole Firebase project's database. Do not paste this project's `firestore.rules` over the rules used by your Kabuki tracker. If you deliberately use the same Firebase project, merge the WanderMap rule blocks into the existing rules instead of replacing them.

### 1. Create a Firebase project and web app

1. Open the [Firebase Console](https://console.firebase.google.com/) and create a project named `WanderMap` (or another name you prefer).
2. In Project settings, add a **Web app**. You can call it `WanderMap web`.
3. Copy the Firebase web configuration object shown for that app.
4. Open `firebase-config.js` in this project and replace the example values with the values from your web app.

The web config is expected to be visible to website visitors. It is not a service-account key or a private server credential. The Firestore security rules are what protect map data. Never put a Firebase service-account JSON file or private key in this website repository.

### 2. Enable Google sign-in

1. In Firebase Console, open **Authentication**.
2. Choose **Get started** if needed.
3. Open **Sign-in method** and enable **Google**.
4. Save the provider settings.

### 3. Create the Firestore database

1. Open **Firestore Database** in Firebase Console.
2. Choose **Create database**.
3. Start in production mode.
4. Choose a database region close to where you and your collaborators are likely to use the app.

### 4. Publish the security rules

1. Open Firestore Database → **Rules**.
2. Copy the contents of `firestore.rules` into the rules editor.
3. Publish the rules.

These rules enforce membership and roles in Firestore itself. Do not replace them with a rule such as `allow read, write: if true;`.

### 5. Add your Netlify domain to Firebase Authentication

1. Deploy WanderMap to Netlify (steps below).
2. In Firebase Authentication settings, open **Authorized domains**.
3. Add your Netlify hostname, for example `your-site-name.netlify.app`.
4. Also add any custom domain you use for the app.

Firebase's default authorised domains may already include localhost for development. Add the deployed hostname before testing Google sign-in on your phone.

## Publish to Netlify using GitHub

1. Unzip the WanderMap project.
2. Upload the contents of the `wandermap-app` folder to a new GitHub repository.
3. In Netlify, choose **Add new site → Import an existing project** and connect the repository.
4. Set the build command to empty / none and the publish directory to `.`.
5. Deploy. The included `netlify.toml` configures the `netlify/functions` directory for Reel importing.
6. Add your Netlify domain to Firebase Authentication's authorised domains as described above.

After changing `firebase-config.js`, commit and push that file; Netlify will redeploy automatically when connected to GitHub.

## First launch and local data migration

1. Open your deployed WanderMap website.
2. Open Settings and choose **Continue with Google**.
3. If this account has no WanderMap maps yet, the app creates a first cloud map. Existing places saved locally in that browser are copied into this first map.
4. Open the app on another device and sign in with the same Google account. Your maps and places will sync from Firestore.

The first migration is performed once per signed-in account. Keep a JSON backup before switching to the cloud version, just in case.

## Share a map

1. Select the map you want to share using the map selector in the top bar.
2. Choose the share icon.
3. Select **Can edit** or **Can view**, then create an invitation link.
4. Send that link to the other person. They open it, sign in with Google, and join the map.
5. The owner can change a member between Editor and Viewer or remove them from the map in the sharing panel.

Invitation links expire after 7 days. A link can be used by more than one person until it expires. Anyone who receives the link can join using their own Google account, so only send it to people you intend to invite.

## Cloud data model

- `maps/{mapId}` stores map details and the owner.
- `maps/{mapId}/members/{uid}` stores each member's role.
- `maps/{mapId}/places/{placeId}` stores saved place records.
- `maps/{mapId}/collections/{collectionId}` stores trip collections.
- `maps/{mapId}/invites/{token}` stores expiring invitation-link records.
- `users/{uid}/mapMemberships/{mapId}` is a private index of maps visible to that user.

## Storage note

WanderMap stores place records, map coordinates, notes, Reel URLs, collection names and sharing permissions in **Cloud Firestore**. This build does not upload photo or video files, so Firebase Cloud Storage is not required yet. If photo uploads are added later, use Firebase Storage with its own access rules; do not make an uploaded photo bucket public by default.

## Smart Reel import: provider setup

This release corrects the Gemini video payload to use `inlineData` / `mimeType` and sends the Gemini key in the `x-goog-api-key` header. It also forwards the Reel scraper metadata (such as location tags, hashtags, mentions and creator name) as additional context for place recognition.

The importer first tries Meta's public embed metadata. If the result is only a placeholder (for example, "View this post on Instagram") or the caption produces no place candidates, it can start a third-party Apify Reel extraction job. The browser polls the job while Netlify retrieves the result. Gemini then analyses the returned video (audio and visible text) and transcript. Places are suggestions only; you still confirm each map match before saving.

### Add these Netlify environment variables

Open Netlify → your WanderMap site → **Site configuration → Environment variables**. Add the following values there, not in GitHub:

| Variable | Required | What it is |
|---|---|---|
| `ENABLE_APIFY_REEL_EXTRACTION` | For automatic Reel retrieval | Set to `true` to explicitly enable the optional third-party extractor. |
| `APIFY_API_TOKEN` | For automatic Reel retrieval | Your Apify API token. |
| `GEMINI_API_KEY` | For video/audio/visual analysis | A Gemini API key from Google AI Studio. |
| `FIREBASE_PROJECT_ID` | Recommended | Set to `my-wandermap`; the default in this build is already `my-wandermap`. |
| `GEMINI_MODEL` | Optional | Defaults to `gemini-4-hydrogen`. |
| `APIFY_ACTOR_ID` | Optional | Defaults to `apify~instagram-reel-scraper`. |
| `OPENAI_API_KEY` | Optional fallback | Keeps the existing caption/transcript text-only extraction path available. |
| `OPENAI_MODEL` | Optional | Defaults to `gpt-4.1-mini` when the OpenAI fallback is used. |

After saving environment variables, trigger a new Netlify deploy so the functions receive them. The Firebase ID token is sent from the signed-in app and verified server-side; automatic AI/video import therefore requires Google sign-in.

The Apify actor is configured with `username: [reelUrl]`, `includeTranscript: true` and `includeDownloadedVideo: true`. Its actor page lists transcript and downloaded-video features as paid add-ons (transcript is billed per audio minute and downloaded video by file size); check the current pricing before enabling them and configure an account spending limit. Gemini API usage may also incur charges. The server caps a downloaded video at 12 MiB for direct inline analysis; when a video is too large, it still attempts analysis using the transcript, caption and available metadata. The default model is `gemini-4-hydrogen`, which can be overridden with `GEMINI_MODEL`.

### Important platform and privacy limitations

- This optional fallback uses a third-party automated extractor for publicly accessible Reel URLs. Meta's Terms prohibit unauthorised automated collection, and Meta says it may restrict accounts for scraping activity. Using a third-party extractor does not make collection officially authorised. Review Meta's current terms and your legal requirements before enabling this option. Do not provide Instagram passwords, session cookies or private-account credentials; this integration does not request them.
- Private, deleted, age/region-restricted, login-gated or otherwise unavailable Reels may fail. Extraction is best-effort and can change when Instagram changes its site.
- Video bytes are fetched by the Netlify function and sent to Gemini for analysis; WanderMap does not save the video to Firebase or attach it to the saved place. Apify may retain run datasets and downloaded media in its own storage according to its retention settings. Review Apify's and Google's current privacy/data-processing terms before enabling the integration.
- The Apify API token and Gemini API key must stay in Netlify environment variables. Never put them in `app.js`, `firebase-config.js`, or GitHub.
- The initial Meta embed request may still return only an embed placeholder. Such placeholder text is ignored and triggers the optional fallback when configured.
- Geocoding sends the place search term to Nominatim / OpenStreetMap. Confirm the correct branch and location before saving.
- Firestore rules restrict map reads and writes to authenticated map members and enforce the Owner / Editor / Viewer roles.

## Tests

Run the lightweight importer helper tests with `node --test tests/reel-utils.test.mjs`.

## Run locally

The front-end can be previewed with any local static server. For the Netlify Function, install Node.js and Netlify CLI, then run `npx netlify dev` in this folder. Configure Firebase first and add `localhost` as an authorised domain if it is not already present.

## Known limitations

- iPhone users still copy a Reel link in Instagram and paste it into WanderMap; Android PWA share-target support depends on browser/launcher support.
- Video retrieval depends on the third-party provider being configured and the Reel being publicly accessible. It is not guaranteed for every URL.
- Invitation links are bearer links: anyone who gets the link can join with the permission level selected until the 7-day expiry. The owner can remove members afterwards.
- Cloud Firestore provides the cloud database and real-time sync. This app currently does not use Firebase Storage for uploaded media.

## Tech notes

- Firebase JavaScript modular SDK 13.5.1, loaded from Google's CDN.
- Leaflet 1.9.4 for maps; OpenStreetMap for tiles and Nominatim for geocoding.
- Netlify Functions for public Reel retrieval, asynchronous job status and AI-assisted place extraction. Firebase ID tokens are verified before paid provider calls.
- No analytics or tracking scripts are included.
