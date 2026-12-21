# WanderMap — save places from travel Reels

A mobile-first installable web app (PWA) for collecting restaurants, cafés, attractions and other places on a personal map.

## Included in this first build

- Interactive map with category pins and saved-place list.
- Import flow for public Instagram Reel / post / video URLs.
- Netlify Function that asks Meta's public Instagram oEmbed endpoint for embed information and any caption text included in the returned embed HTML.
- Optional AI extraction of place names from available caption text (requires an OpenAI API key in Netlify environment variables).
- Human confirmation of each geocoded result before saving.
- Manual place search, notes, trip collections, duplicate checks, directions, and original Reel links.
- Local browser storage plus JSON backup export/import.
- Android PWA share target (when supported by the browser/launcher). iPhone users can copy the Reel link and paste it into WanderMap.

## Run locally

The front-end can be previewed with any local static server, but Reel importing needs the Netlify Function. The easiest complete local preview is:

1. Install Node.js and Netlify CLI.
2. In this folder, run `npx netlify dev`.
3. Open the local URL printed by Netlify CLI.

No build command or npm dependencies are required for the function.

## Deploy to Netlify

1. Put the contents of this folder in a new GitHub repository.
2. In Netlify, choose **Add new site → Import an existing project** and connect that repository.
3. Set the build command to empty / none and the publish directory to `.`. The included `netlify.toml` already declares the functions folder.
4. Deploy. The Netlify Function is needed for Reel caption import; a static drag-and-drop deploy will not run the function.
5. In Netlify site settings → Environment variables, optionally add `OPENAI_API_KEY`. You may also set `OPENAI_MODEL` (default: `gpt-4.1-mini`). Redeploy after setting variables.

The AI option only extracts places that are actually mentioned in available caption text. It cannot reliably identify places shown only visually or spoken in the Reel when no transcript is provided. If caption text is unavailable, paste the caption or place names manually.

## Install on your phone

- **iPhone:** open the deployed HTTPS site in Safari → Share → Add to Home Screen. To import, copy the Reel link in Instagram, open WanderMap, tap Import and Paste.
- **Android:** install the site from Chrome. Supported Android launchers may list WanderMap in the share menu for URLs shared from Instagram.

## Data and privacy

- Saved places and collections are stored in the browser's local storage on that device. They are not synced to another device in this version. Use Export / Import backup to move data.
- When importing a Reel, the URL is sent to the Netlify Function, which requests public embed data from Meta. If `OPENAI_API_KEY` is configured, the returned/pasted caption text is sent to the OpenAI API for place-name extraction.
- Geocoding sends the search term (place name and optionally city) to Nominatim / OpenStreetMap. Confirm the result before saving.
- The app does not ask for Instagram credentials, access private accounts, or download Reel videos.

## Known limitations

- Meta oEmbed can return embed HTML, but it does not guarantee a full caption, transcript, on-screen text, tagged locations or all places appearing in a Reel. Private, removed, age-restricted or otherwise unavailable content may not return details.
- Place extraction is a suggestion, not proof. Verify the city/branch in the result list before saving.
- iOS web apps do not currently provide the same general share-target integration that supported Android PWAs do, so the iPhone flow is copy/paste.
- This version stores data locally in one browser. Cloud sync / account login can be added in a later version.

## Tech notes

- Leaflet 1.9.4 for maps, OpenStreetMap for tiles, Nominatim for geocoding.
- No analytics or tracking scripts are included.
