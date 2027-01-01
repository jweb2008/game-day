# Game Day

Screens and light cues for the sports lounge. Reads ESPN's public scoreboard for the
teams in `config.json`, holds every update for the TV delay, and streams it to the
screens over Server-Sent Events. No npm packages; Node.js 18 or newer.

## Install (on the Proxmox container)

```bash
apt update && apt install -y curl
bash -c "$(curl -fsSL https://raw.githubusercontent.com/jweb2008/game-day/main/install.sh)"
```

## Update

```bash
bash /opt/game-day/update.sh
```

## Pages and endpoints

| Path | What it is |
| --- | --- |
| `/` | Status page: followed games (delayed), feed health, recent events |
| `/scoreboard.html` | Portrait scoreboard for a TV; `?team=KC` picks a game, otherwise live, then next, then latest final |
| `/scoreboard.html?side=away` (or `side=home`) | Team screen for one side: that team's colors, floating logo, score, possession, its own stats; same takeovers. Left TCL away, right TCL home |
| `/garage-left`, `/garage-right` | Short addresses for the Garage side TVs: the lounge's team screens (left away, right home). For a Fire TV's Silk browser: press OK on the remote for full screen. The page turns itself for a TV hung with its normal bottom edge on the right (seen from the front); `?turn=left` for the other way. Goal sounds play on the left TV only (`?sound=1` on the right to add it) |
| `/projector.html` | Projector logo page: the featured team's logo in team colors, logos only on pure black so just the logo shows on the ceiling (`?size=70` logo size as a share of the image height, default 92; `?glow=1` team-color glow; `?bug=1` score box; `?takeovers=0` skips takeovers). A game without one of your teams (a calendar pick) is a battle: both logos float and charge each other, the team ahead a little bigger, the loser fading at the final (`?duel=0` turns it off); landscape |
| `/calendar.html` | Calendar: pick a sport, league, day and game (39 leagues: team sports, tennis and UFC matches, golf and racing events) to watch, and who the room cheers for. The game joins the screens 3 hours before start (ahead of your own teams) and leaves 90 minutes after the final |
| `GET /api/leagues`, `GET /api/calendar?league=nfl&date=20261115`, `GET/POST/DELETE /api/watch` | Calendar data and the watch list (saved in `config.local.json`) |
| `/scoreboard.html?view=field` | Field view for a wide screen (football): the drive on a field, line of scrimmage, first-down line, last play with headshots; the scoring drive for a minute after a score. Other sports and pregame show the logo page |
| `/api/debug/summary?game=<id>` | What the app read from ESPN's game summary (`&raw=1` for the raw JSON), for troubleshooting |
| `/slots.html` | Game slots, for a Webpage card on the Home Assistant dashboard: fifteen slots in priority order holding your teams or calendar picks. The highest live slot stays on the screens; other live slots show only while it is at halftime, an intermission or the end of a period, taking turns (every 5 min by default). With none live, the highest slot with a game coming up shows. "Show now" (`POST /api/slots?pin=KEY`, `pin=` to clear) holds one game until cleared. Other games' score changes flash on the ticker. Calendar picks fill the first empty slot. The dashboard's Featured game, when set, still wins |
| `GET /api/slots`, `POST /api/slots?set=BOS,KC,,NE` / `?cycle=5` | Slot contents and the rotation time (saved in `config.local.json`) |
| Team screens, pregame | Panels rotate (`?precycle=` seconds): last 5 + players to watch, matchup, spotlight (top player's last 5 games), division, wild card race, conference, league standings |
| Team screens, pregame previews | Mixed in with the panels above (`lib/preview.js`). NHL: starting goalie against the other one, projected lines, number to know, injury report, last 10 and league ranks, from the NHL's feeds, NHL.com's lineup article and ESPN, checked every 10 minutes. NBA and NFL (`lib/preview-espn.js`, from ESPN): top scorers or quarterbacks head to head, projected starters from the depth chart (anyone ruled out is skipped, questionable in yellow), number to know, full injury report, last 10 and league ranks. Other ESPN leagues: injury report. A panel with no data yet is skipped |
| `GET/POST/DELETE /api/preview-note` | Your own "number to know" for one team in one game (status page form; saved in `config.local.json`), shown ahead of the automatic one |
| Team screens, postgame | Final with WIN on the winner's side; panel rotates game stats, three stars (hockey: worked out from the box score; football: top passer, rusher, receiver) and the team's next game. Pregame also rotates in "Last 5 · Next 5" (next five opponents with records) |
| Team screens, in game | Left (away) top bar: period and clock; right (home): down and distance in football. Panel alternates team stats with the drive chart (football) or that team's player box score (hockey) |
| `/stream` | Live stream for screens (`state` and `game` events) |
| `/api/status` | Feed, delay and recent events as JSON |
| `POST /api/delay?seconds=12&stream=Fubo` | Change the delay (saved in `config.local.json`); Home Assistant's delay slider calls this, with the stream that's on so the per-sport seconds follow it |
| `POST /api/stream?name=Fubo` | Which stream is on, without changing the delay |
| `GET /api/busy` | `{busy}`: a followed or picked game is on or starts within 90 minutes (the nightly update waits) |
| `POST /api/sync` | Tap the moment a score happens on your TV: sets the delay to how long ago the app saw that score (newest score in the game on the screens; `?game=<id>` picks one) and sends `{type: 'delay', seconds}` to Home Assistant so the Goal delay slider follows. `GET` lists the scores it could sync to |
| `POST /api/follow?team=NE&on=0` | Follow switch: an unfollowed team is left off the screens and sends no events (Home Assistant sets this) |
| `POST /api/featured?team=KC` | Game picker: which followed team the screens show; `team=auto` for live first |
| `POST /api/takeover?type=touchdown&team=KC` | Show a takeover now. Types: touchdown, fieldgoal, safety, twopoint, goal, win, third, defense, anthem, clear |
| `POST /api/fireworks/test` | Plays 40 seconds of the New Year's fireworks on the projector (also a button on the status page). The real ones run by themselves for 2 minutes at midnight on January 1; `?fireworks=0` on the projector page turns them off |
| `POST /api/doorbell` | Doorbell: Game Day fetches Home Assistant's snapshot (`http://<homeAssistant.url>/local/doorbell.jpg`, or `?image=<url>`; `?image=none` for no picture) and every screen shows a "Front door" card with it for 30 seconds, over the game, with a chime on screens that have sound. The projector skips it (`?doorbell=1` to show it there), any screen can skip it with `?doorbell=0`, and `"doorbell": {"enabled": false}` in `config.local.json` turns it off. `GET /api/doorbell` shows the last ring and any picture error |
| Bet tracker (status page) | **Kalshi**: paste your API Key ID and pick the private key file (kalshi.com, Account, API Keys); open positions and anything settled in the last 36 hours show up by themselves, refreshed every minute. Read only, never trades; the key is kept in `kalshi-key.pem` (mode 600, not in git). **Polymarket US**: paste the Key ID and secret key made at polymarket.us/developer; open positions and results from the last 36 hours scroll tagged POLY, read only, secret kept in `polymarket-key.txt` (mode 600, not in git), `GET/POST/DELETE /api/polymarket`. **DraftKings or any book**: pick league, date, game, bet type (moneyline, spread, total, prop), side, line, odds and stake; moneyline, spread and total bets grade themselves won, lost or push when the game goes final, props are marked by hand. Pasted text or an uploaded .xlsx/.csv still works under "Other ways". Bets scroll after the games tagged KALSHI, DK, FD, MGM or BET, with the game's score beside them. `GET/DELETE /api/bets`, `POST /api/bets/add` (one picked bet), `POST /api/bets/remove?line=N`, `POST /api/bets?line=N&result=won`, `GET/POST/DELETE /api/kalshi`; saved in `bets.json`. Open bets also show progress against the score on the screen (up 1, covering by 3.5, 3 so far, needs 3 more) and a chance pill (green 60%+, red under 40%): Kalshi's is the market price as of the TV delay, a picked bet's is an estimate from the odds taken, the score and the time left (`public/betodds.js`; goals counted for hockey and soccer). `?bets=0` on a screen hides the bets, `?betodds=0` just the progress and chance |
| `GET /api/media`, `PUT`/`DELETE /api/media/KC-touchdown.mp4` | Sounds and videos for takeovers (the status page has an upload form) |

## Home Assistant

Every event (scores with their kind, 3rd downs, finals, and test takeovers) is POSTed as JSON to
`{homeAssistant.url}/api/webhook/{homeAssistant.webhook}` (see `config.json`) at the moment the screens
show it, already on the delay. A relay automation in Home Assistant turns each one into a `game_day`
event, and the light automations trigger on those, so lights and screens fire together.

## Takeovers

When a team you follow scores or wins, the scoreboard screens switch to a full-screen takeover on the
same delay as the scoreboard: TOUCHDOWN, FIELD GOAL, SAFETY, GOAL (with a spinning goal light) and WIN
(confetti, final score). A 2-point conversion and each new 3rd down get a banner over the scoreboard
instead (DEFENSE when the other team has the ball). Scores and 3rd downs show only for the game a screen
is showing; wins show for every team you follow.

Sounds and videos are optional and live in `media/` (outside git). Name them for the moment, and
optionally the team: `touchdown.mp4`, `KC-touchdown.mp3`, `BOS-win.mp3`, `defense.mp3`, `anthem.mp4`.
Pictures (PNG, JPG, GIF, WebP) work too: on a score they replace the team logo, and for the anthem a
picture or video replaces the built-in flag (anthem videos play muted, since the anthem is on TV).
A team logo picture (`nhl_BOS-logo.webp`) replaces ESPN's logo for that team on every screen. Team files carry the league as well as the abbreviation, so the Bruins' files never show up for the Celtics (both are BOS). Files saved before this (`BOS-logo.webp`) are renamed to the league of the team you follow at start-up.
A team's own file wins over the general one. Add `?sound=0` to any screen that should stay quiet.

Per-house overrides go in `config.local.json` next to `config.json` (not tracked in git).

## Ticker

The bottom ticker scrolls every game in the leagues of your teams, plus the leagues in
`tickerLeagues` in `config.json` (NBA and PWHL by default; add more by ESPN key, like `"mlb"` or `"wnba"`).
Ticker-only leagues are read every 15 seconds. With more than one league on it, each game carries a
small league tag. Baseball scores scroll without an alert. Basketball alerts only for the moments
that change a game (`lib/momentum.js`, tests in `test/`): a scoring run (outscoring the other team
by 12 or more while scoring at least three times as much, like 12-0, 15-3 or 26-3, and again every
10 more points of margin), and a lead change in the last two minutes of the 4th quarter or overtime.
The alert bar reads "RUN · BOS on a 26-3 run" or "LEAD · BOS takes the lead".

## Game clock

ESPN only sends a new clock reading every 10 to 15 seconds. The screens count the clock down
themselves between readings (football, hockey, basketball, lacrosse) and correct to each new one.
When readings stop changing, the clock has stopped, and the screens settle on ESPN's stopped time;
at a whistle the clock can run on for about one reading gap before it settles. Sync the delay to
scores (`/api/sync`), not to the clock. During games the feed is checked every 2 seconds.

## Updates

`bash /opt/game-day/update.sh` pulls the newest code and restarts. Updates build on each other: one
run catches everything since the last. `bash /opt/game-day/enable-auto-update.sh` turns on a nightly
run at 4:00 AM Mountain (`update.sh --auto`) that only restarts when there's something new and no game
is on or starting within 90 minutes. Each run is logged to `update-log.json` and shown on the status
page. Turn it off with `systemctl disable --now game-day-update.timer`. Home Assistant changes are
never automatic; they're listed in the build plan's checklist.

## Auto-scroll through live games

For a night with several games at once and no main one. On the slots page, turn on **Auto-scroll live
games**: every screen steps through the live slots together, in slot order, with 30 seconds on each
(10 seconds to 10 minutes, `scroll.seconds`). Untick a game to leave it out. Games join when they start
and drop out at the final. A score in the game on screen keeps it there until its scorer card has been up.
"Show now" still holds one game, and auto-scroll carries on after "Back to automatic". With none of the
ticked games live, the slots run as usual. It wins over the dashboard's Featured game while it's scrolling.
`POST /api/slots?scroll=1` (or `0`), `&seconds=30`, `&skip=KC,G401` (slot keys to leave out); saved as
`scroll` in `config.local.json`.

## Between games

With nothing live, a game that just ended keeps the screens (postgame stats, stars, and an "Up next
on the screens" teaser for the next slot game) while the next game is at least 15 minutes away, for
up to 90 minutes. Back to back (under 15 minutes): straight to the next game's pregame.

Followed teams always get a slot of their own (it holds that team's current or next game), so their
games come up without a calendar pick. Empty a team's slot on the dashboard and it stays out until
you add it back.

## Scorers and scoring plays

A score's takeover and the lights go out the moment ESPN's scoreboard shows the score. Nothing waits
for who scored. The app sends the scores first, then reads game summaries, standings and game logs.
The scorer gets a player card instead: headshot, name, the play ("goal 5 · wrist shot · from
Pastrnak, McAvoy") and their game so far ("2 G · 1 A · 5 SOG", "14 car · 82 yds · 1 TD"). It slides
up about when the broadcast runs its first replay: `scorerCardSeconds` after the delayed score
(default 20, set it in `config.local.json`). If a goal song is still playing, the card waits for it.
It stays up for 12 seconds (`?cardsecs=` on a screen). It goes to the screens only. Home Assistant
already got the score. Test buttons use your team's most recent real scorer when there is one.
Football and hockey team TVs list the scoring plays so far under the team stats (newest first, never
ahead of the delayed score). Football and NBA TVs also show timeouts left under the score
(ESPN doesn't send them for college basketball).

## Delay by stream and sport

The main delay comes from the stream picked in Home Assistant (its Goal delay slider and stream
presets). Each sport can add or take off seconds on top of it, because the feeds behind each sport
differ: hockey goals come from the NHL's faster feed, football from ESPN. Those per-sport seconds are
kept **per stream**, since YouTube TV and Fubo lag differently: Fubo + hockey and YouTube TV + hockey
each have their own number. Switching streams brings that stream's set back.

- Home Assistant tells Game Day which stream is on by adding `stream=` to the delay call it already
  makes when the Goal delay slider moves (see below), or with `POST /api/stream?name=Fubo`.
- Status page: shows the stream that's on and its "seconds added" boxes per sport (negative is
  sooner), with each sport's total next to it. Or `POST /api/delay?sport=hockey&offset=8` (0 clears
  it), which saves to the stream that's on.
- "Sync this sport only" (`POST /api/sync?sport=1`): tap the moment a score shows on your TV. That
  sport's difference is set for the stream that's on, so it lands on that score; the main delay and
  HA's slider stay put.
- A stream with nothing saved yet starts from the default set (`"sportOffsets"`, also used while no
  stream is known). Saved in `config.local.json` as `"stream": "Fubo"` and
  `"streamSportOffsets": {"Fubo": {"hockey": 8}, "YouTube TV": {"hockey": 3}}`.

Home Assistant: in the `rest_command` that posts the slider to `/api/delay`, add the stream to the URL,
using your Stream select's entity id, for example:

```yaml
rest_command:
  game_day_delay:
    url: "http://<game-day>/api/delay?seconds={{ seconds }}&stream={{ states('input_select.stream') | urlencode }}"
    method: post
```

## Hockey goals: the NHL's own feed

ESPN's free feed runs well behind the broadcast, so during an NHL game the app also reads the
NHL's live scores (api-web.nhle.com) at the same moment as ESPN, every poll. Whichever has the goal
first raises the score, and the takeover, lights and Home Assistant event go out then. The goal only
fires once, even when ESPN catches up later. A goal the NHL feed shows and then takes back on review
comes off after three reads. Scorer, clock, stats and finals still come from ESPN. The status page
JSON (/api/status) shows `nhlFeed` with the last error and the last goal the NHL feed had before ESPN.
Turn it off with `"nhlFeed": false` in config.local.json.

## Celtics

The Celtics are BOS like the Bruins, so their entry in `config.json` has `"key": "CELTICS"`: their slot,
follow switch, Featured game choice and events go by CELTICS. They get what the other teams get: a slot
of their own, the pregame panels, the box score, the WIN takeover and lights. Single baskets are never sent as
events (no takeover, no lights). A big run or a late lead change shows in the alert bar, on the game's own
screens too. Media files keep the league (`nba_BOS-win.mp3`).

## PWHL (Boston Fleet)

ESPN's free feed has no PWHL. `lib/pwhl.js` reads the league's own live feed (HockeyTech, the one
thepwhl.com uses, with the public key from its pages; `"pwhl": {"key": "..."}` in config.local.json
if it ever changes) and hands the games over in ESPN's shape, so the Fleet works like your other
teams: slots, screens, the goal takeover, lights, and the ticker. PWHL games have the score, period,
clock, records and the next games, but no box score, leaders, standings or scorer card, since those
come from ESPN. The calendar lists PWHL games too.

The Fleet and the Bruins are both BOS, so the Fleet's entry in `config.json` has `"key": "FLEET"`:
its slot, follow switch and events go by FLEET, and its side of a game is still BOS. Media files keep
the league (`pwhl_BOS-goal.mp3`), so Fleet sounds never play for the Bruins.

`tools/feedrace.js` times the two feeds against each other during a game without touching the app.

## Hockey goals: through the ice

A hockey goal takeover starts as a sheet of ice over the screen. It cracks from one point, then
shatters, and the pieces fly off to show the GOAL screen. There is a short ice-breaking sound unless
the screen has `?sound=0`. Your own goal song still plays over it. `?ice=0` turns the ice off on a
screen. The projector's logo page skips it.

## Message board (split-flap style)

A 6 x 22 flip-tile board for any landscape screen, such as a plain TV with a Fire Stick running Fully Kiosk.

- **TV:** set Fully's Start URL to `http://GAME-DAY-IP/board.html`. Add `?sound=1` for soft flap clicks, `?idle=clock` to hide the next game, or `?turn=right` for a screen hung sideways.
- **Phone:** `http://GAME-DAY-IP/board-edit.html` to type a message, pick colors, and see a preview before you send.
- **Home Assistant:** `POST /api/board?text=Dinner%20is%20ready&minutes=30`. `|` starts a new line, `{red}` `{green}` and the other colors are color tiles, `minutes` is optional. `DELETE /api/board` goes back to the clock.
- With no message the board shows the day, the time and your next game. The message survives restarts (`board.json`).
- **Hockey flashes:** during your NHL teams' games (from `teams` in config.json) the board flashes every goal and penalty (both teams), a summary at the end of each period (stays up through the intermission), and the final with the goal scorers. They come from the NHL's play-by-play and wait for your hockey TV delay. Your own message comes back after. Try them with the buttons on the phone page, or `POST /api/board/test?kind=goal|penalty|period|final`. `"boardFlashes": false` in config.local.json turns them off.
