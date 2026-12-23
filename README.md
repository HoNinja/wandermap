# WanderMap — cloud maps and shared travel bookmarks

WanderMap is a mobile-first installable web app for saving restaurants, cafés, attractions and other places found in travel Reels. This version adds Google sign-in, Cloud Firestore sync, multiple maps, invitation links and owner/editor/viewer permissions.

## What's included

- Interactive map with category pins, saved-place list and trip collections.
- Hybrid Instagram Reel import: checks public embed metadata, then can analyse a video file already available on your device using local OCR and speech recognition.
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

## Hybrid Reel importer: on-device video analysis

The Reel importer first checks the public information returned by Instagram's embed endpoint. This does **not** guarantee the actual caption or video. Instagram may return only an embed placeholder.

When the public link does not provide enough detail, choose a video file already available on your device. WanderMap then:
- Samples up to eight frames and reads visible words, venue signs and subtitles using Tesseract.js OCR.
- Captures up to the first two minutes of audio in the browser and transcribes speech locally with Transformers.js and the multilingual Whisper Tiny model.
- Combines the OCR text, transcript and any caption in an editable text box.
- Suggests possible place names using local text heuristics. These are suggestions, not confirmed businesses. Use **Find map match** to verify each one before saving.

### Privacy and limits

- The selected video file is processed in the browser. WanderMap does not upload the video to Netlify, Firebase, or a third-party video extractor.
- The OCR library, language data and speech model are downloaded from public CDNs the first time and cached by the browser. The video itself stays on the device.
- Video file size limit: 120 MB. The analyser samples eight frames across the clip; audio transcription is limited to the first 2 minutes.
- OCR language choices are English, English + Japanese, English + Simplified Chinese, English + Traditional Chinese, and English + Korean. Speech recognition uses a multilingual Whisper model.
- Local speech transcription requires browser audio capture and WebAssembly or WebGPU support. Some mobile browsers may not support all audio operations; if transcription is unavailable, the OCR text can still be reviewed.
- Processing can be slow on older phones. Keep the app open while analysis runs.
- The app does not download the video from Instagram. If the link cannot expose the video, select a video file you already have permission to use.
- Extracted names are not verified automatically. Confirm the correct location and branch before saving.
- The place text suggestions are heuristic, not a fully generative AI model. They may miss names or include false positives.

No Apify token, Gemini API key or OpenAI API key is required for this workflow. Firebase sign-in is used for cloud map saving and collaboration, not for processing the local video.

## Run locally

The front-end can be previewed with any local static server. For the Netlify Function, install Node.js and Netlify CLI, then run `npx netlify dev` in this folder. Configure Firebase first and add `localhost` as an authorised domain if it is not already present.

## Known limitations

- iPhone users still copy a Reel link in Instagram and paste it into WanderMap; Android PWA share-target support depends on browser/launcher support.
- Video-file analysis depends on browser media support and device performance. It does not retrieve the video directly from Instagram.
- Invitation links are bearer links: anyone who gets the link can join with the permission level selected until the 7-day expiry. The owner can remove members afterwards.
- Cloud Firestore provides the cloud database and real-time sync. This app currently does not use Firebase Storage for uploaded media.

## Tech notes

- Firebase JavaScript modular SDK 13.5.1, loaded from Google's CDN.
- Leaflet 1.9.4 for maps; OpenStreetMap for tiles and Nominatim for geocoding.
- Netlify Functions for public Reel retrieval, asynchronous job status and AI-assisted place extraction. Firebase ID tokens are verified before paid provider calls.
- No analytics or tracking scripts are included.


## Screenshot and caption import

The Reel importer also accepts screenshots and pasted captions:
- Upload up to eight PNG, JPG or WebP screenshots from a Reel, its caption, location tags or visible venue signs. Text recognition starts automatically after selection.
- Screenshot OCR runs in the browser with the same Tesseract.js engine used by the video analyser. Images are resized in memory for recognition and are not uploaded to Netlify, Firebase or a third-party service.
- Choose English, English + Japanese, English + Simplified Chinese, English + Traditional Chinese, or English + Korean for screenshot text recognition.
- Paste a caption directly into the editable caption box and choose **Find places** to review text suggestions.
- Up to eight screenshots can be processed at once, with a 20 MB per-image limit and a 60 MB combined limit. HEIC screenshots may need conversion to PNG or JPG first.
- Extracted text and detected names are suggestions, not confirmed places. Use **Find map match** to verify the correct business or attraction before saving it with the original Reel link.


## More accurate free place search

Place matching uses the user-entered Reel location (city, region or country) when available. It keeps OpenStreetMap Nominatim as the primary geocoder and calls the public Photon demo service only when Nominatim has no plausible match or its best result scores weakly. Results are ranked by name similarity, location-context overlap and place category. Japanese and Chinese characters are preserved by the shared text normaliser.

Search results show a confidence hint and a **Compare in Google Maps** link. This opens a normal Google Maps search URL and does not use the paid Google Maps Platform API or require a Google API key.

Search results are cached in the browser for up to 30 days (up to 140 recent provider/query entries). Requests to the public Nominatim and Photon services are serialised and spaced at least 1.1 seconds apart. Photon is a public demo endpoint for occasional searches only; it may throttle requests or be unavailable. Nominatim usage is subject to its one-request-per-second maximum, caching, attribution, and moderate end-user traffic requirements. The map and its place data remain OpenStreetMap-based; neither service guarantees every business or branch is listed or up to date.
