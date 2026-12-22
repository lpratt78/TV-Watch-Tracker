# Movie & Show Tracker

A personal movie and TV tracker that installs as an app on iPhone, Android, and Windows (PWA).

Laid out like the Book Tracker app, with five tabs:

- **Overview**: what you're watching now, countdowns to premieres and releases, and your stats for the year.
- **Library**: All, Watching, Watchlist and Watched with counts, Movies/Shows filter, sorting, and list or grid view.
- **Discover**: search, plus trending, popular, coming soon, and a row for each streaming service you pick.
- **Alerts**: new seasons, premiere dates, new episodes and movie releases, checked each time the app opens. In-app only, with a badge.
- **Me**: your name, light/dark appearance, streaming services and region, Google Drive backup, backup file, and About.
- **Sync**: lists are saved on the device for offline use. Every phone shares one list on the S: drive through Home Assistant, from the dashboard or the installed app. Google Drive and backup files are separate copies.

Data comes from [TMDB](https://www.themoviedb.org). Streaming availability is JustWatch data delivered through TMDB. Both are credited in the app's About screen.

## No build step

Plain HTML, CSS, and JavaScript modules. Any static host works. To run locally:

```sh
python3 -m http.server 8080
# open http://localhost:8080
```

## Keys (never committed)

| Key | Where to get it | Where it goes |
| --- | --- | --- |
| TMDB API key | themoviedb.org → Settings → API | App → Settings → TMDB |
| Google OAuth client ID | Google Cloud console (see [GOOGLE-SETUP.md](GOOGLE-SETUP.md)) | App → Settings → Google Drive sync |

Keys typed in Settings are stored only on that device. This deployment also ships `config.js` with the TMDB key built in, so every device works without setup; a key in Settings overrides it.

## Hosting on GitHub Pages

1. Repo → Settings → Pages → Source: **Deploy from a branch**, branch `main`, folder `/ (root)`.
2. The site appears at `https://lpratt78.github.io/TV-Watch-Tracker/`.
3. Add `https://lpratt78.github.io` as an authorized JavaScript origin on the Google OAuth client.

## Installing

- **iPhone**: open the site in Safari → Share → Add to Home Screen.
- **Android**: open in Chrome → menu → Install app.
- **Windows**: open in Edge or Chrome → install icon in the address bar.

## Files

```
index.html            app shell
css/app.css           styles
js/app.js             router and screens
js/tmdb.js            TMDB client
js/store.js           local storage, merge logic, settings
js/updates.js         Updates feed builder
js/sync.js            shared list sync, and Google Drive appDataFolder backup
js/habridge.js        shared list access inside a Home Assistant dashboard
js/hahub.js           shared list access from the installed app (Home Assistant sign-in)
sw.js                 service worker (offline shell, image and API cache)
manifest.webmanifest  install metadata
```

When you change any app file, bump `VERSION` in `sw.js` so installed copies pick up the update.
