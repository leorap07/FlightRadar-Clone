# OpenSky Radar

A local, Flightradar-inspired aircraft map powered by the OpenSky Network API.

## What it includes

- Live aircraft map with a dark radar-style UI
- Local Python proxy so the browser can safely talk to OpenSky
- Visible traffic list with search and quick regional jumps
- Aircraft inspector with altitude, speed, heading, and position details
- Optional live track + archived flight history when OpenSky OAuth credentials are configured
- Credit-aware zoom guard so very large map windows do not hammer the OpenSky API

## OpenSky notes

This project follows the current OpenSky REST API docs:

- Live state vectors come from `/states/all`
- Tracks come from `/tracks/all`
- Archived aircraft history comes from `/flights/aircraft`
- OpenSky now uses OAuth2 client credentials instead of basic auth

Without credentials, the app still works in anonymous mode for live state vectors. With credentials, it unlocks track playback and archived lookups.

## Run it

```bash
python3 server.py
```

Then open:

```text
http://127.0.0.1:4173
```

## Add OpenSky credentials

1. Create an API client in your OpenSky account.
2. Copy `.env.example` to `.env`.
3. Fill in `OPENSKY_CLIENT_ID` and `OPENSKY_CLIENT_SECRET`.
4. Restart the server.

## Project structure

```text
.
├── public/
│   ├── app.js
│   ├── index.html
│   ├── styles.css
│   └── vendor/
│       ├── leaflet.css
│       └── leaflet.js
├── .env.example
├── README.md
└── server.py
```
