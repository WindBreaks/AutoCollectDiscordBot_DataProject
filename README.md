# Discord game activity database

A Discord bot for a single server that lets members keep a personal log of
visible Playing activities. Each record stores a Discord user ID, game name,
start timestamp, and detected end time when available. SQLite fits this project because one bot process can use
a local file while still supporting SQL joins, foreign keys, and transactions.

## Run the SQL demonstration

With Node.js 24 or newer, run these commands in PowerShell:

```powershell
npm.cmd ci
npm.cmd run demo
```

The demo runs the same schema and event ingestion code as the bot against an
in-memory SQLite database. It creates ten synthetic sessions, reads them with a
join, updates one start time, and deletes one session. It also verifies
duplicate handling, server and opt-in filtering, a rejected foreign-key insert,
and deletion of a participant's history. The output shows expected and actual
values. Use this output in course materials.

## Connect to Discord

1. Create a bot application in the [Discord Developer Portal](https://discord.com/developers/applications).
2. Enable **Presence Intent** on the application's **Bot** page. Install the
   application in your test server with the `bot` and `applications.commands`
   scopes. The bot needs no administrator permission.
3. In Discord, enable Developer Mode and copy the test server ID. Copy
   `.env.example` to `.env`, then set `DISCORD_GUILD_ID` and `DISCORD_TOKEN` locally.
4. Run `npm.cmd start`. The bot creates the SQLite database on startup. On
   Windows it defaults to `%LOCALAPPDATA%\discord-game-activity\activity.sqlite`.
5. In the configured server, run `/activity board`, start a game that Discord
   displays as Playing, and check the board for the new session.

Members with **Manage Server** can use `/database clear` to delete session
history, with optional `date:YYYY-MM-DD` for sessions started on that day in
Bangkok time. Use `/database update` to refresh the board or
`/database pause time:30m` to pause recording until the duration elapses.

## Public activity board

Run `/activity board` in a server text channel everyone can view. The bot needs
**View Channel** and **Send Messages** in that channel. The first invocation
posts the board, and later invocations link to the same message. The bot adds
visible Playing activity automatically. Members can use `/activity unshare`
to keep their history private or `/activity opt-out` to erase it and stop tracking.
`/activity share` resumes public sharing. The board shows four sessions per page
with a sort menu and navigation buttons. Presence changes trigger a refresh
after a short delay. The board also refreshes its last update time every 30 minutes.
Each session displays a token. Members with **Manage Server** can use
`/activity delete tokens:` with one or more tokens separated by spaces or commas.

The five fields show Username, Activity, Start, End, and Time.
An activity already in progress when the bot or member starts tracking is shown
as **Started before tracking**. While active, End and Time show **Still Playing**.
When it stops, the end time is recorded and the full duration remains
unknown. For starts tracked from the beginning, the final duration is shown.

The operator can read the local SQLite file. Keep that file and the bot token
private. For an actual deployment, publish an app privacy policy that explains
the data collected and how members can remove it, as described in the
[Discord Developer Terms](https://support-dev.discord.com/hc/en-us/articles/8562894815383-Discord-Developer-Terms-of-Service).

## Workflow

```mermaid
flowchart LR
    A[Discord presence update] --> B{Configured server and opted-in member?}
    B -->|Yes| C{New visible Playing activity?}
    C -->|Yes| D[Write game and session in one SQLite transaction]
    D --> E[Member views shared sessions on the activity board]
    E --> F[Member can erase their history using /activity opt-out]
```

A session uses the game-provided start timestamp when present. Otherwise the bot
uses the time Discord added the activity to the user's presence. The source is
stored with each row. Games must be visible to Discord and produce a presence
update or appear in a presence snapshot. Following a disconnect, the bot waits
for a new presence observation before claiming a session is still active.
An offline status or a snapshot that no longer shows the activity can supply
an estimated end. When Discord resets the timestamp for the same game,
the bot keeps the original session. A new activity must stay visible for
30 seconds before it is recorded. If activity disappears, the bot waits
60 seconds for it to return. After that, the end time is the first time the
activity disappeared. Switching activity closes the previous session.

## ER diagram

```mermaid
erDiagram
    PARTICIPANTS ||--o{ GAME_SESSIONS : records
    GAMES ||--o{ GAME_SESSIONS : identifies
    PARTICIPANTS {
        text guild_id PK
        text user_id PK
        integer opted_in_at
    }
    GAMES {
        text name PK
    }
    GAME_SESSIONS {
        integer session_id PK
        text guild_id FK
        text user_id FK
        text game_name FK
        integer presence_created_at
        integer started_at
        text start_source
    }
```

## Data dictionary

All fields are required. Timestamps use Unix milliseconds. Discord IDs use
text so JavaScript can preserve every digit.

| Table | Column | Type | Key or constraint | Meaning |
| --- | --- | --- | --- | --- |
| participants | guild_id | TEXT | Composite PK | Discord server ID |
| participants | user_id | TEXT | Composite PK | Discord member's user ID |
| participants | opted_in_at | INTEGER | Required | Time the member first enabled logging |
| participants | shared_at | INTEGER | Nullable | Time the member enabled public sharing |
| games | name | TEXT | PK, nonblank | Display name from the Playing activity |
| game_sessions | session_id | INTEGER | PK | SQLite row ID |
| game_sessions | guild_id | TEXT | Composite FK to participants | Server where the member opted in |
| game_sessions | user_id | TEXT | Composite FK to participants | Member whose activity was recorded |
| game_sessions | game_name | TEXT | FK to games.name | Game shown in Discord |
| game_sessions | presence_created_at | INTEGER | Part of unique constraint | Time Discord added the activity to the presence |
| game_sessions | started_at | INTEGER | Required | Start time from the source below |
| game_sessions | start_source | TEXT | game or presence | Whether the timestamp came from the game or presence creation |
| game_sessions | first_seen_at | INTEGER | Nullable | Time session tracking first saw the game. Null for legacy start-only rows |
| game_sessions | last_seen_at | INTEGER | Nullable | Most recent confirmation that the activity was visible |
| game_sessions | ended_at | INTEGER | Nullable | Observed end, when available |
| game_sessions | token | TEXT | Unique | Code shown on the board for targeted deletion |
| game_sessions | played_before | INTEGER | 0 or 1 | Whether the session was already in progress when tracking started |
| game_sessions | end_estimated | INTEGER | 0 or 1 | Whether an offline or snapshot observation supplied the end |
| activity_boards | guild_id | TEXT | PK | Server that owns the live board |
| activity_boards | channel_id | TEXT | Required | Discord channel containing the board |
| activity_boards | message_id | TEXT | Required | Discord message updated by the bot |

The unique constraint covers server ID, user ID, game name, and presence
creation time. Deleting a participant cascades to their sessions. Game titles
form a shared catalog.

## Assignment materials

Use `schema.sql` for the physical database design, `database.js` for ingestion
and database setup, and `demo.js` for the SQL operations and verification
results. The assignment separately calls for an A4 PDF report and a 16:9
presentation with a live demonstration. Use synthetic IDs and game names for
the presentation, screenshots, and report.

Technical references

- [Discord activity fields](https://discord.js.org/docs/packages/discord.js/main/GatewayActivity%3AInterface)
- [Discord privileged intents](https://support-dev.discord.com/hc/en-us/articles/6207308062871-What-are-Privileged-Intents)
- [Node.js SQLite API](https://nodejs.org/api/sqlite.html)
